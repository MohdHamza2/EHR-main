# Status

What is finished, how it was checked, and what is still open. Updated 23 December 2026 for version 1.2.0 (branch `feat/hospital-platform`).

"Checked" always means it was actually run, on the development machine, against fictional data. Nothing here has been used with real patients, and no compliance or certification is claimed.

## Built and tested

| Area | What works | How it was checked |
| --- | --- | --- |
| Sign-in and sessions | password, lockout (including wrong passwords on the account page), rate limit, idle sign-out, immediate revocation, forced password change | unit tests, access test, browser test |
| Two-step sign-in | set-up, sign-in with a code or a single-use recovery code, reuse refused, administrator and command-line reset, optional enforcement | RFC 6238 test vectors, unit tests; set-up seen in a browser in 1.1 |
| Audit | every access to patient data; chained fingerprints; verification from the audit tab | unit tests; browser test presses "Check the log" |
| Roles | eight roles; administrators, laboratory, pharmacy and billing have no chart access | 76 access checks over HTTP; browser test of each role's menu and refusals |
| Chart, scores, care gaps | NEWS2 and direction, qSOFA, BMI, eGFR and slope, kidney failure risk, FIB-4, CHA₂DS₂-VASc, 12 care gaps | unit tests with hand-calculated cases; browser test opens every tab |
| Vitals and notes | record vitals, write, save, sign and discard notes; a signed note is final | browser test, with reload to prove it was saved |
| Prescribing safety | interactions, allergies, pregnancy, kidney, age; override with a reason | unit tests; browser test prescribes |
| Laboratory | orders, bench queue, collection, entry, critical flags, HL7 result import by paste or by an outside system | unit, database and browser tests |
| Pharmacy | hand-over list, repeat safety check, one hand-over per prescription, stock batches with expiry and reorder level, deliveries and corrections | unit, database and browser tests |
| Wards and stays | ward and bed set-up, bed board with NEWS2 and overdue observations, admit, move, discharge with a signed summary | database tests including two admissions racing for one bed; browser test |
| Referrals | letter, list of unanswered referrals, the specialist's answer | database and browser tests |
| Restricted records | restrict, reason to open or lift, 4-hour access, patient sees the reason, closed through every route | database tests of each route; browser test |
| Billing | price list, invoice from care given, each item billable once, issue, part payments, never more than owed, void, patient's bills | database and browser tests |
| Imaging | pictures and DICOM studies, upload checks, viewer, report and sign-off | unit, database and browser tests with synthetic images |
| AI scribe, brief, triage, result explanations | drafts with evidence check; rules decide triage | evaluation re-run on 23 Dec with unchanged figures; browser test drafts, rates, edits and signs a note with the local model |
| AI quality page | verdicts and counts per feature and model | browser test |
| Reference library | documents, search, cited answers | ranking tests, 12-question evaluation |
| Patient portal | record, results, messages, appointments, bills, access log with reasons, download | access test, browser test |
| Interoperability | FHIR R4 export (11 resource types), HL7 v2 in (ORU) and out (ADT, OML, ACK) | unit tests, browser test, access test |
| Layout and accessibility | no sideways scrolling at phone, tablet and desktop widths on 13 screens; no serious or critical axe finding on 22 screens; keyboard sign-in with visible focus | browser tests |
| Operations | Docker image and compose stack, migrations at start-up, health check, first administrator, backup with restore check | run by hand on 23 Dec, see [DEPLOYMENT.md](DEPLOYMENT.md) |

## Built, but not verified in real conditions

| Area | What is missing |
| --- | --- |
| Dictation | Tested with a stand-in speech service only. No speech model is installed, and none has been measured on clinical speech or Indian languages. |
| Imaging AI draft | Run on synthetic pictures only, never on a real study. Off by default. |
| DICOM viewer | Synthetic uncompressed CT-like images only. Not compared with a diagnostic workstation; not a certified display. |
| AI discharge and referral letters | The drafting path exists and falls back to writing by hand; the quality of a model-written letter is not measured. |
| HL7 interfaces | Hand-written and self-generated messages only; never exchanged with a real laboratory system or hospital system. |
| Docker | The app and database containers were run; the AI container, a TLS proxy and a Linux server were not. |
| Backup | One backup and restore on the development database. No schedule, no encryption, no off-site copy. |
| Hindi and other languages | Hindi output was read by the developer, not a fluent clinician; five other languages were not reviewed. |
| Two-step sign-in and recovery codes | Covered by unit tests; the recovery-code sign-in has not been driven through a browser test. |

## Test results on 23 December 2026

| Check | Result |
| --- | --- |
| `npm run check` (lint, types, unit tests) | clean, 162 tests passing |
| `bash scripts/test-db.sh` | 21 of 21 on a freshly created, migrated and seeded database |
| `npm run test:e2e` | 27 of 27 in Chrome against the production build (the AI draft test ran with the local model) |
| `npm run build` | succeeds |
| `scripts/smoke.mjs` | 76 of 76 |
| `npm audit` | 0 known vulnerabilities |
| Page timings in the browser test | main screens answered in 17 to 41 ms and loaded in under 100 ms, one user, local machine |
| AI evaluation | unchanged from 1.1, see [AI.md](AI.md) |
| Security review of the 1.2.0 code | 23 findings, none critical: 20 fixed, 1 partly, 2 open; 2 more found on the pull request and fixed; see [SECURITY.md](SECURITY.md) |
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
- An administrator can create or reset accounts, and so could sign in as someone else; it is audited. Password reset to the owner by email or SMS is not built.
- The laboratory, pharmacy and ward lists are audited as one list view, not per patient shown.
- DICOM: uncompressed greyscale single-frame files only; images are stored in the database.
- Outside laboratory results in a different unit are refused, not converted.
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
- MLLP listener; automatic sending of orders and admission messages
- Designed print layouts for prescriptions, summaries and bills; reminders by SMS or WhatsApp
- Insurance claims, purchase orders, theatre lists, nursing care plans, medication administration record
- Care-team access, multi-clinic support
- Monitoring and alerting, scheduled encrypted backups
- Fine-tuned models (no consented data exists to train on)

## Needs the owner

- Approve the download of a speech-to-text model (name, source and size will be stated first) so dictation can be measured.
- Approve the download of licensed sample radiology images, so the viewer can be tried on real anatomy.
- Accept the licence terms of any medical model yourself before it is downloaded (for example MedGemma).
- Register for the ABDM sandbox to obtain a client id and secret.
- Arrange a clinical review and a legal review (DPDP Act, consent, retention) before real patients.
