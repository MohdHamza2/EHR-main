# Status

What is finished, how it was checked, and what is still open. Updated 26 December 2026 for version 1.13.1 (branch `feat/death-timing-limits`).

"Checked" always means it was actually run, on the development machine, against fictional data, plus (since 1.6) 31 openly licensed, de-identified sample scans for the DICOM reader. Nothing here has been used with real patients, and no compliance or certification is claimed.

## Built and tested

| Area | What works | How it was checked |
| --- | --- | --- |
| Sign-in and sessions | password, lockout (including wrong passwords on the account page), rate limit, idle sign-out, immediate revocation, forced password change | unit tests, access test, browser test |
| Two-step sign-in | required for staff unless switched off; set-up, sign-in with a code or a single-use recovery code, reuse refused, removal by two people or from the command line | RFC 6238 test vectors and unit tests; database test of the two-person removal |
| Audit | every access to patient data; chained fingerprints; verification from the audit tab; a receipt to keep outside the system and check later; a receipt saved with each backup | unit tests; database test (matching, missing and changed receipts); browser test takes a receipt and checks it |
| Account changes by two people | a new account, a password reset and removing two-step sign-in each need a different administrator or a physician to confirm; the one-time password is in two halves; an unconfirmed account cannot sign in; requests lapse after 72 hours; one person acts alone only where no second exists; since 1.6 an approver account the requester opened alone does not count as the second person until someone else vouches for it | database tests of every refusal (own request, own account, lapsed, twice, unconfirmed sign-in, the solo path); browser test in which an administrator asks, a physician confirms and reads the second half, and a nurse is kept out; database test of the vouching rule |
| Roles | eight roles; administrators, laboratory, pharmacy and billing have no chart access | 103 access checks over HTTP; browser test of each role's menu and refusals |
| Chart, scores, care gaps | NEWS2 and direction, qSOFA, BMI, eGFR and slope, kidney failure risk, FIB-4, CHA₂DS₂-VASc, 12 care gaps | unit tests with hand-calculated cases; browser test opens every tab |
| Vitals and notes | record vitals, write, save, sign and discard notes; a signed note is final | browser test, with reload to prove it was saved |
| Prescribing safety | interactions, allergies, pregnancy, kidney, age; override with a reason; a brand is checked as its ingredients, and every part of a combination is read | unit tests; database and browser tests prescribe |
| Prescriptions written as fields | dose, unit, route, frequency, times of day, only-when-needed with a least interval, days; read back as one sentence before saving; fields that disagree refused; free text still allowed | unit tests of every frequency, unit and route; database test; browser test |
| Unknown medicine names | the prescriber is asked what it contains and whether it is high-alert; "No" needs the ingredient; a published high-alert class cannot be answered away; on a ward an unclassified name needs a second check | unit, database and browser tests |
| Clinic medicine list | brand and local names with their ingredients and a high-alert mark, kept by pharmacists and physicians, audited; a corrected entry changes how earlier prescriptions are handled; CSV import script | database test; browser test adds a name; access test for every role. The import script was not run on a real list. |
| Laboratory | orders, bench queue, collection, entry, critical flags, HL7 result import by paste or by an outside system, conversion of listed units with the original kept; since 1.6 a message carrying several orders files each result under its own order, and a result for an order the app does not know is kept as unfiled | unit, database and browser tests; unit and database tests with two- and three-order messages |
| Pharmacy | hand-over list, repeat safety check, one hand-over per prescription, stock batches with expiry and reorder level, deliveries and corrections; since 1.7 purchase orders: written, sent, received against onto the shelf (never more than ordered, two people at once take turns), closed short or cancelled with a reason, and a list of low medicines on no open order; since 1.9 stock returned to a supplier (naming the supplier), the supplier's credit note recorded against each return, and a supplier's invoice recorded against its order, compared with what arrived, never entered twice, paid once with a reference (with a reason when it does not match), removed with a reason before payment | unit, database and browser tests |
| Wards and stays | ward and bed set-up, bed board with NEWS2 and overdue observations, admit, move, discharge with a signed summary | database tests including two admissions racing for one bed; browser test |
| Medicines round | due, overdue and early doses from the prescription's fields (fixed times of day) or its words; given, held, refused; allergy stop on the ingredients of a brand and on every alert; single dose once, across stays; a course of N days stops being due; doses due on the bed board; since 1.6 each fixed time is its own slot, so a missed dose stays on the round as overdue until it is given, held or refused, and cannot be recorded twice | unit tests of the timing rules; database tests; browser test of a round; unit and database tests of missed and repeated slots; browser test |
| Second check for high-alert medicines | insulin, anticoagulants, opioids, methotrexate and chemotherapy, anaesthetics, epidural and intrathecal routes, and injected potassium, magnesium, calcium, digoxin, sedatives and aminoglycosides (also when no route is written) are marked; brand names the rules map count; a different person must confirm from their own sign-in; a check is used once | unit tests, including that every opioid and anticoagulant the safety rules know is on the list; database and browser tests |
| How a prescription is read | shown to the prescriber while typing and to the nurse on the round; medicines with no readable timing counted on the bed board | a table of 66 wordings in the unit tests; browser test |
| Laboratory reports in words | a culture, microscopy or other text result is filed whole with its organisms and the sensitivities as sent; sensitivities are matched to their own culture or shown apart and marked; a list too long for the table goes into the text; only a physician marks a report read, once; the bench types a report against an order; preliminary reports and numbers are marked and keep the order open | unit tests on hand-written messages; database tests; two browser tests |
| Results lists | abnormal results, reports and unfiled results, 50 to a page with true totals and the age of the oldest; no ceiling | database test with more than a page; access test |
| Unfiled laboratory results | a number the laboratory did not give as one, a result in an unknown unit or not final is kept, shown on "Results to review" and the chart, counted in the menu, and closed only by a physician | database and browser tests |
| Fluid balance | intake and output by route, 24-hour balance, low urine output flag against weight, remove own entry | unit tests with worked values; database and browser tests |
| Shift handover | a nurse's note per stay, kept in order | database test; browser test with reload |
| Printed papers | prescription, visit summary (only the text written for the patient), discharge summary, bill or receipt on one layout, from the record and from the patient's portal; a Hindi or Telugu dosing line for prescriptions written as fields; buttons and menu hidden in print; since 1.6 the fixed headings also print in Hindi or Telugu beside the English | database tests of who may print what; browser test in print mode; access test; browser test of a Hindi receipt and a Telugu prescription |
| Referrals | letter, list of unanswered referrals, the specialist's answer | database and browser tests |
| Restricted records | restrict, reason to open or lift, 4-hour access, patient sees the reason, closed through every route | database tests of each route; browser test |
| Billing | price list, invoice from care given, each item billable once, issue, part payments, never more than owed, void, patient's bills; since 1.7 credit notes and refunds (numbered, reasoned, audited, on the printed bill and the patient's bills; a refund never exceeds what was overpaid) | unit, database and browser tests |
| Imaging | pictures and DICOM studies, upload checks, viewer, report and sign-off; since 1.6 RLE-packed files are read and big-endian files refused by name | unit, database and browser tests with synthetic images; 22 de-identified real scans and 9 pydicom files read by `scripts/check-dicom-samples.ts` |
| ABHA number check (practice mode) | a code is asked for and checked, differences from the registration are listed, the check is recorded as a practice check and cleared when the number changes; front desk, nurses and physicians only; five requests a minute | unit tests against a stand-in ABDM with a real key pair; database test; browser test with reload |
| Machine-interface limit | the laboratory and imaging addresses answer 429 beyond `INTERFACE_MAX_PER_MINUTE` messages a minute | unit test |
| Medicine-list importer | reads the Common Drug Codes for India files by their headings, dry run by default, never overwrites the clinic's own names | unit tests and a database test on made-up files |
| AI scribe, brief, triage, result explanations | drafts with evidence check; rules decide triage | evaluation re-run on 23 Dec with unchanged figures; browser test drafts, rates, edits and signs a note with the local model |
| AI quality page | verdicts and counts per feature and model | browser test |
| Reference library | documents, search, cited answers | ranking tests, 12-question evaluation |
| Schedule | day view, booking with a clash check, requests from the portal, arrival and no-show; since 1.8 reminder calls for booked visits (each attempt recorded, done once the patient is reached, never for a patient who asked not to be called) and a count of tomorrow's calls still to make; since 1.10 each patient's answer about reminders by SMS and by WhatsApp (every answer kept, one current per channel, for one mobile number, a parent for a child, changed by the patient in the portal), and a reminder sent from the clinic's own phone through a link and recorded only where the patient agreed | unit, database and browser tests |
| A death on the record (1.12) | recorded by one member of staff (reminders, messages and the recall list stop at once), confirmed or refused by a different one, at least one of the two a physician or a nurse; confirming closes the portal with its sessions, cancels visits still to come and refuses new ones; taking it back or changing the date needs two people the same way and reopens exactly what was closed; ending a stay as died opens the same step; a list of steps waiting; `deceasedDateTime` in the FHIR export for a confirmed death only; older records brought into line by the upgrade | 10 unit tests, 4 database tests (two people and who may refuse, portal and visits, ward death, ten kinds of older record through the upgrade twice), one browser workflow, access check for three roles |
| Mistakes put right, and after a death (1.13) | a stay entered for the wrong patient withdrawn (kept and marked, bed free at once, not billed, no longer proof the patient was alive; only while nothing is charted; a physician for a stay that has ended); a visit takes only the steps the schedule offers, with a wrong "Arrived" or "No-show" undone and a cancelled visit booked again after a clash check; after a confirmed death no hand-over, no new sample, no new medicine, test, referral or admission | 2 unit tests, 3 database tests, one browser workflow |
| Patient portal | record, results, messages, appointments, bills, discharge summaries and follow-up of ended stays, access log with reasons, download | access test, browser test |
| Interoperability | FHIR R4 export (12 resource types), HL7 v2 in (ORU) and out (ADT, OML, ACK), DICOMweb store for studies from a gateway, MLLP bridge | unit tests, database tests, browser test posting a study with wrong and right keys, bridge self-test |
| Layout and accessibility | no sideways scrolling at phone, tablet and desktop widths on 13 screens; no serious or critical axe finding on 22 screens; keyboard sign-in with visible focus | browser tests |
| Operations | Docker image and compose stack, migrations at start-up, health check, first administrator, backup with restore check, encrypted backup | Docker built and started again for 1.3 (10 migrations on an empty database, health check, interface keys); an encrypted backup was written, restored and shown to fail with a wrong passphrase on 23 Dec, see [DEPLOYMENT.md](DEPLOYMENT.md) |

