# OAuth Authorization Code mode — design

## Context

`servicenow-mcp` already supports three auth modes (`src/config.ts`,
`src/client/auth.ts`): `basic`, `session` (SSO browser session reuse), and
`oauth` (Bearer token from an Application Registry client via the password
grant, and/or an externally-produced token file).

A separate ServiceNow instance now has a usable OAuth Application Registry
entry with `client_id`/`client_secret`. The user wants to add an interactive,
browser-based Authorization Code login for that instance, without changing
the behavior of any existing auth mode (`basic`, `session`, `oauth`).

## Goals

- Add a fourth auth mode, `oauth-code`, selected via `SN_AUTH_MODE`.
- Provide a standalone CLI login step that performs the Authorization Code
  exchange once (browser + local callback) and writes a token file.
- Reuse the existing, already-tested token-file/refresh runtime in
  `src/client/auth.ts` (`accessTokenFor`, `requestToken`, `readTokenFile`)
  instead of duplicating it.
- Zero behavior change to `basic`, `session`, and `oauth` modes.

## Non-goals

- No changes to the `walmartglobaldev05` instance or its Application
  Registry entry — this targets a different instance.
- No always-on HTTP server inside the normal MCP process. The callback
  server exists only for the duration of the login CLI run.
- No PKCE (matches the existing private-client assumption already used by
  `oauth` mode).

## Architecture

### Config (`src/config.ts`)

- `AuthMode` gains `'oauth-code'`.
- `Config` gains `oauthRedirectUri: string`.
- New validation branch, active only when `authMode === 'oauth-code'`:
  - `SN_OAUTH_CLIENT_ID`, `SN_OAUTH_CLIENT_SECRET`, `SN_OAUTH_REDIRECT_URI`,
    `SN_OAUTH_TOKEN_FILE` are all required.
  - `SN_OAUTH_REDIRECT_URI` must parse as `http://localhost:<port>/<path>`
    (loopback only — this is a local CLI callback, not a public endpoint).
- The existing `oauth` validation branch is untouched.
- Env var names are reused from the existing `oauth` mode
  (`SN_OAUTH_CLIENT_ID`/`SECRET`/`TOKEN_FILE`) since each instance profile
  (`instances/<name>.env`) sets exactly one `SN_AUTH_MODE`, so there is no
  runtime ambiguity.

### Runtime auth strategy (`src/client/auth.ts`)

- `authFor()` maps `oauth-code` to the same `oauthAuth` strategy already
  used by `oauth`. The token file format, refresh-token grant, in-memory
  cache, and error handling are identical — only how the token file is
  first populated differs.
- No changes to `accessTokenFor`, `requestToken`, or `readTokenFile`.

### CLI login (new)

A new script, `scripts/login-oauth-code.mjs`, run manually and separately
from the MCP server process:

1. Load the instance profile via `node --env-file=instances/<name>.env`.
2. Generate a cryptographically random `state` (`node:crypto`).
3. Build the authorization URL: `${SN_BASE_URL}/oauth_auth.do` with
   `response_type=code`, `client_id`, `redirect_uri`, `state`.
4. Print the URL for the user to open in their local browser and complete
   SSO/MFA there.
5. Start a temporary `http.createServer` bound to the host:port parsed from
   `SN_OAUTH_REDIRECT_URI`, accepting exactly one `GET` on the callback
   path.
6. On callback: validate the path, validate `state` matches, extract `code`
   (or surface the OAuth `error`/`error_description` query params). Close
   the server immediately after, or after an explicit timeout if no
   callback arrives.
7. Exchange the code at `/oauth_token.do` with `grant_type=authorization_code`,
   `code`, `redirect_uri`, `client_id`, `client_secret` — reusing the
   existing low-level token-request/parse/error-handling logic in
   `src/client/auth.ts` (exported for this purpose) rather than
   duplicating the fetch/JSON/error-mapping code.
8. Write the token file atomically at `SN_OAUTH_TOKEN_FILE`, in the exact
   shape `readTokenFile` already parses: `access_token`, `refresh_token`,
   `expires_at` (ISO 8601).

After this one-time login, the normal MCP process reads/refreshes that
token file through the existing `oauth` runtime path — no further
involvement from the login script.

## Data flow

```
login-oauth-code.mjs                 ServiceNow instance
  |-- open browser to /oauth_auth.do ----->
  |                                          user completes SSO/MFA
  |<---- GET http://localhost:PORT/callback?code=...&state=...
  |-- validate state, extract code
  |-- POST /oauth_token.do (authorization_code) ----->
  |<---- access_token, refresh_token, expires_in
  |-- write SN_OAUTH_TOKEN_FILE

MCP server (SN_AUTH_MODE=oauth-code)
  |-- authFor() -> oauthAuth (unchanged)
  |-- accessTokenFor() reads SN_OAUTH_TOKEN_FILE, refreshes via
      grant_type=refresh_token when needed (unchanged)
```

## Error handling

- Callback with mismatched or missing `state`: fail with a clear message,
  no token file written.
- Callback carrying an OAuth `error` param: surface `error_description`
  verbatim (already the pattern `auth.ts` uses for token-endpoint errors).
- No callback within a timeout: fail with a clear message and close the
  server.
- Token exchange rejected: reuse the existing `SnApiError`-shaped error
  format from `requestToken`.
- Never log `client_secret`, `code`, or the resulting tokens.

## Testing

- New test file (e.g. `test/unit/loginOauthCode.test.ts`): authorization
  URL construction and `state` generation, valid/invalid callback handling,
  successful/rejected code exchange, atomic token file write. No network
  access — inject a fake `fetch` like the existing `auth.test.ts` does.
- `test/unit/config.test.ts`: add cases for `oauth-code` validation
  (missing redirect URI, non-loopback redirect URI, missing client
  credentials).
- No changes to existing `auth.test.ts` or `snClient.test.ts` assertions —
  only additive coverage where `authFor()` gains the new mapping.

## Files touched

- `src/config.ts` — new mode, new field, new validation branch.
- `src/client/auth.ts` — one line in `authFor()`; export the low-level
  token-request helper for reuse by the login script.
- `scripts/login-oauth-code.mjs` — new.
- `test/unit/config.test.ts` — additive cases.
- `test/unit/loginOauthCode.test.ts` — new.
- `.env.example`, `README.md`, `scripts/add-instance.mjs` — document the
  `oauth-code` profile, matching how `session` is already documented.

## Decisions log

- Separate `SN_AUTH_MODE` value (`oauth-code`) instead of a grant-type
  sub-flag on `oauth` — full isolation from the password-grant path (user
  decision).
- Reuse existing `SN_OAUTH_CLIENT_ID`/`SECRET`/`TOKEN_FILE` names instead of
  a prefixed set — no runtime collision since profiles are per-instance
  (user decision).
- Reuse `auth.ts`'s token-endpoint request/parse/error logic from the login
  script instead of duplicating it — reduces new surface area and keeps the
  already-tested refresh path completely untouched (recommended, approved).
