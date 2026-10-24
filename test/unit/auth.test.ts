import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Config } from '../../src/config.js';
import {
  authFor,
  basicAuth,
  clearOAuthTokenCache,
  oauthAuth,
  sessionAuth,
  type FetchFn,
} from '../../src/client/auth.js';
import { SnApiError } from '../../src/errors.js';

function cfgWith(overrides: Partial<Config> = {}): Config {
  return {
    baseUrl: 'https://test.service-now.com',
    authMode: 'basic',
    username: 'admin',
    password: 'secret',
    sessionFile: '',
    oauthClientId: '',
    oauthClientSecret: '',
    oauthTokenFile: '',
    allowWrites: false,
    requireUpdateSet: true,
    defaultLimit: 50,
    maxLimit: 500,
    requestTimeoutMs: 30000,
    retryMaxAttempts: 3,
    requireDocsPrecheck: false,
    docsRelease: 'australia',
    ...overrides,
  };
}

let dir: string;
let sessionFile: string;
let tokenFile: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sn-mcp-auth-'));
  sessionFile = join(dir, 'session.json');
  tokenFile = join(dir, 'token.json');
  clearOAuthTokenCache();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function writeSession(content: unknown): void {
  writeFileSync(sessionFile, typeof content === 'string' ? content : JSON.stringify(content));
}

function writeToken(content: unknown): void {
  writeFileSync(tokenFile, typeof content === 'string' ? content : JSON.stringify(content));
}

/** The token endpoint never runs in these tests unless a case asks for it. */
const noFetch: FetchFn = () => {
  throw new Error('fetch must not be called');
};

function tokenResponder(body: unknown, status = 200): ReturnType<typeof vi.fn> {
  return vi.fn(
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
  );
}

function formBody(call: Parameters<FetchFn>): URLSearchParams {
  const init = call[1] as RequestInit;
  return new URLSearchParams(init.body as URLSearchParams);
}

describe('authFor', () => {
  it('selects the strategy from the configured auth mode', () => {
    expect(authFor(cfgWith({ authMode: 'basic' }))).toBe(basicAuth);
    expect(authFor(cfgWith({ authMode: 'session' }))).toBe(sessionAuth);
    expect(authFor(cfgWith({ authMode: 'oauth' }))).toBe(oauthAuth);
  });
});

describe('sessionAuth', () => {
  it('sends the cookie and the g_ck CSRF token', async () => {
    writeSession({ cookie: 'JSESSIONID=ABC; glide_user_route=glide.1', userToken: 'ck-123' });
    await expect(
      sessionAuth(cfgWith({ authMode: 'session', sessionFile }), noFetch),
    ).resolves.toEqual({
      Cookie: 'JSESSIONID=ABC; glide_user_route=glide.1',
      'X-UserToken': 'ck-123',
    });
  });

  it('picks up a replaced session without a restart', async () => {
    const cfg = cfgWith({ authMode: 'session', sessionFile });
    writeSession({ cookie: 'JSESSIONID=OLD', userToken: 'ck-1' });
    expect((await sessionAuth(cfg, noFetch)).Cookie).toBe('JSESSIONID=OLD');

    writeSession({ cookie: 'JSESSIONID=NEW', userToken: 'ck-2' });
    expect((await sessionAuth(cfg, noFetch)).Cookie).toBe('JSESSIONID=NEW');
  });

  it('trims surrounding whitespace from captured values', async () => {
    writeSession({ cookie: '  JSESSIONID=ABC  ', userToken: '  ck-123  ' });
    await expect(
      sessionAuth(cfgWith({ authMode: 'session', sessionFile }), noFetch),
    ).resolves.toEqual({
      Cookie: 'JSESSIONID=ABC',
      'X-UserToken': 'ck-123',
    });
  });

  it('reports a missing file with the expected format', async () => {
    const cfg = cfgWith({ authMode: 'session', sessionFile: join(dir, 'nope.json') });
    try {
      await sessionAuth(cfg, noFetch);
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(SnApiError);
      expect((err as Error).message).toContain('Cannot read the session file');
      expect((err as SnApiError).detail).toContain('userToken');
    }
  });

  it('rejects invalid JSON', async () => {
    writeSession('not json');
    await expect(
      sessionAuth(cfgWith({ authMode: 'session', sessionFile }), noFetch),
    ).rejects.toThrow(/not valid JSON/);
  });

  // Verified against a live instance: the cookie alone answers 401, and so
  // does X-UserToken alone. Only the pair authenticates — on reads too.
  it.each([
    [{ cookie: 'JSESSIONID=ABC' }, /no non-empty "userToken" value/],
    [{ cookie: 'JSESSIONID=ABC', userToken: '  ' }, /no non-empty "userToken" value/],
    [{ userToken: 'ck-123' }, /no non-empty "cookie" value/],
    [{ cookie: '', userToken: 'ck-123' }, /no non-empty "cookie" value/],
    [{ cookie: 42, userToken: 'ck-123' }, /no non-empty "cookie" value/],
    [{}, /no non-empty "cookie" and "userToken" value/],
  ])('rejects an incomplete session file: %j', async (content, expected) => {
    writeSession(content);
    await expect(
      sessionAuth(cfgWith({ authMode: 'session', sessionFile }), noFetch),
    ).rejects.toThrow(expected);
  });
});

