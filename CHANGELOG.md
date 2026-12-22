# Changelog

## 1.0.0 (22 December 2026): rebuilt as Sanativa Health

The original project ("Metapharsic Life Sciences EHR") looked complete but almost nothing behind the screens was real. An audit found hard-coded patient lists, timers standing in for processing, no real AI calls, plaintext built-in accounts including an administrator, 17 API handlers with no permission check, and Next.js 14.0.0 with a known authentication-bypass vulnerability. The original is preserved at git tag `legacy-mock-ui`.

This release replaces it with a smaller product in which every screen works on the database and every claim was run.

### Renamed

- Metapharsic Life Sciences → **Sanativa Health**; assistant → **Sana**. New database name `sanativa_ehr`.

### Removed (mock, and what replaced it)

| Removed | Why | Replacement |
| --- | --- | --- |
| Dashboard with fixed numbers | hard-coded | **Today** worklist from live data |
| Patient list and chart backed by an in-code array | fake fallback data | real registration, search and chart |
| "Med-Gemini" prescribing, `/api/prescriptions`, `/api/medications` | canned responses | prescribing with a tested safety engine and audited overrides |
| Voice, transcript and "auto-document" pages; `/api/scribe` | timers and fixed text | AI scribe with evidence check (text input; dictation is on the roadmap) |
| Symptom mapper, alerts page | fixed content | rule-based message triage, deterioration and unacknowledged-result worklists |
| Digital twin, genomics, predictive timeline, agent "swarm", WhatsApp sync | invented numbers, no data source | none; listed in the roadmap |
| Admin pages and `/api/admin/*` without permission checks | anyone signed in could call them | administration with least-privilege roles and audit log |
| Hard-coded demo accounts and passwords shown on the login page | anyone could sign in as admin | database-only accounts, one-time temporary passwords |
| SSN and Aadhaar fields | unnecessary identity data | ABHA number only |
| 16 one-off repair scripts in the repository root | leftovers | deleted |

### Added

- Service layer with permission check, validation and audit on every operation (`src/server/`).
- Clinical logic with sources and tests: NEWS2, qSOFA, CHA₂DS₂-VASc, eGFR (CKD-EPI 2021), Cockcroft-Gault, BMI (Asia-Pacific); drug interaction, allergy, pregnancy, renal and age checks; 12 care-gap rules; lab reference ranges.
- Free local AI through Ollama with an evidence check, de-identification for non-local endpoints, and a measurement script.
- Patient portal: record in plain words, result explanations in seven languages, messages with emergency detection, appointment requests, access log, FHIR download.
- FHIR R4 `$everything` export and capability statement; ICD-10 and medicine search through the NLM Clinical Tables service.
- Security: lockout, rate limit, nonce CSP and security headers, idle sign-out, immediate session revocation, forced password change.
- Demo data: six fictional patients and six accounts (`npm run db:seed`).
- Tests (91), all-roles access check (`scripts/smoke.mjs`), AI evaluation (`scripts/eval-ai.ts`), CI workflow, Dockerfile and compose file, documentation.

### Changed

- Next.js 14.0.0 → 16.5, React 18 → 19, zod 3 → 4; `npm audit` reports 0 vulnerabilities.
- Symptom parsing in the diagnosis aid no longer counts a denied symptom ("no fever").
- Default country for addresses is India.

### Fixed after review on the pull request

- The deteriorating-patient list read at most 3,000 recent vital signs, so on a very busy day a patient could be missing or scored from a partial set. It now finds each patient's latest set first.
- A slower AI second opinion, or two patient messages arriving together, could overwrite a newer and higher triage priority. Raising a thread is now a conditional write that can never lower it.
- The FHIR capability statement advertised read and search interactions that do not exist. It now lists only the patient `$everything` operation and the per-type patient routes.
- The access smoke test passed locally only because of leftover data; it now creates the access-log entry it checks, and also checks the Today list.

### Upgrade notes

This is a new database. Nothing is migrated from `metapharsic_ehr`, which is left untouched.
