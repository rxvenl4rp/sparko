# Legacy Chrome extension

`legacy/extension/` holds the original Maths AI Chrome extension (Manifest V3),
kept as a backup and reference. **Do not edit it.** `npm run check:legacy`, the
pre-commit hook and CI all fail if any file changes, is removed or is added.
`legacy/CHECKSUMS.sha256` holds the SHA-256 of each original file.

The only difference from the upload is the file names: the upload system had added
a random prefix (e.g. `f83bd152-bookworks.html`), which was removed so names
match what `manifest.json` expects. File contents are byte-for-byte identical.

## What it does

| File                  | Behaviour                                                                                                                                          |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `popup.*`             | Dark popup: Solve question, Full Answers, Bookworks, API settings                                                                                  |
| `service-worker.js`   | Screenshots the visible tab, sends it to Gemini, splits FINAL ANSWER / WORKING, auto-continues on token limit, shows an in-page overlay with Retry |
| `full-answers.*`      | Shows the latest full Gemini reply                                                                                                                 |
| `bookwork-tracker.js` | Content script on maths.sparx-learning.com; reads the answer from Sparx's page after "Correct!" and stores it                                      |
| `bookworks.*`         | Lists stored answers grouped by Bookwork code                                                                                                      |
| `options.*`           | Stores the user's own Gemini API key in extension storage                                                                                          |
| `styles.css`          | The dark design                                                                                                                                    |

## What the new platform reuses

- **Design:** every colour, radius and font is in `packages/ui/src/tokens.ts`; a test
  checks them against these files.
- **Ideas, re-implemented:** the answer/working split (becomes structured output),
  auto-continuation (part of each provider adapter), friendly error messages, and
  Bookwork grouping by code with numeric sorting.

## What is deliberately not ported

- `bookwork-tracker.js` and the Sparx `content_scripts` entry: reading Sparx's pages
  without permission, and storing answers to use in Sparx's Bookwork checks.
- Screenshot capture of third-party pages: questions enter only through
  connectors (authorised integrations, or the dev-only manual connector).
- Gemini: Google's terms don't permit it for this audience (see `ai-providers.md`).
- Client-side API keys: all provider keys live on the server.

## Issues noted (not fixed, since the folder is frozen)

- The Gemini API key is sent as a `?key=` URL parameter, so it can appear in logs.
  A request header is safer.
- `manifest.json` `name` was a third party's personal name; it has been redacted
  to "RV Maths" in this backup (and removed from the repository's history).
- The service worker falls back to `gemini-2.0-flash`; the options page defaults to
  `gemini-2.5-flash`.
