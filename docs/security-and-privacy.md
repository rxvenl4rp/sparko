# Security and privacy rules

## Never commit

API keys, passwords, session secrets, tokens, private keys, database dumps or any
student information. Real values live only in a local, git-ignored `.env` (copy
`.env.example`) or the hosting platform's secret store.

Enforced by:

- `.gitignore`: `.env*`, key files, `data/`, `exports/`, `uploads/`, `backups/`, database files;
- `.githooks/pre-commit` → `scripts/check-secrets.mjs`: blocks staged files that
  match those paths or look like API keys, tokens, private keys or passworded
  connection strings;
- CI runs the same scan on every tracked file.

Test data must be clearly fake (e.g. "Test Student 1", `@example.test`).

## Children's data (UK GDPR and the ICO Children's Code)

Built in from Stage 1 onward:

- **Privacy by default:** profiles private, no public pages, no tracking or ads,
  no non-essential cookies.
- **Data minimisation:** store a display name, an age band (not a full date of
  birth unless law requires it), an optional school, and learning data. No home
  address, phone number or photos.
- **Age-appropriate registration:** the age band is asked first. Parental details
  are collected and consent requested **only where the law requires it**: for
  under-13s where consent is the lawful basis for processing. Otherwise none.
- **No personal data to AI providers:** only question content and opaque IDs.
- **Clear explanations** suited to the user's age: privacy notice, AI disclosure.
- **Export and deletion** of a user's data (Stage 9), retention limits, audit log.
- A data protection impact assessment template before launch (Stage 9).
