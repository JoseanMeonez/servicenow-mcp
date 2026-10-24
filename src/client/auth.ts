import { readFileSync } from 'node:fs';
import type { Config } from '../config.js';
import { SnApiError } from '../errors.js';

export type FetchFn = typeof globalThis.fetch;

/**
 * An auth strategy returns the HTTP headers that authenticate a request.
 * `basicAuth` sends username/password; `sessionAuth` reuses a ServiceNow web
 * session established through SSO; `oauthAuth` sends a Bearer token, obtained
 * either from an Application Registry client or from a token file written by
 * whatever process already holds one.
 *
 * The strategy is async because OAuth may need a round trip to `/oauth_token.do`.
 * `fetchFn` is passed in rather than captured so tests can inject a fake.
 */
export type AuthStrategy = (cfg: Config, fetchFn: FetchFn) => Promise<Record<string, string>>;

export const basicAuth: AuthStrategy = async (cfg) => ({
  Authorization: `Basic ${Buffer.from(`${cfg.username}:${cfg.password}`).toString('base64')}`,
});

export const SESSION_FILE_FORMAT =
  'Expected JSON: {"cookie": "JSESSIONID=...; glide_user_route=...", "userToken": "<g_ck>"}. ' +
  'Both values are required — see README, "SSO session mode".';

interface SessionCredentials {
  cookie: string;
  userToken: string;
}

/**
 * Reuses a browser session created by SSO, for instances where Basic Auth is
 * blocked and no OAuth Application Registry entry can be created.
 *
 * Both headers are mandatory, on reads as much as on writes: verified against
 * a live instance, `Cookie` alone answers 401 "User is not authenticated" and
 * `X-UserToken` (g_ck) alone does too. Only the pair authenticates.
 *
 * The file is re-read on every request, so an expired session can be replaced
 * without restarting the server. Reading a few hundred local bytes is noise
 * next to the HTTP round trip it precedes; if that ever stops holding, cache
 * it by mtime rather than reading once at startup — reading once would bring
 * back the restart.
 */
export const sessionAuth: AuthStrategy = async (cfg) => {
  const { cookie, userToken } = readSessionFile(cfg.sessionFile);
  return { Cookie: cookie, 'X-UserToken': userToken };
};

export const OAUTH_TOKEN_FILE_FORMAT =
  'Expected JSON: {"access_token": "...", "refresh_token": "...", "expires_at": "<ISO 8601>"}. ' +
  'At least one of "access_token" or "refresh_token" is required; "expires_at" is optional — ' +
  'see README, "OAuth mode".';

/** ServiceNow's default access-token lifetime, used when the response omits expires_in. */
const DEFAULT_EXPIRES_IN_SECONDS = 1800;

/** Renew this long before expiry so a token never dies mid-flight. */
const EXPIRY_MARGIN_SECONDS = 60;

interface TokenFile {
  accessToken: string;
  refreshToken: string;
  expiresAt?: number;
}

interface CachedToken {
  token: string;
  expiresAt: number;
}

/**
 * Access tokens obtained by this process, keyed per instance + client + user.
 *
 * This is the one deliberate exception to the "no hidden state" rule (AGENTS.md):
 * an OAuth access token *is* session state by definition, and the alternative —
 * a `/oauth_token.do` round trip before every API call — doubles the latency of
 * every tool and floods `oauth_credential` on the instance. Nothing else is
 * cached: tokens supplied through `SN_OAUTH_TOKEN_FILE` are re-read from disk
 * on every request, exactly like the session file.
 */
const tokenCache = new Map<string, CachedToken>();

/** Test seam: drops every cached access token. */
export function clearOAuthTokenCache(): void {
  tokenCache.clear();
}

export const oauthAuth: AuthStrategy = async (cfg, fetchFn) => ({
  Authorization: `Bearer ${await accessTokenFor(cfg, fetchFn)}`,
});

export function authFor(cfg: Config): AuthStrategy {
  if (cfg.authMode === 'session') return sessionAuth;
  if (cfg.authMode === 'oauth') return oauthAuth;
  return basicAuth;
}

/**
 * Resolution order, cheapest first:
 *
 * 1. A live `access_token` from the token file — costs nothing, and it is the
 *    only path that works when the instance issues tokens through SSO instead
 *    of to our client credentials.
 * 2. A token this process already obtained and that has not expired.
 * 3. A grant against `/oauth_token.do`: `refresh_token` when the token file
 *    carries one, otherwise `password` with the configured credentials.
 */
async function accessTokenFor(cfg: Config, fetchFn: FetchFn): Promise<string> {
  const file = cfg.oauthTokenFile ? readTokenFile(cfg.oauthTokenFile) : undefined;

  if (file?.accessToken && !isExpired(file.expiresAt)) return file.accessToken;

  const key = `${cfg.baseUrl}|${cfg.oauthClientId}|${cfg.username}`;
  const cached = tokenCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.token;

  const grant: Record<string, string> = file?.refreshToken
    ? { grant_type: 'refresh_token', refresh_token: file.refreshToken }
    : { grant_type: 'password', username: cfg.username, password: cfg.password };

  const { token, expiresIn } = await requestToken(cfg, fetchFn, grant, file);
  // A token that expires within the margin is used for this request only:
  // caching it would hand out a credential known to be dead. Never cache for
  // longer than the instance says the token lives.
  const lifetime = expiresIn - EXPIRY_MARGIN_SECONDS;
  if (lifetime > 0) tokenCache.set(key, { token, expiresAt: Date.now() + lifetime * 1000 });
  return token;
}

interface TokenResponse {
  token: string;
  expiresIn: number;
}