## Built, but not verified in real conditions

| Area | What is missing |
| --- | --- |
| Dictation | A local Whisper model (large-v3-turbo q5_0, whisper.cpp) was run on this PC and measured on six English sentences spoken by synthetic voices: every word recognised, about 14 seconds a clip. **Hindi and Telugu were not measured**, and nothing was measured on real voices, accents or a noisy room. Recording from a microphone in the browser was not exercised by a test; choosing a recording was. |
| Imaging AI draft | Off by default. The adapter is tested against a stand-in model only; no medical image model has been downloaded or run (waiting for the owner to accept its terms). |
| DICOM viewer | The reader was run on 22 de-identified real scans (X-ray, CT, MR) and reads them all; the viewer screen itself was exercised with synthetic images. Not compared with a diagnostic workstation; not a certified display; no radiologist has looked. |
| ABHA check against ABDM | Only practice mode is known to work. The sandbox client follows third-party descriptions and has never spoken to ABDM; it needs the clinic's credentials. |
| Medicine-list importer | Never run on the real package: its column headings are not published, and the licence is the owner's to accept. |
| Hindi and Telugu headings on printed sheets | Written for this project; not checked by a native speaker. The sheet says so. |
| AI discharge and referral letters, AI handover draft | The drafting path exists and falls back to writing by hand; the quality of a model-written letter or handover is not measured. |
| Medicines round | The timing words were tested on written examples, not on a real ward's prescriptions; no clinician has reviewed the due and early rules. |
| Second check and high-alert list | Tested on written examples. No ward or pharmacist has reviewed the classes, the list of everyday generics treated as ordinary, the 30-minute window or the "no second person" path. No brand list is loaded. |
| Unfiled laboratory results | Hand-written messages only; never a real laboratory's culture or microscopy report. |
| Audit receipt in the backup | One encrypted backup run on the development database (restored cleanly, receipt written; a malformed address was refused without being echoed). No schedule, no off-site copy, and nobody has yet checked a log against a receipt weeks later. |
| Imaging interface (DICOMweb) | Synthetic studies built by the tests only; never a real scanner, gateway or PACS. |
| Analyser bridge (MLLP) | Its own self-test only; never a real analyser. |
| Printed papers | Checked in the browser's print mode; never printed on paper. Headings and free text are English. The Hindi and Telugu dosing phrases were written for this project and not reviewed by a native-speaking clinician. |
| Prescriptions written as fields | Tested on written examples; no prescriber or ward has used the form. Converting an old free-text prescription is done by hand. |
| Laboratory reports in words | Hand-written messages only; never a real laboratory's culture or microscopy report, and the parent-result linking (OBR-26, OBR-29) was not tried against a real system. |
| Two-person account changes | Driven by the tests; no clinic has run it with real staff, and the recovery process has not been rehearsed. |
| HL7 interfaces | Hand-written and self-generated messages only; never exchanged with a real laboratory system or hospital system. |
| Docker | The app and database containers were run; the AI container, a TLS proxy and a Linux server were not. |
| Backup | Plain and encrypted backups restored on the development database. No schedule was left running and there is no off-site copy. |
| Hindi and other languages | Hindi output was read by the developer, not a fluent clinician; five other languages were not reviewed. |
| Two-step sign-in and recovery codes | Covered by unit tests; the recovery-code sign-in has not been driven through a browser test. The browser tests run with enforcement off, as they did before it became the default. |

