# Testing

Five layers, each with one command. All of them run in CI on every pull request.

| Layer | Command | What it proves |
| --- | --- | --- |
| Lint, types, unit tests (421) | `npm run check` | Reading an implant's GS1 barcode, Clinical rules, scores, dose timing, fluid balance, unit conversion, HL7, DICOM, multipart, money, mobile numbers, the reminder text, when a medicine runs out, sign-in logic. Pure code, no database. |
| Database tests (136) | `bash scripts/test-db.sh` | Wards, stays, the medicines round, fluid chart, handover, prescription sheet, unit conversion, billing, stock, supplier invoices and credit notes, agreement to reminders by message, the recall list, referrals, restricted records, imaging uploads and machine-sent studies against a real PostgreSQL, including races and "only once" rules. |
| Browser tests (45) | `npm run test:e2e` | The seven everyday workflows, every role's access, phone, tablet and desktop layouts, accessibility and keyboard use, in Chrome against the production build. |
| Access test (110 checks) | `node --env-file=.env scripts/smoke.mjs` | Every role over plain HTTP against a running server: what each can and cannot reach, security headers, sign-in rate limit. With `--two-step-required`, against a server started as installed, it checks only that staff without two-step sign-in are held at their account page; CI runs that first. |
| AI evaluation | `npx tsx --env-file=.env scripts/eval-ai.ts` | Triage, note drafts and the reference library on a small fictional set, with the local model. Not part of CI: it needs a model. |

The database and browser tests each create their own throwaway database, load the demo data, and drop the database at the end. They never touch the database in `.env`. The database tests refuse to run on a database whose name does not end in `_test` or `_e2e`.

## The browser tests

`npm run test:e2e` builds nothing itself beyond a missing production build: it creates the database `sanativa_e2e`, starts the built app on port 3187 (set `E2E_PORT` to change it) with a stand-in speech service, signs in once as each of the eight demo accounts through the real sign-in page, and runs:

