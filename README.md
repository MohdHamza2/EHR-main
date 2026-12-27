# Sanativa Health EHR

An electronic health record for clinics and small hospitals, built around one idea: **the AI may draft, but it must show its evidence, and safety decisions are made by published rules, not by a model.** It runs entirely on your own machine with a free local model, so there is no AI bill and patient data does not leave the building.

> **Status: working software, not a certified product.** Everything described below runs and is tested, on fictional demo data. It has not been validated in a clinic, is not a registered medical device, and has not been through a compliance audit. Read [docs/SECURITY.md](docs/SECURITY.md) before putting real patient data in it.

## What it does

**For the clinician**

- **Today** worklist: patients whose vitals suggest deterioration (NEWS2), abnormal results nobody has acknowledged (critical first), today's appointments, urgent patient messages.
- **Chart** with scores calculated from the record: NEWS2, qSOFA, BMI with Asia-Pacific cut-offs, eGFR (CKD-EPI 2021) and CKD stage.
- **Where the patient is heading**, not only where they are: whether the early-warning score is rising or falling since the last set of vitals, how fast kidney function is falling per year (KDIGO), the risk of kidney failure in 2 and 5 years (KFRE), and a liver fibrosis index (FIB-4). Each line names its source and the results it was calculated from.
- **Test orders**: order laboratory tests from the chart; the laboratory works them from its own queue and the results come back to the chart and to the "Results to review" list, critical ones first.
- **Imaging**: file pictures or the original DICOM files of X-ray, CT, MRI or ultrasound studies against the patient (the patient number inside the files is checked), look through them in a viewer with window level and width, CT presets and scrolling, and write and sign the report. A signed report cannot be changed. If the clinic configures an image-capable model, a physician can ask for a draft report to edit; that is experimental and off by default. See [docs/RADIOLOGY.md](docs/RADIOLOGY.md).
- **Reference library**: ask a question and get an answer built only from the documents your clinic loaded, with the exact quoted passage behind every sentence. When the library has nothing, it says so.
- **Care that is due**: 12 preventive and chronic-disease checks (for example HbA1c in diabetes, statin in diabetes aged 40 to 75), each naming its guideline.
- **Prescribing safety**: every order is checked against the patient's medicines, allergies (including cross-reactivity), problems, pregnancy, age and kidney function. Serious alerts block the order until the prescriber records a reason, which is audited.
- **AI scribe**: paste a visit conversation and get a SOAP note plus a plain-language summary for the patient. Each statement must quote the words that support it; anything that cannot be found in the conversation or chart is flagged, and numbers that were said but left out are listed.
(m) => m
- **Dictation**: record the visit or choose a recording, and the text lands in the scribe box to correct before drafting. Works once the clinic points it at a speech service; none is bundled.
- **Wards**: a bed board showing who is in each bed, the day of stay, the latest early-warning score and whose observations are overdue; admit, move and discharge from the chart.
- **Medicines round, fluid chart and handover** on every hospital stay: which doses are due or overdue (read from the prescription, with the published timing window), a stop when the drug matches an allergy or the dose would be a repeat, intake and output with a low-urine-output warning, and a shift handover the nurse writes or starts from a checked AI draft.
- **A second check for high-alert medicines** (insulin, anticoagulants, opioids and others from the ISMP list): a dose cannot be recorded as given until a different person, signed in as themselves, confirms an independent check. The prescriber and the nurse both see, in plain words, how the system read the dosing instructions.
- **Prescriptions written as fields**: dose, route, how often, times of day and number of days, read back as one sentence before saving. On a ward the round follows those times. Writing in words still works.
- **An unknown medicine name is questioned**: a brand neither the safety rules nor the clinic's own list knows makes the prescriber say what it contains and whether it is high-alert; on a ward a name nobody has classified is handled as high-alert, so it cannot slip past the second check by being unfamiliar.
- **Culture and microscopy reports**: filed whole, with each organism and the sensitivities exactly as the laboratory reported them, and kept on "Results to review" until a physician marks them read. Nothing is interpreted.
- **No lost results**: abnormal results wait for a physician's acknowledgement, and a result an outside laboratory sent that could not be filed (a culture report in words, an unknown unit) waits on the same list until a physician records what was done.
- **Discharge summaries and referral letters**, written by hand or drafted from the chart with the same evidence check, then signed. Referrals stay on a list until the specialist answers.
- **A verdict on every AI draft**: "usable" or "wrong", counted on an AI quality page so the clinic can see whether a model is earning its place.
- **Inbox** of patient messages, triaged by red-flag rules in English, Hindi and Telugu, with an optional AI-drafted reply for review.
- **Terminology search**: ICD-10 and medicine names from the US National Library of Medicine's free service.
- **FHIR R4 export** of a patient's record, and **HL7 v2** messages for admissions and laboratory orders. See [docs/INTEROPERABILITY.md](docs/INTEROPERABILITY.md).