async function requestToken(
  cfg: Config,
  fetchFn: FetchFn,
  grant: Record<string, string>,
  file: TokenFile | undefined,
): Promise<TokenResponse> {
  if (!cfg.oauthClientId || !cfg.oauthClientSecret) {
    throw new SnApiError({
      status: 0,
      message:
        file?.accessToken !== undefined
          ? `The access token in "${cfg.oauthTokenFile}" has expired and cannot be renewed`
          : `No usable credential for OAuth: "${cfg.oauthTokenFile}" carries no access token`,
      detail:
        'Renewing a token needs SN_OAUTH_CLIENT_ID and SN_OAUTH_CLIENT_SECRET from the ' +
        'instance Application Registry. Without them, refresh the token externally and ' +
        `rewrite "${cfg.oauthTokenFile}" — it is re-read on every request.`,
    });
  }

  const body = new URLSearchParams({
    client_id: cfg.oauthClientId,
    client_secret: cfg.oauthClientSecret,
    ...grant,
  });

  let res: Response;
  try {
    res = await fetchFn(`${cfg.baseUrl}/oauth_token.do`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body,
      signal: AbortSignal.timeout(cfg.requestTimeoutMs),
    });
  } catch (err) {
    throw new SnApiError({
      status: 0,
      message:
        err instanceof Error && err.name === 'TimeoutError'
          ? `OAuth token request timed out after ${cfg.requestTimeoutMs}ms`
          : `OAuth token request failed: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  const text = await res.text();
  let payload: {
    access_token?: unknown;
    expires_in?: unknown;
    error?: unknown;
    error_description?: unknown;
  };
  try {
    payload = JSON.parse(text) as typeof payload;
  } catch {
    throw new SnApiError({
      status: res.status,
      message: `OAuth token endpoint returned a non-JSON response (status ${res.status})`,
      detail: text.slice(0, 300),
    });
  }

  const accessToken = typeof payload.access_token === 'string' ? payload.access_token : '';
  if (!res.ok || !accessToken) {
    const code = typeof payload.error === 'string' ? payload.error : `HTTP ${res.status}`;
    const description =
      typeof payload.error_description === 'string' ? payload.error_description : undefined;
    throw new SnApiError({
      status: res.status,
      message: `OAuth ${grant.grant_type} grant was rejected: ${code}`,
      detail: description ?? oauthGrantHint(grant.grant_type),
    });
  }

  const expiresIn = Number(payload.expires_in);
  return {
    token: accessToken,
    expiresIn: Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : DEFAULT_EXPIRES_IN_SECONDS,
  };
}

function oauthGrantHint(grantType: string): string {
  if (grantType === 'refresh_token') {
    return (
      'The refresh token is expired or was issued to a different client. Obtain a new one ' +
      'and rewrite the token file.'
    );
  }
  return (
    'Check SN_OAUTH_CLIENT_ID/SN_OAUTH_CLIENT_SECRET against the Application Registry entry, ' +
    'and note that the password grant does not work for SSO-only users — for those, supply a ' +
    'token through SN_OAUTH_TOKEN_FILE instead.'
  );
}

function isExpired(expiresAt: number | undefined): boolean {
  if (expiresAt === undefined) return false;
  return expiresAt - EXPIRY_MARGIN_SECONDS * 1000 <= Date.now();
}

function readTokenFile(path: string): TokenFile {
  const parsed = readJsonFile(path, 'token', OAUTH_TOKEN_FILE_FORMAT);
  const fields = (parsed ?? {}) as Record<string, unknown>;
  const accessToken = trimmedString(fields.access_token);
  const refreshToken = trimmedString(fields.refresh_token);

  if (!accessToken && !refreshToken) {
    throw new SnApiError({
      status: 0,
      message: `The token file "${path}" has no non-empty "access_token" or "refresh_token" value`,
      detail: OAUTH_TOKEN_FILE_FORMAT,
    });
  }

  const rawExpiry = trimmedString(fields.expires_at);
  let expiresAt: number | undefined;
  if (rawExpiry) {
    const parsedExpiry = Date.parse(rawExpiry);
    if (Number.isNaN(parsedExpiry)) {
      throw new SnApiError({
        status: 0,
        message: `The token file "${path}" has an "expires_at" value that is not an ISO 8601 date`,
        detail: OAUTH_TOKEN_FILE_FORMAT,
      });
    }
    expiresAt = parsedExpiry;
  }

  return { accessToken, refreshToken, expiresAt };
}

function readSessionFile(path: string): SessionCredentials {
  const parsed = readJsonFile(path, 'session', SESSION_FILE_FORMAT);
  const fields = (parsed ?? {}) as Record<string, unknown>;
  const cookie = trimmedString(fields.cookie);
  const userToken = trimmedString(fields.userToken);

  const missing: string[] = [];
  if (!cookie) missing.push('"cookie"');
  if (!userToken) missing.push('"userToken"');
  if (missing.length > 0) {
    throw new SnApiError({
      status: 0,
      message: `The session file "${path}" has no non-empty ${missing.join(' and ')} value`,
      detail: SESSION_FILE_FORMAT,
    });
  }

  return { cookie, userToken };
}

function readJsonFile(path: string, kind: string, format: string): unknown {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    throw new SnApiError({
      status: 0,
      message: `Cannot read the ${kind} file "${path}": ${err instanceof Error ? err.message : String(err)}`,
      detail: format,
    });
  }

  try {
    return JSON.parse(raw);
  } catch {
    throw new SnApiError({
      status: 0,
      message: `The ${kind} file "${path}" is not valid JSON`,
      detail: format,
    });
  }
}

function trimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}