1. A clinician signs in, opens a patient, reviews the history, records vitals and signs a note; the note is still there after a reload.
2. An AI note draft is produced by the local model, rated, edited and signed; another draft is discarded. Dictation sends a recording to the speech service and the text lands in the note box. The AI draft test is skipped, with a note in the report, on a machine without a model.
3. A test is ordered, collected and resulted at the laboratory bench; an outside system delivers a result by HL7.
4. A prescription is handed over from a stock batch and the shelf count falls.
5. A DICOM study is uploaded, viewed, reported and signed.
6. An administrator asks for a new account and sees half of its one-time password; the account cannot sign in; a physician confirms it and sees the other half, which stays on the page; a nurse cannot open the requests page. The administrator also sets up a ward and a price and verifies the audit log.
7. A patient sees their record, bills and who opened their record, and is refused everything else.
8. A nurse runs the medicines round (a repeated dose is refused as early), charts fluids, removes a wrong entry, adds a need to the nursing care plan, is refused a review of "worse" without a few words, records it with them, and saves a handover; the handover and the review survive a reload.
9. A prescription prints from the chart and from the patient's own portal; another patient cannot reach it.
10. A scanner gateway stores a study over DICOMweb: wrong key refused, wrong date of birth refused, right identifiers stored and visible on the chart.
11. An outside laboratory sends a culture with its sensitivities, a number that is not one (">14") and a message with nothing fileable: the culture is filed whole on the chart and waits for a physician to mark it read; the two numbers wait on the unfiled list until a physician records what was done. A nurse sees both lists and cannot close anything; the laboratory sees neither.
12. A nurse cannot record warfarin as given until a doctor, signed in separately, confirms a second check; an ordinary reason does not waive it.
13. The prescriber sees how the ward will read the instructions while typing them.
14. An administrator takes an audit receipt, checks the log against it, and a receipt for an entry that does not exist is reported as removal.
15. A patient reads their own discharge summary and follow-up.
16. A prescription is written as fields: the sentence it becomes is shown, fields that disagree block saving, an unknown name is questioned before anything is written, the printed sheet carries a Telugu line, and a pharmacist adds the name to the clinic's list.
17. The visit summary, discharge summary and bill print for the patient and for staff; another patient gets "not found"; the front desk cannot read the clinical papers and the doctor cannot read the bill.
18. The bench types a culture report against an order (a sensitivity with no organism is refused in words); the doctor reads it and marks it read.
19. The front desk records a patient's yes to WhatsApp reminders (nothing preselected); the schedule then offers a WhatsApp link, not SMS, whose text has no name and no reason for the visit; the reminder is recorded; the patient stops WhatsApp and turns SMS on in the portal and sees it in the access log; the desk sees the change and the earlier answer; a new mobile number ends the agreement.
20. The front desk opens the recall list from the schedule and sees a patient is due a visit, but not the medicine or the reason; records an unanswered call (nothing preselected), then that the family was reached, and the patient moves to "contacted"; a nurse sees which medicine; the laboratory has no list; "Book a visit" opens the booking form on that patient.
21. The front desk records that a patient has died (a tick that it is the right patient is required); the patient's page says "reported, not yet confirmed" and the portal still opens. A physician confirms: the patient's open portal session ends at the sign-in page, the booked visit is cancelled, and booking another is refused in words. The front desk asks to take it back and a nurse confirms: the patient can sign in again and the desk is shown the visits to book again.
22. A nurse admits a patient, sees it was the wrong one and withdraws the stay with a reason (refused without one): the page says "entered for the wrong patient", the HL7 download is a cancelled admission, and the patient can be admitted again. On the schedule the front desk undoes a wrong "Arrived" and a wrong "No-show", cancels and books again, and a visit marked done offers no further step.
23. With care-team access on (a second test server on the same database): a nurse with no tie to a newly registered patient is asked why, gives a reason, and cannot change the team; the desk books the patient a visit with the physician, who then opens the chart with no reason asked and names the nurse on the team; the nurse takes her own name off. The administrator's page says the setting is on. On the usual server the same nurse opens the same chart and there is no care team panel.
24. Still on that server: the front desk records a patient's own physician; it then registers a second patient and books her a visit with a physician, and a nurse who is outside that patient's care team sees "Not shown" on the schedule in place of the reason, while the desk sees the reason.
25. Still on that server: the physician admits the second patient; the administrator puts another nurse on that ward's roster; the first nurse, who a moment before could open the stay, now finds "Open chart, with a reason" on the bed board and an explanation with a link to the chart on the stay page; the administrator takes the name off and the stay opens to her again.
26. An administrator names a theatre (and is shown no list); a physician books an operation from the chart, choosing the side and the anaesthesia, and a second one for the same patient at an overlapping time is refused; a nurse names the anaesthetist from the list, keeps the count sheet (a closing count one swab short is saved only with what was done, then counted again), records an implant and finds it in the register by its lot, and records sign in, time out and sign out in order, after which the operation can no longer be moved or cancelled and is "done" on the list and the chart after a reload; the front desk has no theatre list. Then the surgeon is reminded on the Theatre page that a note is owed, is refused a signature until the note says what was done, saves a draft that is still there after a reload, signs it, adds a histology result to it, and is no longer reminded; a nurse reads the signed note and has no way to add to it. The list then says no anaesthetic record exists; the physician finds nothing chosen under "Anaesthesia given", is refused a signature until the anaesthesia and the drugs are written, signs the record, opens the printed sheet with both signed papers, and the list says the record is signed; the nurse reads the record and cannot add to it.
27. A physician books an operation and names its anaesthetist, a nurse records the sign in and then calls the operation off; the physician is told on the chart that it was called off, writes and signs the anaesthetic record, and the printed sheet is headed as the record of a called-off operation, with the reason and the drugs given.
28. A patient with no implant is told so on the portal; a physician books an operation, a nurse records the pauses, scans the implant's pack (a scanner's keystrokes, a misread digit refused, a label's second barcode, another pack, Enter never saving) and records it, signs out, prints the implant card from the chart, and the patient then finds "My implants" on the portal, opens the same card and sees in the access history that the clinic printed it.

Plus: admission to paid bill, restricted records, referrals, each role's menu and refusals, no sideways scrolling at 375, 768 and 1440 pixels, no serious or critical accessibility finding from axe (WCAG 2.1 A and AA) on 22 screens, keyboard-only sign-in with visible focus, and page timings.

Screenshots of the main screens are written to `test-results/evidence/`, and a full report to `test-results/report/`. Neither is committed. Chrome must be installed; no browser is downloaded.

## The upgrade test

`bash scripts/test-upgrade.sh [n]` answers one question: do the newest migrations (one by default; `3` for a release that added three) apply to a database that already holds the previous version's data? It builds a throwaway database with every migration except the newest, copies the rows of the development database into it (only the columns the older schema has), applies the newest migration the way a real upgrade does, and checks that no row was lost or added, that every prescription reads exactly as before, that no prescription written in words was given invented fields, and that nobody is locked out. The development database is only read. It is not part of CI, because CI has no earlier data to upgrade.

## What the tests do not cover

Real clinical data, real laboratory or imaging equipment, load beyond one user, long sessions, browsers other than Chrome, screen readers used by a person, and printing.
