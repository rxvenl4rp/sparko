# Google & Discord sign-in (Stage 3)

Maths AI accounts can be created and signed into with **email/password** (Stage 2,
unchanged), **Google** or **Discord**. Google and Discord authenticate the Maths AI
account only — they are unrelated to any school or Sparx connection. No Microsoft
sign-in, no school-platform login, no Sparx. OAuth access tokens are never stored.

Code: `packages/auth/src/oauth-service.ts` (orchestration), `oauth-providers.ts`
(adapters), `disposable-email.ts` (blocklist). Migration: `0004_oauth.sql`.

## Library

`oauth4webapi` pinned to **exactly `3.8.9`** (no caret; lockfile agrees; asserted by
`oauth-version.test.ts`). Verified against its v3.8.9 docs/examples.

- **The library provides:** PKCE, authorization-URL/token-endpoint handling,
  response parsing, and for Google (OIDC) full ID-token validation (JWKS
  signature, `iss`, `aud`, `exp`/`iat`, `nonce`). Its `validateAuthResponse` takes
  an **expected state** argument.
- **Security note from the docs:** the example calls `validateAuthResponse` without
  an expected state and relies on PKCE for CSRF. We do **not** rely on that — we
  generate `state`, send it, pass it as the expected-state argument, **and**
  independently compare the returned `state` to the stored flow `state` in our own
  code (`oauth-service.ts`).
- **Our application owns:** server-side single-use flow storage with a 10-minute
  TTL and per-browser cap/eviction; the per-browser binding (hashed) check; the
  independent state comparison; provider identification; the Discord `/users/@me`
  fetch; `return_to` validation; identity→account mapping; the full account
  lifecycle; and never logging tokens/codes/secrets.

## Providers

- **Google (OIDC):** discovery + PKCE + nonce; scopes `openid email profile`; trusts
  the library-validated `email_verified`.
- **Discord (OAuth2, not OIDC):** PKCE + state; scopes `identify email`; after the
  code exchange, an authenticated `GET /users/@me` gives the identity. Discord's
  `verified` flag is honoured — an unverified Discord email is **never** treated as
  verified.

Identity is matched by the provider's stable **subject** (Google `sub`, Discord
user id), never by email. A later change to the provider's email never alters the
Maths AI account email and never locks anyone out.

## Database (`0004_oauth.sql`)

- `auth_identities (user_id, provider, subject, email_at_link, UNIQUE(provider, subject))`
  — `email_at_link` is reference only, never written back to `users.email`.
- `auth_oauth_flows (handle, browser_binding, user_id, purpose, provider, state,
nonce, code_verifier, return_to, expires_at)` — short-lived, single-use.
- Both tables: `mathsai_auth`-only grants, RLS enabled and forced; `mathsai_app`
  has no access.

## Browser binding, multi-tab, logout

- One per-browser cookie `mathsai_oauth_browser` (`HttpOnly`, `Secure` in prod,
  `SameSite=Lax`, `Path=/auth/oauth`, ~15-min `Max-Age`), set **once** via
  get-or-create and **never overwritten**. The DB stores only `sha256(secret)`.
- Each flow is a row keyed by a `handle` carried in `state`, so tabs don't share
  mutable cookie state; up to **5** active flows per browser (LRU eviction), done
  atomically under a `pg_advisory_xact_lock` on the binding hash.
- **Concurrent cookieless init is fail-safe:** if two cookieless requests mint
  different ids, the flow bound to the overwritten id is rejected at callback and
  the student retries; no mis-bound or cross-browser flow is ever accepted.
- **Logout** cancels the browser's outstanding flows (same advisory lock) before
  clearing cookies; a late callback then fails cleanly as expired. After logout the
  next page render mints a fresh secret; an old secret validates nothing.
- Expired flows are removed opportunistically and by an **hourly sweep**
  (`sweepExpiredFlows`).

## Disposable email

- Checked at **registration and email change** (including an OAuth replacement
  email) — never at login, so a domain later added to the list can't lock out an
  existing account.
- A new OAuth user whose provider email is missing, unverified or blocked must
  supply a different permanent email, verified through the Stage 2 flow.
- **Dataset:** vendored from the CC0 list at
  `github.com/disposable-email-domains/disposable-email-domains`
  (`disposable_email_blocklist.conf`), stored at
  `packages/auth/data/disposable-domains.txt`.
  - Licence: **CC0-1.0**.
  - Retrieved: 2026-12-09. Content SHA-256:
    `d13ff37559faed53ec3c7f6919125db39c3c2ca34acd89dd8b0458e8356f15f6` (~10,800
    domains). Pinned by content hash; the commit SHA can also be recorded when
    GitHub API access is available.
  - `disposable-domains.local.txt` holds guaranteed local additions (e.g.
    `openmail.pro`); `email-allowlist.txt` is a major-provider safety net.
  - **Update process (monthly, reviewed):** run `node scripts/update-disposable-list.mjs`
    (dry run) → review the diff → `--write` → record the new SHA-256 and date here →
    commit. The script **fails on any allowlist/blocklist overlap** so the allowlist
    never silently overrides the blocklist; at runtime the blocklist is
    authoritative.
- Normalisation: lowercase, trim, IDN→punycode; the domain and each parent are
  checked (so `x.openmail.pro` is blocked).

## Safeguarding

New OAuth accounts follow the **full Stage 2 lifecycle**: created `PENDING`, with
age band collected at completion (never a date of birth from the provider), email
verification (provider-verified or our own), and under-13 parental consent — which
provider email verification never replaces. No OAuth account bypasses the
`PENDING`/`ACTIVE` restriction; login refuses non-`ACTIVE` accounts.

## Account linking

Linking a provider to an existing account requires the user to be signed in and to
have **reauthenticated within 5 minutes**; the link flow stores the target
`user_id` server-side and the callback requires the live session to match, so a
manipulated callback cannot cross-link. An account may hold password + Google +
Discord; **the last remaining sign-in method cannot be removed**.

## Environment variables (server-side only)

`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`,
`DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_REDIRECT_URI` — placeholders
in `.env.example`; real values live only in the host secret store.

## Limitations

- The provider adapters (`oauth-providers.ts`) are exercised in unit tests through a
  fake; they still need **integration testing against live Google/Discord** before
  launch. The web routes (begin/callback handlers, cookie get-or-create, the hourly
  sweep scheduler) land in Stage 4 — this stage delivers the tested service layer.
- Rate limiting and CSRF-token defences are scheduled for Stage 4, with a pre-launch
  security gate in Stage 9 (see `stages.md`).
