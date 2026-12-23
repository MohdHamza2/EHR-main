# Status

What is finished, how it was checked, and what is still open. Updated 23 December 2026 for version 1.4.0 (branch `feat/closed-loop-safety`).

"Checked" always means it was actually run, on the development machine, against fictional data. Nothing here has been used with real patients, and no compliance or certification is claimed.

## Built and tested

| Area | What works | How it was checked |
| --- | --- | --- |
| Sign-in and sessions | password, lockout (including wrong passwords on the account page), rate limit, idle sign-out, immediate revocation, forced password change | unit tests, access test, browser test |
| Two-step sign-in | set-up, sign-in with a code or a single-use recovery code, reuse refused, administrator and command-line reset, optional enforcement | RFC 6238 test vectors, unit tests; set-up seen in a browser in 1.1 |
| Audit | every access to patient data; chained fingerprints; verification from the audit tab; a receipt to keep outside the system and check later; a receipt saved with each backup | unit tests; database test (matching, missing and changed receipts); browser test takes a receipt and checks it |
| Account resets | one administrator cannot reset both the password and two-step sign-in of an account until its owner has taken it back | database test, including that waiting does not lift it |
| Roles | eight roles; administrators, laboratory, pharmacy and billing have no chart access | 83 access checks over HTTP; browser test of each role's menu and refusals |
| Chart, scores, care gaps | NEWS2 and direction, qSOFA, BMI, eGFR and slope, kidney failure risk, FIB-4, CHA₂DS₂-VASc, 12 care gaps | unit tests with hand-calculated cases; browser test opens every tab |
| Vitals and notes | record vitals, write, save, sign and discard notes; a signed note is final | browser test, with reload to prove it was saved |
| Prescribing safety | interactions, allergies, pregnancy, kidney, age; override with a reason | unit tests; browser test prescribes |
| Laboratory | orders, bench queue, collection, entry, critical flags, HL7 result import by paste or by an outside system, conversion of listed units with the original kept | unit, database and browser tests |
| Pharmacy | hand-over list, repeat safety check, one hand-over per prescription, stock batches with expiry and reorder level, deliveries and corrections | unit, database and browser tests |
| Wards and stays | ward and bed set-up, bed board with NEWS2 and overdue observations, admit, move, discharge with a signed summary | database tests including two admissions racing for one bed; browser test |
| Medicines round | due, overdue and early doses from the prescription text; given, held, refused; allergy stop; single dose once; doses due on the bed board | unit tests of the timing rules; database tests including two nurses recording one dose at once; browser test |
| Second check for high-alert medicines | insulin, anticoagulants, opioids, methotrexate, injected potassium, magnesium and digoxin are marked; a different person must confirm before "given"; one check, one dose; held or refused spends it; "no second person" is its own recorded statement | unit tests of the list (names, brands, route words); database tests of every refusal; browser test with a nurse and a doctor signed in at once |
| How a prescription is read | shown to the prescriber while typing and to the nurse on the round; medicines with no readable timing counted on the bed board | a table of 66 wordings in the unit tests; browser test |
| Unfiled laboratory results | a result in words, in an unknown unit or not final is kept, shown on "Results to review" and the chart, counted in the menu, and closed only by a physician's note, which stays readable | database tests (two results with one name, a reused message number, a long report, a restricted record, each role); browser test through the laboratory interface |
| Fluid balance | intake and output by route, 24-hour balance, low urine output flag against weight, remove own entry | unit tests with worked values; database and browser tests |
| Shift handover | a nurse's note per stay, kept in order | database test; browser test with reload |
| Prescription on paper | current medicines, allergies, prescriber; from the chart and the patient's portal; buttons and menu hidden in print | database and access tests; browser test in print mode |
| Referrals | letter, list of unanswered referrals, the specialist's answer | database and browser tests |
| Restricted records | restrict, reason to open or lift, 4-hour access, patient sees the reason, closed through every route | database tests of each route; browser test |
| Billing | price list, invoice from care given, each item billable once, issue, part payments, never more than owed, void, patient's bills | database and browser tests |
| Imaging | pictures and DICOM studies, upload checks, viewer, report and sign-off | unit, database and browser tests with synthetic images |
| AI scribe, brief, triage, result explanations | drafts with evidence check; rules decide triage | evaluation re-run on 23 Dec with unchanged figures; browser test drafts, rates, edits and signs a note with the local model |
| AI quality page | verdicts and counts per feature and model | browser test |
| Reference library | documents, search, cited answers | ranking tests, 12-question evaluation |
| Patient portal | record, results, messages, appointments, bills, discharge summaries and follow-up of ended stays, access log with reasons, download | access test, browser test |
| Interoperability | FHIR R4 export (12 resource types), HL7 v2 in (ORU) and out (ADT, OML, ACK), DICOMweb store for studies from a gateway, MLLP bridge | unit tests, database tests, browser test posting a study with wrong and right keys, bridge self-test |
| Layout and accessibility | no sideways scrolling at phone, tablet and desktop widths on 13 screens; no serious or critical axe finding on 22 screens; keyboard sign-in with visible focus | browser tests |
| Operations | Docker image and compose stack, migrations at start-up, health check, first administrator, backup with restore check, encrypted backup | Docker built and started again for 1.3 (10 migrations on an empty database, health check, interface keys); an encrypted backup was written, restored and shown to fail with a wrong passphrase on 23 Dec, see [DEPLOYMENT.md](DEPLOYMENT.md) |

