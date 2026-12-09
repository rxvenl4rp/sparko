# Development stages

Each stage ends with automated tests and a short demo, and needs approval before the next starts.

| #   | Stage                                                                                                                                                                           | Status                    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| 0   | Project setup, legacy backup, secret guards, design tokens, docs                                                                                                                | **Done, awaiting review** |
| 1   | Database: schools, users, profiles, connector links, assignments, questions, solutions (hints and steps separate), progress, Bookwork history, jobs, consent records, audit log | Not started               |
| 2   | Maths AI accounts: age band first, consent only where legally required, password hashing, sessions, rate limiting, roles                                                        | Not started               |
| 3   | Microsoft sign-in (Entra ID), account linking, clear message when a school admin hasn't approved the app                                                                        | Not started               |
| 4   | Dark dashboard from `packages/ui` tokens; registration, login, school search (GIAS), profile                                                                                    | Not started               |
| 5   | Workers: assignment job → per-question jobs, retries, idempotency, live status                                                                                                  | Not started               |
| 6   | Maths engine: provider interface, age-band gate, fake provider, first approved adapter, answer checking                                                                         | Not started               |
| 7   | Assignment screen: select assignment, live progress and completed results together; hint-first → next step → full working; Bookwork history                                     | Not started               |
| 8   | Connectors: interface, registry, dev manual connector, disabled Sparx stub, guide for new platforms                                                                             | Not started               |
| 9   | Before launch: export and deletion, retention, privacy notice, DPIA template, deployment                                                                                        | Not started               |
