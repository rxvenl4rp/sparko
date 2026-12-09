# Authentication (Stage 2)

Maths AI accounts: registration, email verification, login, server-side sessions,
password recovery, parental consent for under-13s, and school linking. Microsoft
sign-in is Stage 3 and is deliberately not implemented here.

Code lives in `packages/auth`. It is storage-agnostic: `AuthService` depends on an
`AuthStore` port and an `EmailSender` port. Production wires `PostgresAuthStore` to
the `mathsai_auth` database connection; tests run the same store against PGlite.

## Passwords

Hashed with **scrypt** from Node's built-in `crypto` (memory-hard, no native
dependency). Stored hashes are self-describing — `scrypt$N$r$p$salt$hash` — so
parameters can change and old hashes still verify. The `PasswordHasher` interface
lets argon2id replace scrypt later without touching callers. Verification is
constant-time (`timingSafeEqual`). Minimum length 10, no composition rules
(NIST-style). Login always runs a hash verification, even for an unknown email, to
keep timing uniform and reduce account enumeration.

## Sessions

Opaque random tokens (32 bytes). The database stores only the token's SHA-256
hash, so a database leak yields no usable session. The cookie carries the raw
token with secure defaults (`packages/auth/src/session-cookie.ts`): `HttpOnly`,
`Secure` in production, `SameSite=Lax`, `Path=/`, and an expiry. Sessions have a
server-side `expires_at`; validation rejects and deletes expired sessions. A
password reset deletes all of a user's sessions.

## Email verification, recovery and consent

Single-use, expiring tokens (`auth_tokens`), stored as hashes, one row per
purpose: `EMAIL_VERIFICATION`, `PASSWORD_RESET`, `PARENTAL_CONSENT`. Consuming a
token is a single atomic `UPDATE ... WHERE unconsumed AND not expired RETURNING`,
so a token cannot be used twice even under a race. The outbound `EmailSender` is a
port; a real provider is wired in a later stage. Password-reset requests resolve
identically whether or not the email exists.

## Account lifecycle and under-18 safeguarding

An account is created `PENDING` and becomes `ACTIVE` only when its preconditions
are met:

- **Adult / 13–17:** email verified.
- **Under-13:** email verified **and** parental consent recorded. Registration
  requires a parent/guardian email; a consent link is sent to the parent, and the
  account cannot sign in until the parent confirms. Consent is recorded in
  `consent_records`.

Login is refused unless the account is `ACTIVE` and email-verified, so an under-13
without consent simply cannot sign in.

### Data minimisation

Registration collects only email, password, display name, age **band** (not date
of birth) and an optional school. A parent's email is collected only for under-13
accounts, solely to obtain consent. No home address, phone number or photo.

## The two database roles

- **`mathsai_auth`** (this stage): a least-privilege role for the few operations
  that must cross users — find a user by email at login, create an account, manage
  sessions and tokens. It has narrow grants and role-specific RLS policies, and it
  has **no** blanket access to learning data.
- **`mathsai_app`** (Stage 1): the student request role, RLS-scoped to one user. It
  has **no** access to `sessions` or `auth_tokens` at all.

So authentication runs on `mathsai_auth`; once a session resolves to a user id,
the rest of the app runs on `mathsai_app` with that id as the RLS context
(`withUser`). The session is what bridges the two, and it only ever yields its own
user's id.

### How the roles are used (both are `NOLOGIN`)

`mathsai_app` and `mathsai_auth` are **group roles that cannot be connected to
directly** (`NOLOGIN`). The deployment creates one ordinary **login** role for the
service — call it `mathsai` — that is:

- **not** a superuser, and has **no direct table privileges** of its own;
- granted **`NOINHERIT` membership** of both `mathsai_app` and `mathsai_auth`.

`NOINHERIT` is the key: the login role gains a group's privileges only when it
explicitly runs `SET ROLE`. So a connection that has not assumed a role can do
nothing, and it can never hold both roles' privileges at once. Each request
transaction assumes exactly the role it needs and reverts at commit:

```sql
-- auth operation (sign-up / sign-in)
BEGIN; SET LOCAL ROLE mathsai_auth; ...; COMMIT;
-- student data operation
BEGIN; SET LOCAL ROLE mathsai_app; SET LOCAL app.current_user_id = $1; ...; COMMIT;
```

`SET LOCAL` means the assumed role (and the user GUC) last only for that
transaction, so nothing leaks to the next transaction on a pooled connection. The
login role's own lack of privileges is the backstop if a query ever runs without a
`SET ROLE`. Column-restricted grants mean that even while acting as
`mathsai_auth`, the connection cannot change `role`, `age_band`, `email` or `id`
on any user, create roles, bypass RLS, or read learning-data tables.

## Limitations / still to do

- The `EmailSender` is a capturing dev stub; a real provider is a later stage.
- No rate limiting or CAPTCHA yet (login/reset throttling belongs with the web
  layer in Stage 4); the timing-uniform login and enumeration-safe flows are in
  place.
- CSRF defence beyond `SameSite=Lax` (e.g. a token for state-changing POSTs) is a
  Stage 4 web concern.
- Account creation currently activates via the privileged `mathsai_auth` path, as
  designed; the web wiring (middleware calling `withUser`, setting the cookie)
  lands in Stage 4.