## Built, but not verified in real conditions

| Area | What is missing |
| --- | --- |
| Dictation | Tested with a stand-in speech service only. No speech model is installed, and none has been measured on clinical speech or Indian languages. |
| Imaging AI draft | Run on synthetic pictures only, never on a real study. Off by default. |
| DICOM viewer | Synthetic uncompressed CT-like images only. Not compared with a diagnostic workstation; not a certified display. |
| AI discharge and referral letters, AI handover draft | The drafting path exists and falls back to writing by hand; the quality of a model-written letter or handover is not measured. |
| Medicines round | The timing words were tested on written examples, not on a real ward's prescriptions; no clinician has reviewed the due and early rules. |
| Second check and high-alert list | Tested on written examples. No ward has reviewed the list, the 30-minute window or the "no second person" path; a brand name that is not listed gets no check. |
| Unfiled laboratory results | Hand-written messages only; never a real laboratory's culture or microscopy report. |
| Audit receipt in the backup | One encrypted backup run on the development database (restored cleanly, receipt written; a malformed address was refused without being echoed). No schedule, no off-site copy, and nobody has yet checked a log against a receipt weeks later. |
| Imaging interface (DICOMweb) | Synthetic studies built by the tests only; never a real scanner, gateway or PACS. |
| Analyser bridge (MLLP) | Its own self-test only; never a real analyser. |
| Printed prescription | Checked in the browser's print mode; never printed on paper. English only. |
| HL7 interfaces | Hand-written and self-generated messages only; never exchanged with a real laboratory system or hospital system. |
| Docker | The app and database containers were run; the AI container, a TLS proxy and a Linux server were not. |
| Backup | Plain and encrypted backups restored on the development database. No schedule was left running and there is no off-site copy. |
| Hindi and other languages | Hindi output was read by the developer, not a fluent clinician; five other languages were not reviewed. |
| Two-step sign-in and recovery codes | Covered by unit tests; the recovery-code sign-in has not been driven through a browser test. |

## Test results on 23 December 2026