**For the patient**

- Their medicines, results, conditions, allergies, vaccines and visit summaries in plain words.
- **"What does this mean?"** on any result, answered in the patient's own language (English, Hindi, Telugu, Urdu, Tamil, Bengali, Marathi) and checked so it uses only the numbers in the result. Works without AI too.
- Messages to the care team. A message that describes a possible emergency immediately shows **"Call 112 now"**.
- Appointment requests, refill requests.
- **Who has seen my record**: every staff access, in plain language, including the reason given when a restricted record was opened.
- **My bills**: issued and paid invoices.
- **My hospital stays**: the discharge summary and the follow-up arranged, once a stay has ended.
- **Print my papers**: the prescription (with a Hindi or Telugu dosing line when it was written as fields), the summary of a visit, a discharge summary, a bill or receipt, each on one clean page.
- **Download my record** in FHIR format.

**For the clinic**

- Seven staff roles and a patient role with least-privilege permissions. Administrators manage accounts but cannot read clinical data. Laboratory technicians and pharmacists see their own work queue and never a chart.
- **Laboratory bench**: queue of ordered tests (urgent first), sample collection, result entry with automatic abnormal and critical flags, and import of results from an outside laboratory as HL7 v2 messages. A result is filed only when the record number and the date of birth both match the patient, and only when it is reported in the unit this record uses; nothing is converted silently.
- **Pharmacy counter**: prescriptions waiting to be handed over, each checked again against the patient's allergies and current medicines at the counter. A serious alert must be confirmed before the hand-over is recorded.
- **Pharmacy stock and purchasing**: batches, expiry dates and reorder levels; a hand-over can take units from a batch and refuses an expired or wrong one. Since 1.7 the pharmacist writes a purchase order, marks it sent and receives each delivery against it, never more than was ordered; the order's cost is kept apart from the price a patient is charged.
- **Schedule and reminders**: the day's appointments, booking with a clash check, and (since 1.8) the reminder calls to make for tomorrow's visits, each attempt recorded; a patient can ask not to be called. Since 1.10 a patient's agreement to reminders by SMS and by WhatsApp is recorded (at the desk, or by the patient in the portal), and the desk sends a reminder from the clinic's own phone through a link, only where the patient agreed. The system itself sends nothing. Since 1.11 a recall list shows who is due a visit with none booked (a continuing medicine running out, or an overdue diabetes or blood pressure check); the desk sees only that a visit is due, and records each call or agreed message.
- **A death on the record** (1.12): one member of staff records it, which stops reminders at once; a different one confirms, at least one of the two a physician or a nurse. Confirming closes the patient portal, cancels visits still to come and refuses new ones. A mistake is taken back by two people the same way, which reopens the portal and shows the desk which visits to book again. Ending a hospital stay as died opens the same step. Since 1.13, once a death is confirmed nothing new is started: no hand-over at the pharmacy, no new sample, no new medicine, test, referral or admission.
- **Mistakes put right** (1.13): a hospital stay entered for the wrong patient is withdrawn (kept, marked, the bed free at once) while nothing is charted in it; a wrong "Arrived" or "No-show" on the schedule is undone and a cancelled visit booked again; a visit that was done cannot be changed.
- **Times around a death** (1.13.1): a visit dated after the day of a confirmed death cannot be marked as attended, and the laboratory bench says when a sample not ticked as collected was taken, never after the death.
- **Billing**: a price list, invoices built from the care actually given (each visit, test, study, bed-day and medicine billable once), part payments, and nothing collected beyond what is owed. Since 1.7 a credit note takes a wrong charge off an issued bill and what was overpaid can be refunded, never more than the clinic holds.
- **Restricted records**: a physician can mark a record so that anyone opening it must first type a reason; the access is timed, audited and shown to the patient.
- **Care-team access** (1.14, a clinic setting, off by default): a physician, nurse or medical assistant opens a chart freely only when on the patient's care team (the clinician of a visit, the day's clinic staff, the ward during a stay, or named by hand). Anyone else types a reason, which is timed, audited and shown to the patient.
- **Messages and visit reasons follow the chart rule** (1.15): a message from a patient whose chart the reader may not open without a reason is listed with its urgency only, and clinicians do not read such a patient's visit reason off the schedule. The patient's own physician can be recorded, and the attending physician of a hospital stay is chosen by account.
- **Ward rosters and handover** (1.16): the administrator lists the nurses of each ward, and where the clinic uses care-team access a ward with a roster opens its patients' charts to those nurses only. The attending physician can be changed during a stay, by someone on the team for a colleague.
- **Nursing care plans** (1.17): on a hospital stay, each thing the patient needs from nursing with its aim, what is to be done and how often to look again; every review recorded with who and when; an overdue review shown on the bed board; the plan given to the handover draft and included in the record export.
- **Operating theatre lists** (1.18): theatres set up by the administrator; operations booked from the chart with the side always chosen; a theatre, patient or surgeon refused in two places at once; the day's list per theatre; sign in, time out and sign out recorded in order after the WHO Surgical Safety Checklist's three pauses.
- **Laboratory interface**: an outside laboratory system can post results as HL7 v2 messages and gets a proper acknowledgement.
- **Imaging interface**: a scanner gateway or PACS can send studies over DICOMweb; a study is filed only when the record number and date of birth both match. A small bridge serves analysers that only speak MLLP. Outside results in a listed unit are converted with the original value kept.
- **Two-step sign-in** with any authenticator app (TOTP), required for all staff unless switched off, with single-use recovery codes for a lost phone.
- **Two people for every account change**: a new account, a password reset and removing two-step sign-in are asked for by one administrator and confirmed by another or by a physician. The one-time password is split between them, so nobody can open or take over an account alone.
- **The clinic's own medicine list**: brand and local names, what each contains, and which this clinic treats as high-alert.
- Audit log of every access to patient data. If the audit record cannot be written, the action is refused. Each entry is chained to the one before it with a keyed fingerprint, and an administrator can check that nothing was edited, removed or inserted.
- Account lockout, sign-in rate limit, 15-minute idle sign-out, sessions that end the moment a password changes or an account is deactivated.

