# Architecture

Maths AI is **assignment-based**. The core loop:

1. A **connector** imports an assignment (title, due date, questions) for a student.
2. The student **selects** the assignment on the dashboard.
3. The web app creates an **assignment job**; a worker fans it out into one
   **question job** per question.
4. Each question job calls the **maths engine** (recognise → solve → hints → full working),
   checks the answer with a computer-algebra system, and saves the result.
5. The dashboard shows **live progress** and, alongside it, **all completed results**
   for the assignment. Each result opens hint-first; the student can step through
   or reveal the full worked solution with every calculation.
6. Completed answers and working are kept in the student's **Bookwork history**,
   grouped by assignment and Bookwork code.

```
 connectors ──► db ◄── web (dashboard, auth, results)
                 ▲          │ enqueue
                 │          ▼
               worker ◄── Redis queue
                 │
                 ▼
               engine ──► approved AI provider
```

## Packages

| Path                  | Purpose                                                                                                   | Stage |
| --------------------- | --------------------------------------------------------------------------------------------------------- | ----- |
| `apps/web`            | Next.js site: dashboard, registration, login, school selection, profiles, assignments, results            | 4, 7  |
| `apps/worker`         | BullMQ workers for assignment and question jobs                                                           | 5     |
| `packages/db`         | PostgreSQL schema and migrations (hand-written SQL, the source of truth), data access, row-level security | 1     |
| `packages/engine`     | Provider interface, adapters, age-band gate, answer checking                                              | 6     |
| `packages/connectors` | Connector interface, registry, dev manual connector, disabled Sparx stub                                  | 8     |
| `packages/ui`         | Dark design tokens and components, from the legacy extension                                              | 0, 4  |
| `packages/shared`     | Shared types and feature flags                                                                            | 0+    |
| `legacy/extension`    | Original Chrome extension, frozen                                                                         | 0     |

## Connectors

Every source of assignments implements one interface (Stage 8): list assignments,
fetch an assignment's questions, and optionally sync progress back where the
platform allows it. The rest of the system only talks to that interface, so adding
a platform means adding one connector.

- **Manual connector:** development and testing only. Creates real assignments
  through the same pipeline. Off by default and always off in production.
- **Sparx connector:** typed stub, permanently disabled until written permission
  is recorded. No scraping, credential collection, cookie extraction, anti-bot
  bypass or automated submission, now or later without permission.
- **Future platforms:** added via the same interface, using whatever authorised
  route they offer (public API, OAuth, LTI, partner agreement).

## Tech choices

TypeScript throughout · Next.js · PostgreSQL with hand-written SQL migrations as
the source of truth (see `database.md`) and row-level security for isolation ·
Auth.js (Maths AI accounts

- Microsoft Entra ID) · BullMQ on Redis · Vitest · SymPy (or similar) for answer checks.

A typed query client may be layered on the same database in a later stage; the
SQL migrations remain the source of truth either way.