| Check | Result |
| --- | --- |
| `npm run check` (lint, types, unit tests) | clean, 297 tests passing |
| `bash scripts/test-db.sh` | 48 of 48 on a freshly created, migrated and seeded database |
| `npm run test:e2e` | 35 of 35 in Chrome against the production build (the AI draft test ran with the local model) |
| `npm run build` | succeeds |
| `scripts/smoke.mjs` | 83 of 83 |
| Docker (app and database only) | image built; all 12 migrations applied on an empty database; healthy; first administrator created once; sign-in guard and laboratory key enforced; an unmatched laboratory message refused with nothing kept; containers and volume removed afterwards |
| `scripts/backup.sh` | encrypted backup restored cleanly with an audit receipt beside it; a malformed address refused without being echoed |
| AI handover draft | run once with qwen3:8b on a fictional stay: 35 seconds, situation-background-assessment-recommendation form, times on the clinic's clock, one unsupported statement removed by the evidence check. One run is not a measurement of quality. |
| `npm audit` | 0 known vulnerabilities |
| Page timings in the browser test | main screens answered in 17 to 41 ms and loaded in under 100 ms, one user, local machine |
| AI evaluation | unchanged from 1.1, see [AI.md](AI.md) |
| Security review of the 1.2.0 code | 23 findings, none critical: 20 fixed, 1 partly, 2 open; 2 more found on the pull request and fixed; see [SECURITY.md](SECURITY.md) |
| Security review of the 1.3.0 code | 11 findings, none critical: 9 fixed, 1 partly, 1 accepted; 1 more found on the pull request and fixed; see [SECURITY.md](SECURITY.md) |
| Security review of the 1.4.0 code | 13 findings, none critical: 11 fixed, 2 partly; 1 more found on the pull request and fixed; see [SECURITY.md](SECURITY.md) |
| GitHub checks | run on the pull request; read the result there |

## Not checked

- Real patient data, real clinical use, any clinician's review of the rules, scores or wording.
- Load: more than one user at a time, or a large database.
- A screen reader used by a person; browsers other than Chrome; printing.
- Phone usability by real staff (only that pages fit the screen).
- An upgrade of a real 1.1 installation holding data. The new migrations were applied to the development database and to empty databases.

## Known limitations

- Any clinician can open any unrestricted chart; access is by role, audited and shown to the patient. There are no care teams.
- A restricted patient still appears by name on the ward board, the deteriorating-patient list and the results list; the inbox, schedule and registration details are not behind the restriction; the billing desk sees the names of services it bills.
- An administrator can create or reset accounts. One administrator cannot reset both the password and two-step sign-in of an account, but an account without two-step sign-in can still be taken over by a password reset, and an administrator can create a second administrator account. All of it is audited. Password reset to the owner by email or SMS is not built.
- The laboratory, pharmacy and ward lists are audited as one list view, not per patient shown.
- DICOM: uncompressed greyscale single-frame files only; images are stored in the database.
- Outside laboratory results are converted only for the listed unit pairs; any other unit is refused.
- The medicines round works from the interval since the last dose, not from fixed round times. Timing and the high-alert mark are read from free text; prescribing is not structured.
- A laboratory result in words is shown to a physician but is not filed in the results table; the unfiled list shows the oldest 100.
- An audit receipt proves the log only up to its own entry, and only if someone keeps it outside the system and checks it.
- A stock batch is offered only when the prescription names the strength exactly as the shelf item does.
- Billing has no tax, insurance claims, refunds or credit notes.
- One clinic per installation; appointment times use the server's time zone.
- The audit chain proves the log was not altered by someone without the server's key; someone with both database access and the key could rebuild it.
- The reference library's quote check proves a quote is in the cited passage, not that the passage answers the question (1 of 10 sentences cited a neighbouring rule).

## Not built

Details and order in [ROADMAP.md](ROADMAP.md).

- ABDM / ABHA integration beyond storing the ABHA number (needs the owner's sandbox registration)
- A bundled speech model for dictation
- Compressed, colour and multi-frame DICOM; receiving studies from a scanner or PACS
- DICOM query and retrieve; automatic sending of orders and admission messages
- Designed print layouts for visit summaries, discharge summaries and bills; printed sheets in Hindi or Telugu; reminders by SMS or WhatsApp
- Insurance claims, tax invoices, refunds, purchase orders, theatre lists, nursing care plans
- Care-team access, multi-clinic support
- Monitoring and alerting, off-site copies of backups, password reset by email or SMS
- Fine-tuned models (no consented data exists to train on)

## Needs the owner

The exact steps, sources, costs and implications of the first four are in [OWNER-DECISIONS.md](OWNER-DECISIONS.md).

- Approve the download of a speech-to-text model (name, source and size will be stated first) so dictation can be measured.
- Approve the download of licensed sample radiology images, so the viewer can be tried on real anatomy.
- Accept the licence terms of any medical model yourself before it is downloaded (for example MedGemma).
- Register for the ABDM sandbox to obtain a client id and secret.
- Arrange a clinical review and a legal review (DPDP Act, consent, retention) before real patients.