## Run it

Needs Node.js 22 or later, PostgreSQL, and (for the AI features) [Ollama](https://ollama.com).

```bash
npm install
cp .env.example .env          # then fill in DATABASE_URL, NEXTAUTH_SECRET, SEED_PASSWORD
npm run db:migrate
npm run db:seed               # six fictional patients and eight demo accounts
ollama pull qwen3:8b          # optional: the free local model, about 5 GB
npm run dev
```

Open http://localhost:3000 and sign in as `dr.rao@sanativa.health`, `nurse.priya@sanativa.health`, `frontdesk@sanativa.health`, `lab@sanativa.health`, `pharmacy@sanativa.health`, `admin@sanativa.health` or the patient `asha.verma@example.com`, with the `SEED_PASSWORD` you chose.

Without Ollama everything still works; the AI buttons say the assistant is unavailable and the result explanation falls back to fixed wording.

To run it for real use (production build, Docker, first administrator, backups), see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). To try the DICOM viewer, `npx tsx scripts/make-sample-dicom.ts SH0000000002` writes a synthetic study into `sample-dicom/` to upload on that patient's Imaging tab.

## How it was checked

| Check | Result on 27 Dec 2026 (version 1.18.0) |
| --- | --- |
| `npm audit` | 0 known vulnerabilities |
| Lint and type-check | clean |
| Unit tests (`npm test`) | 409 passing: the three theatre pauses in order, when theatre times clash, when a care plan review is due and how a need is exported, what counts as after a death, the steps a visit can take, a date of death that cannot be right (in the future, before birth, before a visit attended or a ward admission), who may decide a step and who may refuse it, when a continuing medicine runs out (a short course neither renews nor hides it, to the millisecond at both ends), the message that a visit is due, reading a mobile number and refusing one that could be read two ways (including 6,000 generated typings), the reminder text, a supplier's invoices against what arrived, the balance of an invoice after credit notes and refunds, HL7 building and parsing including several orders in one message and cultures, dose times and missed doses, prescription fields and wordings, the high-alert list, medicine names and the Common Drug Codes importer, ABHA numbers and name comparison, DICOM reading including RLE-packed files, the speech word-error measure, printed-sheet words, scores and risk equations, drug safety, care gaps, triage, evidence check, search ranking |
| Database tests (`bash scripts/test-db.sh`) | 115 passing on a freshly created, migrated and seeded database: theatre lists (who may set up, book and run a list, clashes, the pauses, a closed record, a death), the nursing care plan (who may write, overdue reviews, closing once, the restricted record, the export), ward rosters, the change of attending physician, the attending physician by account, the own physician, the veiled inbox and visit reasons, care-team access (who is on a team, a reason for everyone else, lists, naming a colleague), a visit after the day of death not marked as attended and a sample never dated after a death, a visit taking only sensible steps, a stay entered for the wrong patient withdrawn, nothing new started after a confirmed death, the death record (two different people, one of them clinical; the portal closed and reopened; visits cancelled and not put back; a ward death; ten kinds of older record through the upgrade, twice), the recall list (who is on it and who is not, what the desk is not told, a message only with an agreement that covers it, two desks at once, a death recorded at discharge), agreement to reminders by message (one current answer per channel even with four desks at once, ended by a new number or a corrected date of birth, a parent for a child, a patient's own answer only), supplier invoices (matched to what arrived, never entered twice even by four people at once, paid once, removed with a reason before payment), credit notes for returns, reminder calls (each attempt, two desks at once, a patient who asked not to be called), late charting and the second check it may use, credit notes and refunds, purchase orders received by two people at once, results filed under their own order, one record per dose time, the ABHA practice check, vouching for an account, the interface limit, the medicine-list loader, the image model staying off, and everything from earlier versions (two-person account changes, structured prescribing, culture reports, printed papers, the second check, the audit receipt, stays, beds, billing, stock, referrals, restricted records) |
| Browser tests (`npm run test:e2e`) | 45 passing in Chrome against the production build: the everyday workflows, every role, phone, tablet and desktop, accessibility (axe, WCAG 2.1 A and AA), keyboard use, page timings |
| Production build | succeeds |
| `scripts/smoke.mjs` | 110 access checks pass across all eight roles against the running production build |
| Upgrade (`bash scripts/test-upgrade.sh`) | the 1.18 migration applied to a copy of the data on the 1.17 schema: no row lost or added, prescriptions unchanged, foreign keys hold |
| Docker (repeated for 1.18.0 on 27 Dec) | image builds; app and database start; all 31 migrations apply on an empty database; health check passes; a new install creates its first administrator; a staff page without sign-in redirects. Nobody signed in to the containerised app this time |
| Backup (repeated for 1.18.0 on 27 Dec) | `scripts/backup.sh` wrote an encrypted backup and restored it into a throwaway database with matching counts and all 31 migrations |
| `scripts/eval-ai.ts` with qwen3:8b | re-run, unchanged; see [docs/AI.md](docs/AI.md) |
| Independent review | twenty rounds. The twentieth read 1.18.0: nothing critical or high; five medium points (a finished operation still held its time, a stale "Recorded." under the next pause, operations called off by a death reported nowhere, an unconfirmed death report blocking the theatre, an operation past midnight dropping off the list), all fixed. The nineteenth read 1.17.0: one high finding (a stay with care plan needs could be withdrawn as entered for the wrong patient) and one medium, both fixed and tested, and low points fixed or accepted in writing. The eighteenth was a security read of 1.16.0: nothing of medium or higher severity; seven low points, six fixed and one accepted in writing. The seventeenth was a security read of 1.15.0: nothing of medium or higher severity; six low points, all fixed. The sixteenth was a security read of 1.14.0: two reads; five medium findings, all fixed (joining a team by booking, or confirming a portal request, for oneself; the recall list; one stated reason handing out the team for good; the setting missing from the Docker file). The fifteenth read 1.13.1 and found nothing of medium or higher severity. The fourteenth was two reads of 1.13.0 (the whole change, then the fixes): three medium findings, all fixed (a cancelled portal request could be "booked again" with no clinician; a nurse could withdraw a stay a physician had discharged; a sample drawn before a death could no longer be reported). The thirteenth was five reads of the 1.12.0 death record (two of the whole change, three of the fixes in turn): one high finding (a death on the ward could be passed over and then undone) and several medium, all fixed; what is left is listed in [docs/SECURITY.md](docs/SECURITY.md). The twelfth was two reviewers on the 1.11.0 recall list: the first found eleven issues, one high (a patient who died in hospital could still be listed); the second, reading the fixes, nine more, one high (a home medicine charted on a ward dropped off the list) and one medium (the reply to the desk still carried the reason). All fixed, except limits around recording a death that are listed in the roadmap; a third reviewer read the last fixes and found nothing serious. The eleventh was two reviewers on the 1.10.0 reminders by message: the first found ten issues (three medium, none high) and the second, reading the fixes, six more (two medium); a third, on the rewritten phone-number reader, found it could still turn a mistyped number into a different one, and it was replaced by stricter rules. All fixed; nobody independent has read that last replacement (see docs/SECURITY.md). Neither found a way to see or change another patient's answer or to record a message without a current yes. The tenth was one reviewer on the 1.9.0 supplier invoices and credit notes (6 findings, all fixed) and a second on the fixes (4 more, all fixed), and a third on those fixes (no fault in the code; three missing tests, added). Codex was not asked before this table was written (it has been at its usage limit since 1.5). The ninth was one reviewer on the 1.8.0 reminder calls: 4 small findings, all fixed, then a second reviewer on the fixes: 1 finding (a preselected outcome), fixed; nobody independent has read that last one-line fix. The eighth was one reviewer on the whole 1.7.0 change (8 findings, 3 of them serious, all fixed) a second on the fixes (5 more, all fixed) and a third on those (3 more, 1 serious, all fixed; nobody independent has read those last three). The seventh was two reviewers on the 1.6.0 code, one for security (10 findings: 1 high, 4 medium, 5 low, all fixed) and one for correctness (its findings fixed except one documented limit); a third then read the fixes themselves and found 7 more, and a fourth read those and found 3, all fixed; see [docs/SECURITY.md](docs/SECURITY.md) |
| Dictation with a real model | one recording sent from Chrome through the app to a local Whisper server (large-v3-turbo q5_0): the right words in the note box in 11 seconds. English only; six sentences measured, see [docs/AI.md](docs/AI.md) |
| Real scans | 22 de-identified scans (X-ray, CT, MR) and 4 library test files read by `scripts/check-dicom-samples.ts`; 5 files in forms the viewer does not read were refused with the reason |

Not checked: any real clinical data; the imaging AI draft and the DICOM viewer on real studies (synthetic images only); dictation with clinical speech or a clinician's own voice (English on synthetic voices; Hindi and Telugu on 10 read-aloud public recordings each, where Hindi was readable and Telugu was not usable); the real scans by a radiologist; HL7 against a real laboratory system; the imaging interface against a real scanner, gateway or PACS; the analyser bridge against a real analyser; the dose-timing rules on a real ward's prescriptions; anything printed on paper; the Hindi and Telugu dosing phrases by a native-speaking clinician; culture reports from a real laboratory; the account-recovery process with real staff; the ABDM sandbox (practice mode only; no credentials); the medicine-list importer on the real files; the Ollama container and a TLS proxy in the Docker stack; load with many users; a screen reader used by a person; browsers other than Chrome. The full list is in [docs/STATUS.md](docs/STATUS.md).

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the code is organised
- [docs/SECURITY.md](docs/SECURITY.md): what protects patient data, and the known limits
- [docs/AI.md](docs/AI.md): models, the evidence check, measured results, upgrading the model, fine-tuning
- [docs/RADIOLOGY.md](docs/RADIOLOGY.md): imaging, the DICOM viewer, what the AI draft is and is not
- [docs/INTEROPERABILITY.md](docs/INTEROPERABILITY.md): FHIR, HL7 v2, DICOM, ABDM
- [docs/TESTING.md](docs/TESTING.md): the five test layers and how to run them
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): Docker, settings, first administrator, backups, upgrading
- [docs/STATUS.md](docs/STATUS.md): what is finished, what was tested and how, what is still open
- [docs/OWNER-DECISIONS.md](docs/OWNER-DECISIONS.md): the four things only the owner can decide, with exact steps and costs
- [docs/BENCHMARK.md](docs/BENCHMARK.md): comparison with other record systems and the open models considered
- [docs/ROADMAP.md](docs/ROADMAP.md): what is deliberately not built yet
- [CHANGELOG.md](CHANGELOG.md): what changed from the original project and why

## Stack

Next.js 16 (App Router), React 19, TypeScript, PostgreSQL with Prisma 5, next-auth 4, zod 4, Tailwind CSS, Vitest, Playwright, dicom-parser. AI through any OpenAI-compatible endpoint; default Ollama with `qwen3:8b`.