## Test results on 26 December 2026

| Check | Result |
| --- | --- |
| `npm run check` (lint, types, unit tests) | clean, 401 tests passing |
| `bash scripts/test-db.sh` | 87 of 87 on a freshly created, migrated and seeded database (1.13.1; one earlier run failed on the new test's own setup). For 1.13.0, 86 of 86 ( four earlier runs failed, each on a test: older tests that admitted a patient or put back a visit in ways the new rules refuse, and new tests with wrong inputs). For 1.12.0, 83 of 83 ( two earlier runs failed on the new death-record tests themselves: a message the test expected in other words, and a new rule the older test had not allowed for). For 1.11.0, 79 of 79. Two earlier runs failed in the new recall test itself: a misplaced comment in new code, then an assertion that expected one overdue item where the chart raised two. |
| `npm run test:e2e` | 44 of 44 in Chrome against the production build of the 1.13.1 code, where the bench is refused a sample time in the future and then files the report. For 1.13.0: 44 of 44, including a stay withdrawn by a nurse and wrong clicks undone on the schedule (two earlier runs failed in that new test itself: a text check that matched two things, and a field label shared with other fields, which was then renamed). For 1.12.0: 43 of 43, on each of four runs as the review fixes went in, including a death recorded by the front desk, confirmed by a physician (the patient's open portal session ends) and taken back with a nurse. For 1.11.0: 42 of 42, including the recall list as the front desk, a nurse and the laboratory. One earlier run failed in the last step of the new test, which looked at a hidden element. |
| `bash scripts/test-upgrade.sh` | the 1.13 migration applied to a copy of the data on the 1.12 schema: no row lost or added, prescriptions unchanged, foreign keys hold, schema up to date |
| `npm run build` | succeeds |
| `scripts/smoke.mjs` | 110 of 110 on the 1.13.1 build, before the review's small fixes |
| Docker (run again for 1.13.0) | image built from the final code, 26 migrations on an empty database, healthy, a staff page without sign-in redirects, first administrator created, removed afterwards. Nobody signed in to the containerised app. |
| `scripts/backup.sh` (run again for 1.13.0) | encrypted backup restored cleanly (26 migrations, audit receipt beside it) |
| AI handover draft | run once with qwen3:8b on a fictional stay: 35 seconds, situation-background-assessment-recommendation form, times on the clinic's clock, one unsupported statement removed by the evidence check. One run is not a measurement of quality. |
| `npm audit` | 0 known vulnerabilities |
| Page timings in the browser test | main screens answered in 17 to 41 ms and loaded in under 100 ms, one user, local machine |
| AI evaluation | unchanged from 1.1, see [AI.md](AI.md) |
| Security review of the 1.2.0 code | 23 findings, none critical: 20 fixed, 1 partly, 2 open; 2 more found on the pull request and fixed; see [SECURITY.md](SECURITY.md) |
| Security review of the 1.3.0 code | 11 findings, none critical: 9 fixed, 1 partly, 1 accepted; 1 more found on the pull request and fixed; see [SECURITY.md](SECURITY.md) |
| Security review of the 1.4.0 code | 13 findings, none critical: 11 fixed, 2 partly; 1 more found on the pull request and fixed; see [SECURITY.md](SECURITY.md) |
| Security review of the 1.5.0 code | 16 findings, none critical: 13 fixed, 1 partly, 2 open and documented; one more found by the browser tests and fixed; see [SECURITY.md](SECURITY.md) |
| Review of the 1.6.0 code | two independent reviewers. Security: 10 findings (1 high, 4 medium, 5 low), all fixed. Correctness: findings fixed except one limit, closed in 1.7 (a dose charted late now carries the time it was given). A third reviewer read the fixes themselves (7 more findings) and a fourth read those fixes (3 more); all fixed; see [SECURITY.md](SECURITY.md) |
| Review of the 1.7.0 code | one independent reviewer on the whole change: 8 findings (3 high, 5 medium), all fixed. A second on the fixes: 5 more (1 of them on the screen), all fixed. A third on those: 3 more (1 high: a name with "%" filed under another strength), all fixed; nobody independent has read those last three fixes; see [SECURITY.md](SECURITY.md) |
| Review of the 1.13.1 code | one independent read of the whole change: nothing of medium or higher severity; its low points are fixed (a result typed into the chart by hand had no check against the date of death; a blank sample time could be filed just after a death was confirmed). Codex was asked on the pull request; its answer is there |
| Review of the 1.13.0 code | two independent reads. First, of the whole change: nothing high, three medium (a cancelled portal request could be booked again with no clinician; a nurse could withdraw a stay a physician had discharged; a sample drawn before a death could no longer be reported), three low. Second, of the fixes: nothing of medium or higher severity, each fix confirmed, small points done or listed. All fixed or listed in [SECURITY.md](SECURITY.md). Codex was asked on the pull request; its answer is there |
| Review of the 1.12.0 code | five independent reads of the death record. Two of the whole change: 8 findings, one high (a death on the ward could be passed over and then undone), and 9 security findings, none high. Then three in turn, each of the fixes before it: 2 medium and 6 low; 2 medium and 5 low (both rounds mostly the upgrade of older records); the last, of the final fixes: nothing of medium or higher severity, three small points done. All fixed or listed in [SECURITY.md](SECURITY.md). Codex was asked on the pull request; on the seven before it, it answered that its usage limit was reached, and its answer this time is on the pull request |
| Review of the 1.11.0 code | two independent reviewers on the recall list. First: 11 findings, one high (a patient who died in hospital could still be listed, because nothing marked the record). Second, on the fixes: 9 findings, one high (a home medicine charted on a ward dropped off the list) and one medium (the reply to the desk still carried the reason). All fixed except the limits listed in SECURITY.md, twelfth review. A third reviewer read the second set of fixes and found nothing serious; the test it asked for is added. Codex: see the pull request. |
| Review of the 1.10.0 code | one independent reviewer on reminders by message: 10 findings, none high (the current answer could be cut off after twenty later answers; typed numbers could be turned into a different number; an adult's yes survived a corrected date of birth; a child's no needed a name in the browser; the form kept "Agrees" selected; a refusal looked like "not asked"; a link some roles could not use; no check for a patient who has died; the same yes could not be taken again under new wording; a test that could not pass as written), all fixed. A second reviewer on the fixes: 6 more, all in how typed numbers are read, one test and one wording, all fixed. A third, on the rewritten number reader: it could still turn a number with the 91 forgotten into a foreign one, accepted a country code starting with 0 and silently dropped letters; it was replaced by stricter rules with a test for each case, and three weak steps in the browser test were tightened. Nobody independent has read that last replacement. Codex: see the pull request. |
| Review of the 1.9.0 code | one independent reviewer on supplier invoices and credit notes: 6 findings (an invoice vanished from view when its order was cancelled; the same invoice could get in twice at the same moment; spacing got past the duplicate check; a mistyped invoice could not be corrected; older returns waiting for credit dropped off the list; an over-large amount gave an error page), all fixed with tests. A second reviewer on the fixes: 4 more (a clash between paying and removing gave a crash message; an unusual space character got past the duplicate check; the removal log did not name the invoice; a wrong hint), all fixed with tests. A third reviewer read those four fixes and found no fault in the code; it found three fixes with no test that would fail without them, and those tests were added. Nobody independent has read the added tests. |
| Review of the 1.8.0 code | one independent reviewer on reminder calls: 4 findings (the count included patients with no number; two desks could both record a call; a missing wording in the patient's access log; the note could not be typed in), all fixed. A second reviewer confirmed the four fixes and found one fault in the new form (an outcome was preselected), fixed; nobody independent has read that last one-line fix |
| Dictation with the real model | one recording sent from Chrome through the app to the local Whisper server: the right words in the note box in 11 seconds |
| Real scans | `scripts/check-dicom-samples.ts`: 22 de-identified scans and 4 library files read; 5 files in forms the viewer does not read refused with the reason |
| GitHub checks | run on the pull request; read the result there |

## Not checked

- Real patient data, real clinical use, any clinician's review of the rules, scores or wording.
- Load: more than one user at a time, or a large database.
- A screen reader used by a person; browsers other than Chrome; printing.
- Phone usability by real staff (only that pages fit the screen).
- An upgrade of a real installation. The four 1.7 migrations were applied to a copy of the development database on the 1.6 schema (1,387 rows, checked unchanged) and to empty databases; older versions were not.
- 1.13.1: no database table changed, so the upgrade test, Docker and the backup were not run again (last run for 1.13.0). The schedule hiding "Arrived" and "Visit done" for a visit after the day of death has no browser test; the server's refusal is tested. Nobody at a laboratory bench or a front desk has tried it.
- 1.13.0: the browser tests, the access check, Docker and the backup were last run before the final small points (the wording of one refusal, tests, documents); lint, types, unit tests and database tests were run after them, and GitHub runs its checks on the final commit.
- 1.13.0: GitHub's first run on the pull request failed the phone-width check on the schedule: an arrived visit now has three buttons, and with the wider fonts on GitHub's machines the row ran 20px past a phone's width. The buttons now wrap. The fault does not show with this machine's fonts (the check passes here with and without the fix), so GitHub's run is the proof.
- 1.13.0: nobody on a ward, at a front desk, at a pharmacy counter or at a laboratory bench has tried the new steps. The refusal to withdraw a stay that is on a bill has no test.
- The death record: no front-desk staff, nurse or physician has tried it; the words a relative might be told are not written anywhere; the upgrade of older records was replayed on made-up records in a test and on a copy of the demo data (which has no death in it), not on a real installation.
- Docker: nobody signed in to the containerised app (1.12.0 run: 25 migrations, otherwise as the 1.11.0 run: built from the final code, 24 migrations on an empty database, healthy, a staff page without sign-in redirects, first administrator created, removed afterwards).
- Refunds: nothing is sent to a bank or payment provider; a refund is a record that the money went back. No accountant has reviewed the credit-note and refund rules.

## Known limitations

- Any clinician can open any unrestricted chart; access is by role, audited and shown to the patient. There are no care teams.
- A restricted patient still appears by name on the ward board, the deteriorating-patient list and the results list; the inbox, schedule and registration details are not behind the restriction; the billing desk sees the names of services it bills.
- Two people acting together can still open or take over an account, as can anyone with command-line access to the server. While only one administrator exists, that person acts alone; an approver account opened then is marked "opened by one person" but not blocked.
- The laboratory, pharmacy and ward lists are audited as one list view, not per patient shown.
- DICOM: uncompressed greyscale single-frame files only; images are stored in the database.
- Outside laboratory results are converted only for the listed unit pairs; any other unit is refused.
- A prescription written in words is still read from its words, and the round then works from the interval since the last dose. A time of day nobody recorded stays listed for 24 hours; after that it is no longer shown as something to act on.
- No list of Indian brand names is included: an unfamiliar brand is asked about each time until the clinic adds it to its list. A wrong entry on that list makes the system check the wrong ingredient until it is corrected.
- A laboratory report in words is shown as sent and not interpreted: no breakpoint tables, no judgement of urgency. The results lists page by position, so an item dealt with by someone else moves the rest up one.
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
- Whole printed sheets in Hindi or Telugu (only the dosing line is); translation of free text; reminders sent by the system itself (a person sends each one), reminders in Hindi or Telugu
- Insurance claims, tax invoices, refunds, purchase orders, theatre lists, nursing care plans
- Care-team access, multi-clinic support
- Monitoring and alerting, off-site copies of backups, password reset by email or SMS (a reset passes through two members of staff instead)
- Fine-tuned models (no consented data exists to train on)

## Needs the owner

The exact steps, sources, costs and implications of the first five are in [OWNER-DECISIONS.md](OWNER-DECISIONS.md).

- Speech: the model is downloaded and measured in English. To measure Hindi and Telugu, approve the download of a few recordings with known words (for example Google FLEURS, CC BY 4.0), or record some yourself.
- Sample scans: done (TCIA de-identified set and pydicom test files, kept outside the repository). A radiologist has not looked at them in the viewer.
- Accept the licence terms of any medical model yourself before it is downloaded (for example MedGemma).
- Register for the ABDM sandbox to obtain a client id and secret.
- Optional: register with NRCeS and accept the SNOMED CT Affiliate Licence to obtain the Common Drug Codes for India, so Indian brand names are recognised without typing each one.
- Arrange a clinical review and a legal review (DPDP Act, consent, retention) before real patients. The clinical review now includes the high-alert classes, the list of everyday generics, and the Hindi and Telugu dosing phrases.
