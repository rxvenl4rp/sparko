# Maths AI

An assignment-based maths platform for school students and adult learners.
Students pick an assignment; background workers process each question; the
dashboard shows progress and all completed answers and explanations together,
hint-first with the full worked solution available on request.

Assignments come in through **connectors**. Third-party platforms are only
connected through routes they authorise. The Sparx connector is disabled until
written permission is obtained.

**Status:** Stage 0 (project setup). See [`docs/stages.md`](docs/stages.md).

## Layout

```
apps/web            Student website (Next.js)              Stage 4, 7
apps/worker         Background job workers (BullMQ)        Stage 5
packages/db         Database schema and migrations         Stage 1
packages/engine     Provider-independent maths engine      Stage 6
packages/connectors Learning-platform connectors           Stage 8
packages/ui         Dark design tokens (from the extension)
packages/shared     Shared types and feature flags
legacy/extension    Original Chrome extension (frozen, do not edit)
docs/               Architecture, AI providers, privacy, stages
scripts/            Secret scanner and legacy-integrity check
```

## Getting started

Requires Node 22+ and Docker.

```sh
npm ci                       # installs from the lockfile; also enables the pre-commit hook
cp .env.example .env         # fill in local values; .env is never committed
npm run services:up          # Postgres + Redis on localhost
npm run check                # legacy check, secret scan, format, types, tests
```

Use `npm ci` (not `npm install`). A bug in npm 10.9 crashes a fresh `npm install`
while resolving Vitest 4's optional peer dependencies; `npm ci` installs from the
committed lockfile and is unaffected. If you ever need to regenerate the lockfile,
run `npm install --legacy-peer-deps`.

## Rules

- Never commit API keys, passwords, secrets or student information. See
  [`docs/security-and-privacy.md`](docs/security-and-privacy.md).
- Never edit `legacy/extension/`. See [`docs/legacy-extension.md`](docs/legacy-extension.md).
- Only use AI providers marked approved in [`docs/ai-providers.md`](docs/ai-providers.md).