describe('oauthAuth with a token supplied from elsewhere', () => {
  const cfg = (overrides: Partial<Config> = {}): Config =>
    cfgWith({ authMode: 'oauth', oauthTokenFile: tokenFile, ...overrides });

  it('sends the access token as a Bearer, without contacting the token endpoint', async () => {
    writeToken({ access_token: 'sso-token-1' });
    await expect(oauthAuth(cfg(), noFetch)).resolves.toEqual({
      Authorization: 'Bearer sso-token-1',
    });
  });

  it('picks up a replaced token without a restart', async () => {
    writeToken({ access_token: 'sso-token-1' });
    expect((await oauthAuth(cfg(), noFetch)).Authorization).toBe('Bearer sso-token-1');

    writeToken({ access_token: 'sso-token-2' });
    expect((await oauthAuth(cfg(), noFetch)).Authorization).toBe('Bearer sso-token-2');
  });

  it('honors an unexpired expires_at', async () => {
    writeToken({
      access_token: 'still-good',
      expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    });
    await expect(oauthAuth(cfg(), noFetch)).resolves.toEqual({
      Authorization: 'Bearer still-good',
    });
  });

  it('exchanges the refresh token when the access token has expired', async () => {
    writeToken({
      access_token: 'stale',
      refresh_token: 'refresh-abc',
      expires_at: new Date(Date.now() - 60_000).toISOString(),
    });
    const fetchFn = tokenResponder({ access_token: 'fresh', expires_in: 1799 });

    const headers = await oauthAuth(
      cfg({ oauthClientId: 'client-abc', oauthClientSecret: 'shhh' }),
      fetchFn as unknown as FetchFn,
    );

    expect(headers).toEqual({ Authorization: 'Bearer fresh' });
    const [url] = fetchFn.mock.calls[0] as Parameters<FetchFn>;
    expect(url).toBe('https://test.service-now.com/oauth_token.do');
    const body = formBody(fetchFn.mock.calls[0] as Parameters<FetchFn>);
    expect(body.get('grant_type')).toBe('refresh_token');
    expect(body.get('refresh_token')).toBe('refresh-abc');
    expect(body.get('client_id')).toBe('client-abc');
    expect(body.get('client_secret')).toBe('shhh');
  });

  it('refuses to renew without client credentials, naming the file to rewrite', async () => {
    writeToken({
      access_token: 'stale',
      expires_at: new Date(Date.now() - 60_000).toISOString(),
    });
    try {
      await oauthAuth(cfg(), noFetch);
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(SnApiError);
      expect((err as Error).message).toContain('has expired and cannot be renewed');
      expect((err as SnApiError).detail).toContain(tokenFile);
      expect((err as SnApiError).detail).toContain('SN_OAUTH_CLIENT_ID');
    }
  });

  it('rejects a token file carrying neither token', async () => {
    writeToken({ scope: 'useless' });
    await expect(oauthAuth(cfg(), noFetch)).rejects.toThrow(
      /no non-empty "access_token" or "refresh_token" value/,
    );
  });

  it('rejects a non-ISO expires_at instead of silently trusting the token', async () => {
    writeToken({ access_token: 'x', expires_at: 'tomorrow' });
    await expect(oauthAuth(cfg(), noFetch)).rejects.toThrow(/not an ISO 8601 date/);
  });

  it('reports a missing token file with the expected format', async () => {
    await expect(
      oauthAuth(cfg({ oauthTokenFile: join(dir, 'nope.json') }), noFetch),
    ).rejects.toThrow(/Cannot read the token file/);
  });
});

