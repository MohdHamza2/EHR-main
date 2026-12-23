# Testing

Five layers, each with one command. All of them run in CI on every pull request.

| Layer | Command | What it proves |
| --- | --- | --- |
| Lint, types, unit tests (206) | `npm run check` | Clinical rules, scores, dose timing, fluid balance, unit conversion, HL7, DICOM, multipart, money, sign-in logic. Pure code, no database. |
| Database tests (37) | `bash scripts/test-db.sh` | Wards, stays, the medicines round, fluid chart, handover, prescription sheet, unit conversion, billing, stock, referrals, restricted records, imaging uploads and machine-sent studies against a real PostgreSQL, including races and "only once" rules. |
| Browser tests (30) | `npm run test:e2e` | The seven everyday workflows, every role's access, phone, tablet and desktop layouts, accessibility and keyboard use, in Chrome against the production build. |
| Access test (81 checks) | `node --env-file=.env scripts/smoke.mjs` | Every role over plain HTTP against a running server: what each can and cannot reach, security headers, sign-in rate limit. |
| AI evaluation | `npx tsx --env-file=.env scripts/eval-ai.ts` | Triage, note drafts and the reference library on a small fictional set, with the local model. Not part of CI: it needs a model. |

The database and browser tests each create their own throwaway database, load the demo data, and drop the database at the end. They never touch the database in `.env`. The database tests refuse to run on a database whose name does not end in `_test` or `_e2e`.

## The browser tests

`npm run test:e2e` builds nothing itself beyond a missing production build: it creates the database `sanativa_e2e`, starts the built app on port 3187 (set `E2E_PORT` to change it) with a stand-in speech service, signs in once as each of the eight demo accounts through the real sign-in page, and runs:

1. A clinician signs in, opens a patient, reviews the history, records vitals and signs a note; the note is still there after a reload.
2. An AI note draft is produced by the local model, rated, edited and signed; another draft is discarded. Dictation sends a recording to the speech service and the text lands in the note box. The AI draft test is skipped, with a note in the report, on a machine without a model.
3. A test is ordered, collected and resulted at the laboratory bench; an outside system delivers a result by HL7.
4. A prescription is handed over from a stock batch and the shelf count falls.
5. A DICOM study is uploaded, viewed, reported and signed.
6. An administrator creates an account, sets up a ward and a price, and verifies the audit log.
7. A patient sees their record, bills and who opened their record, and is refused everything else.
8. A nurse runs the medicines round (a repeated dose is refused as early), charts fluids, removes a wrong entry and saves a handover that survives a reload.
9. A prescription prints from the chart and from the patient's own portal; another patient cannot reach it.
10. A scanner gateway stores a study over DICOMweb: wrong key refused, wrong date of birth refused, right identifiers stored and visible on the chart.

Plus: admission to paid bill, restricted records, referrals, each role's menu and refusals, no sideways scrolling at 375, 768 and 1440 pixels, no serious or critical accessibility finding from axe (WCAG 2.1 A and AA) on 22 screens, keyboard-only sign-in with visible focus, and page timings.

Screenshots of the main screens are written to `test-results/evidence/`, and a full report to `test-results/report/`. Neither is committed. Chrome must be installed; no browser is downloaded.

## What the tests do not cover

Real clinical data, real laboratory or imaging equipment, load beyond one user, long sessions, browsers other than Chrome, screen readers used by a person, and printing.
