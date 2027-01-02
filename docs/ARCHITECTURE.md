# Architecture

```
Browser
  │  pages (server components)            src/app/(app)/**   staff
  │                                       src/app/portal/**  patients
  │  server actions                       src/app/actions.ts
  │  route handlers                       src/app/api/**, src/app/portal/export
  ▼
Request gate                              src/proxy.ts
  sign-in required, role routing, sign-in rate limit, per-request CSP nonce
  ▼
Service layer                             src/server/*.ts
  authorize(actor, permission) → validate (zod) → database → audit()
  ▼                         ▼
PostgreSQL (Prisma)       Clinical logic           AI
prisma/schema.prisma      src/lib/clinical/*       src/lib/ai/*
                          pure, tested functions   gateway → de-identify → model → evidence check
```

## Layers

**Pages** render on the server and call service functions. Client components exist only where interaction needs them (forms, the scribe panel, charts).

**Server actions** in `src/app/actions.ts` are thin: read the form, call one service function inside `attempt()` (`src/lib/action.ts`), which turns permission, validation and not-found errors into a message for the form and logs anything unexpected without its content.

**Route handlers** exist only where a URL is the point: a stored study picture (`/api/imaging/:id`), the upload of scan files (`/api/imaging/upload`, since 1.44: a server action is held to 16 MB for every form; it and the imaging interface are left out of the request gate and check for themselves who is asking; since 1.45 it takes 8 MB of files, or the request to join a larger file's pieces), the pieces of a larger file (`/api/imaging/upload/piece`, 4 MB each, inside the request gate, and checking again for itself), sign-in (`/api/auth`), health (`/api/health`), FHIR (`/api/fhir/metadata`, `/api/fhir/Patient/:id/$everything`), the patient's own download (`/portal/export`), and the terminology proxies (`/api/terminology/icd10`, `/api/terminology/drugs`). They share `api()` in `src/lib/api.ts`.

**Service layer.** One file per area:

| File | Covers |
| --- | --- |
| `patients.ts` | registration, search, update, archive |
| `chart.ts` | loading a chart, derived scores, the numbered fact list given to the AI |
| `clinical.ts` | vitals, problems, allergies, prescribing with safety checks, lab results, immunizations |
| `notes.ts` | AI draft, pre-visit brief, save, sign, discard |
| `appointments.ts` | schedule, booking, portal requests, reminders (a call, or a message only with a current yes) |
| `consent.ts` | a patient's answers about reminders by SMS and WhatsApp, at the desk and in the portal |
| `recall.ts` | the recall list (who is due a visit with none booked) and the calls and messages recorded against it |
| `deaths.ts` | a death on the record: recorded by one person, confirmed by a different one (which closes the portal and cancels visits), and corrected the same way |
| `messages.ts` | patient threads, triage, replies |
| `portal.ts` | access log, result explanation |
| `dashboard.ts` | the Today worklists |
| `admin.ts` | accounts, passwords, audit log, system status |
| `fhir.ts` | FHIR R4 bundle and capability statement |
| `lab.ts` | test orders, the bench queue, sample collection, result entry, HL7 v2 import |
| `pharmacy.ts` | prescriptions waiting at the counter, the repeat safety check, hand-over, stock batches |
| `imaging.ts` | filing pictures and DICOM studies, serving them, reports, the optional AI draft |
| `knowledge.ts` | the clinic's reference documents, search, cited answers |
| `access.ts` | restricted records: the check every clinical read passes through, and the timed "break the glass" grant |
| `inpatient.ts` | wards, beds, the bed board, admission, transfer, discharge, HL7 ADT messages |
| `referrals.ts` | referral letters and the specialist's answer |
| `billing.ts` | price list, invoices, lines taken from care already given, payments, the patient's own bills |
| `ai.ts` | the clinician's verdict on a draft and the AI quality figures |

Every exported function takes an `Actor` first and begins with `authorize()` (or `ownPatientId()` for the portal). That is the security boundary; the request gate and the page-level checks are convenience on top of it.

**Clinical logic** (`src/lib/clinical/`) is pure functions with no database access: `scores.ts` (NEWS2, qSOFA, CHA₂DS₂-VASc, eGFR CKD-EPI 2021, Cockcroft-Gault, BMI), `medSafety.ts` (interactions, duplicate therapy, allergy and cross-reactivity, pregnancy, renal, age), `careGaps.ts`, `catalog.ts` (LOINC-coded vitals and 15 lab tests with reference ranges). Each rule carries its source. `src/lib/clinicalEngine.ts` with `prisma/data.ts` is the older rule-based diagnosis aid (21 conditions) kept from the original project.

**AI** (`src/lib/ai/`): `retrieval.ts` splits documents into passages and ranks them (BM25 plus embeddings); `gateway.ts` talks to any OpenAI-compatible endpoint; `deidentify.ts` masks identifiers; `grounding.ts` is the evidence check; `triage.ts` is the rule-based message triage; `tasks.ts` holds the five tasks and the single `run()` path they all use. See [AI.md](AI.md).

## Data model

74 Prisma models (1.22 adds `OperationCount` and `OperationImplant`; 1.45 adds `ScanUploadPiece`, which holds the pieces of a scan file on its way and is emptied as files are filed), the clinical ones following FHIR resource shapes: `Patient` (+ telecoms, addresses), `Practitioner`, `Encounter`, `Observation`, `Condition`, `AllergyIntolerance`, `MedicationRequest`, `LabResult`, `Immunization`, `ClinicalNote`, `Appointment`, `MessageThread`/`Message`, `User`, `AuditEvent`, `AiInteraction`, and supporting tables. Patients are soft-deleted (`deletedAt`); clinical records are never hard-deleted through the application.

## Decisions worth knowing

- **The laboratory and the pharmacy never open a chart.** Their queues carry only what the task needs: name, record number, date of birth and sex at the bench; the medicine, allergies and current medicines at the counter.
- **One writer for results.** A result typed on the chart, entered at the bench or imported from HL7 goes through the same function, so reference ranges, abnormal and critical flags and the review list behave identically.
- **An outside result needs two matching identifiers** (record number and date of birth), and a message is accepted once. A result in the catalogue's unit, or one that is only another name for it, is filed. A unit on the published list that needs arithmetic is converted only when the message's LOINC code confirms the test; any other unit is refused.
- **Large scan files are handled one at a time.** Filing or reading a file costs about four times its size in memory, so files of 16 MB or more wait their turn (`inTurn` in `src/lib/limit.ts`) and only four may be arriving, and four leaving, at once (`place`). The limits and the rule for sending a selection in parts are in `src/lib/scan-limits.ts`, shared by the server and the upload form. See [RADIOLOGY.md](RADIOLOGY.md).
- **Imaging reads DICOM files but is not a PACS.** Uploaded files are parsed on the server (`src/lib/dicom.ts`), checked against the patient, stored in the database and drawn in the browser from the original values. Single pictures and clips of several frames are read, greyscale or colour: uncompressed, RLE, JPEG Lossless (decoded by code in that file) and 8-bit lossy JPEG (decoded by jpeg-js, the one outside decoder, which also runs in the browser). A file is opened once (`openDicom`) and hands out one frame at a time, so a clip is never unpacked whole, on the server or in the browser. The same file is the reader on the server and in the viewer, so what the upload check accepts is what the screen draws. Each stored file carries a keyed fingerprint (`sealOf` in `src/server/imaging.ts`), taken when it is filed and checked each time it is read. Details in [RADIOLOGY.md](RADIOLOGY.md).
- **Money is whole paise.** Every amount is an integer (`src/lib/money.ts`); a payment locks its invoice row, so two payments at once cannot exceed what is owed.
- **"Only once" rules live in the database.** One open stay per patient, one patient per bed, one bill line per visit, test, study, bed stay or hand-over, one import per HL7 message: each is a unique constraint, so a double click or two servers cannot break it.
- **A restricted record is closed everywhere.** `assertChartAccess` sits in the functions that load clinical data, so the chart, exports, drafts and downloads all answer the same way.
- **Machine interfaces are separate from people.** `/api/hl7` accepts a bearer key, not a session, writes as a named interface actor, and exists only when the key is configured.
- **The audit log is a chain.** Each entry stores a keyed fingerprint of itself and the previous entry, written under a database lock so the order is unambiguous.

- **One clinic per installation.** No tenant column; run one database per organisation.
- **Time zone** is the server's `TZ`. Set it to the clinic's zone.
- **Sessions** are signed cookies (JWT), re-checked against the database on every request, so deactivation and password changes take effect at once.
- **The browser never talks to an AI provider or to the terminology service.** `connect-src 'self'`; both are proxied server-side, and only the text the clinician typed in a search box is sent to the terminology service.
- **AI is optional.** Every feature has a non-AI path or a clear "unavailable" state.

**Other shared code**: `src/lib/crypto.ts` (sealing secrets, keyed fingerprints), `src/lib/auth/totp.ts` (two-step codes, RFC 6238), `src/lib/audit.ts` (the audit chain), `src/lib/hl7.ts` (HL7 v2 result messages), `src/lib/image.ts` (upload type check).
