# Status

What is finished, how it was checked, and what is still open. Updated 22 December 2026 for version 1.1.0 (branch `feat/clinical-ai-expansion`).

"Checked" below always means it was actually run, on the development machine, against fictional data. Nothing here has been used with real patients.

## Finished and checked

| Area | What works | How it was checked |
| --- | --- | --- |
| Sign-in and sessions | password, lockout, rate limit, idle sign-out, immediate revocation, forced password change | unit tests, access script, browser |
| Two-step sign-in | set-up with QR code and password, sign-in with a code, reuse and wrong codes refused, administrator reset, command-line reset, optional enforcement for staff | RFC 6238 test vectors, a script against the running server, browser |
| Audit | every access to patient data recorded; chained fingerprints; verification from the audit tab | unit tests (edit, removal, insertion); an edited row was detected at its exact position on the real database |
| Roles | eight roles; administrators, laboratory and pharmacy have no chart access | 58 access checks over HTTP for every role |
| Chart and scores | NEWS2 and its direction, qSOFA, BMI, eGFR and stage, eGFR slope, kidney failure risk, FIB-4, CHA₂DS₂-VASc, care gaps | unit tests with hand-calculated cases; seen in the browser on a demo patient |
| Prescribing safety | interactions, allergies, pregnancy, kidney, age; override with a recorded reason | unit tests, browser |
| Laboratory | orders, bench queue, collection, entry, critical flags, HL7 v2 import with identity, unit and duplicate checks | 9 parser and unit tests, workflow scripts (wrong unit refused, missing date of birth refused, partial message keeps the order open, simultaneous saves filed once), browser (order, collect, enter a critical value) |
| Pharmacy | hand-over list, repeat safety check, confirmation for serious alerts, one hand-over per prescription enforced by the database | workflow scripts (double click records one), browser |
| Imaging | filing, viewing, reporting, signing; type and size limits; AI draft switch | 12-check workflow script, browser (pictures load, signed report shown) |
| Reference library | documents, search, cited answers, "no answer" when nothing matches | ranking tests, 12-question evaluation, browser |
| AI scribe, brief, triage, result explanations, reply drafts | as in 1.0.0 | evaluation script in 1.0.0; not re-measured for 1.1.0 |
| Patient portal | record, results explained, messages, appointments, access log, download | access script, browser (1.0.0) |
| Interoperability | FHIR R4 patient export and capability statement; HL7 v2 result import | access script; parser tests |
| Build | lint, types, 126 unit tests, production build | run before every commit on this branch |

## Test results on 22 December 2026

| Check | Result |
| --- | --- |
| `npm run check` (lint, types, unit tests) | clean, 126 tests passing |
| `npm run build` | succeeds |
| `scripts/smoke.mjs` against the production build | 58 of 58 pass |
| `npm audit` | 0 known vulnerabilities |
| Reference library evaluation | see [AI.md](AI.md) |
| Security review of the 1.1.0 changes | see [SECURITY.md](SECURITY.md), "How it was tested" |

## Not checked

- **Docker image and compose file**: never built or run. Docker is installed on the development machine but was not running.
- **GitHub checks on this branch**: they run when the branch is pushed; read the result on GitHub.
- **Imaging AI on real studies**: one run on a synthetic picture only.
- **HL7 import from a real analyser or laboratory system**: tested with hand-written messages.
- **Load**: no test with many users or a large database.
- **Screen reader and phone usability**: not tested.
- **Languages**: Hindi output was read by the developer, not by a fluent clinician; the other five languages were not reviewed.
- **Clinical review**: no practising clinician has reviewed the rules, scores or wording.

## Known limitations

- Any clinician can open any patient's chart; access is by role, audited and shown to the patient, not restricted per patient.
- Two-step sign-in has no recovery codes; a lost phone needs an administrator reset. After turning it on the person is returned to the sign-in page without a message saying why.
- Outside laboratory results in a different unit are refused, not converted; someone converts and types them.
- The laboratory and pharmacy queues are audited as one list view, not one entry per patient shown, so they do not appear in a patient's "who has seen my record".
- Wrong passwords typed inside the account page (changing a password, turning two-step on or off) are not counted toward lockout.
- An administrator can still create or reset an account. With two-step sign-in on, a password reset alone no longer lets them sign in as that person, but resetting two-step as well would; both actions are audited.
- The audit chain proves the log was not altered by someone without the server's key. Someone with both database access and the key could rebuild it. Copy the log to separate storage for stronger proof.
- The reference library's quote check proves a quote is in the cited passage, not that the passage answers the question (1 of 10 sentences in the evaluation cited a neighbouring rule).
- The kidney failure risk equation was verified against two independent implementations, not the original paper.
- Imaging handles pictures, not DICOM; there is no windowing or measurement.
- The pharmacy module records hand-overs; it does not manage stock.
- Appointment times use the server's time zone; one clinic per installation.

## Not built

In order of likely value; details in [ROADMAP.md](ROADMAP.md).

- Speech-to-text dictation (needs a model download the owner approves, and one measured on the clinic's languages)
- ABDM / ABHA integration (needs the owner's sandbox registration)
- Live laboratory feed (MLLP or API), outgoing orders
- DICOM and PACS
- Printable prescriptions, reminders by SMS or WhatsApp
- Pharmacy stock, beds and admissions, billing and claims
- Per-patient access restrictions, multi-clinic support
- Fine-tuned models (no consented data exists to train on)

## Needs the owner

- Accept the licence terms of any medical model before it is downloaded (for example MedGemma).
- Approve any model download (speech, multilingual embeddings, a smaller image model).
- Register for the ABDM sandbox.
- Start Docker Desktop so the image can be built and tested.
- Arrange clinical review and a legal review (DPDP Act, consent, retention) before real patients.
