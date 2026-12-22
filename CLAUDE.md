# Sanativa Health EHR: working agreement

## What the owner asked for (standing instructions)

The owner is not a software engineer and has delegated technical decisions. These instructions apply to every session:

1. **Work autonomously.** Make the technical decisions; explain them in plain language afterwards.
2. **Benefit doctors and patients first.** Every feature must remove a real day-to-day problem for a clinician or a patient. Easy for doctors, easy for patients.
3. **Do it properly and honestly.** Verify, test and check that it runs in production before calling anything done. Never claim something works that was not run. Report what was not checked.
4. **No mock features.** A screen either works on real data or does not ship. Unfinished ideas go in `docs/ROADMAP.md`.
5. **AI must be free to run.** Only free, publicly available models. The default is a local model, so there is no bill and patient data stays on the machine.
6. **Production ready.** Security, audit, tests, CI and deployment files are part of the work, not an afterthought.
7. **Document and track everything.** Keep `README.md`, `docs/` and `CHANGELOG.md` current; commit in small, described steps.
8. **Keep token use low.** Prefer small complete changes over large rewrites.
9. **Go beyond what other EHRs offer**, but only with things that are real and verified.
10. The repository is https://github.com/MohdHamza2/EHR-main. Use only this one.

## Commands

| Task | Command |
| --- | --- |
| Run in development | `npm run dev` |
| All checks (lint, types, tests) | `npm run check` |
| Unit tests | `npm test` |
| Production build | `npm run build` then `npm start` |
| Apply database migrations | `npm run db:migrate` (dev) / `npm run db:deploy` (production) |
| Load demo data | `npm run db:seed` (needs `SEED_PASSWORD`; refuses in production) |
| Access test, every role | `node --env-file=.env scripts/smoke.mjs` against a running server |
| Measure the AI | `npx tsx --env-file=.env scripts/eval-ai.ts` |

After changing `prisma/schema.prisma`, stop the server first, then run `npm run db:migrate`. Delete `.next` when routes are moved.

## Rules of the codebase

- **Every read or write of patient data goes through `src/server/*.ts`.** Each function takes an `Actor`, calls `authorize(actor, permission)` first, validates input with zod, and writes an `audit()` row. Pages and server actions never query the database for patient data directly.
- **Server actions (`src/app/actions.ts`) are thin adapters** around those functions, wrapped in `attempt()`. Treat every server action as a public endpoint.
- **Least privilege.** Permissions live in `src/lib/auth/roles.ts`. Administrators manage accounts and read the audit log; they have no clinical access. Patients reach only their own record through `ownPatientId()`.
- **AI goes through `run()` in `src/lib/ai/tasks.ts`**, which masks identifiers for non-local endpoints, checks the answer against its source, and logs counts (never the text). AI output is always a draft a clinician reviews. Rules decide safety-critical things (triage, drug alerts, scores); a model may only escalate.
- **Clinical logic is pure and tested** in `src/lib/clinical/`. Every rule names its published source. Do not add a rule without a source and a test.
- **No national identity numbers** (SSN, Aadhaar) are stored. Only the ABHA health account number.
- **Secrets** live in `.env`, which is never committed and never printed.
- A known shortcut is marked in code as `// shortcut: <limit>, <when to upgrade>` and listed in `docs/ROADMAP.md`.

## Before saying "done"

`npm run check`, `npm run build`, start the server, `scripts/smoke.mjs`, and look at the changed screen in a browser. State plainly anything that was not run.