describe('oauthAuth with Application Registry credentials', () => {
  const cfg = (overrides: Partial<Config> = {}): Config =>
    cfgWith({
      authMode: 'oauth',
      oauthClientId: 'client-abc',
      oauthClientSecret: 'shhh',
      ...overrides,
    });

  it('runs the password grant and sends the resulting Bearer token', async () => {
    const fetchFn = tokenResponder({ access_token: 'granted', expires_in: 1799 });

    const headers = await oauthAuth(cfg(), fetchFn as unknown as FetchFn);

    expect(headers).toEqual({ Authorization: 'Bearer granted' });
    const body = formBody(fetchFn.mock.calls[0] as Parameters<FetchFn>);
    expect(body.get('grant_type')).toBe('password');
    expect(body.get('username')).toBe('admin');
    expect(body.get('password')).toBe('secret');
    const init = (fetchFn.mock.calls[0] as Parameters<FetchFn>)[1] as RequestInit;
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe(
      'application/x-www-form-urlencoded',
    );
  });

  it('reuses the token across requests instead of re-granting every call', async () => {
    const fetchFn = tokenResponder({ access_token: 'granted', expires_in: 1799 });

    await oauthAuth(cfg(), fetchFn as unknown as FetchFn);
    await oauthAuth(cfg(), fetchFn as unknown as FetchFn);

    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('re-grants once the cached token is within the expiry margin', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'first', expires_in: 1 })))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: 'second', expires_in: 1799 })),
      );

    const first = await oauthAuth(cfg(), fetchFn as unknown as FetchFn);
    const second = await oauthAuth(cfg(), fetchFn as unknown as FetchFn);

    expect(first.Authorization).toBe('Bearer first');
    expect(second.Authorization).toBe('Bearer second');
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('surfaces the grant error without leaking the client secret', async () => {
    const fetchFn = tokenResponder(
      { error: 'invalid_grant', error_description: 'Password is invalid' },
      401,
    );

    try {
      await oauthAuth(cfg(), fetchFn as unknown as FetchFn);
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(SnApiError);
      const error = err as SnApiError;
      expect(error.status).toBe(401);
      expect(error.message).toContain('invalid_grant');
      expect(error.detail).toContain('Password is invalid');
      expect(`${error.message}${error.detail ?? ''}`).not.toContain('shhh');
    }
  });

  it('hints at the SSO path when the password grant fails without a description', async () => {
    const fetchFn = tokenResponder({ error: 'invalid_grant' }, 401);

    await expect(oauthAuth(cfg(), fetchFn as unknown as FetchFn)).rejects.toThrow(
      /OAuth password grant was rejected/,
    );
    await oauthAuth(cfg(), fetchFn as unknown as FetchFn).catch((err: SnApiError) => {
      expect(err.detail).toContain('SN_OAUTH_TOKEN_FILE');
    });
  });

  it('reports a non-JSON token endpoint response', async () => {
    const fetchFn = vi.fn(async () => new Response('<html>login</html>', { status: 200 }));

    await expect(oauthAuth(cfg(), fetchFn as unknown as FetchFn)).rejects.toThrow(
      /non-JSON response/,
    );
  });
});
