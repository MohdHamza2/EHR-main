# Roadmap

Things deliberately **not** built yet. Nothing here is half-present in the product.

## Needed before real patients

- **Clinical review** of every rule in `src/lib/clinical/` and the triage rules by a practising clinician, and a local decision on the drug list.
- **Make two-step sign-in mandatory** (`REQUIRE_STAFF_2FA=true`) and add printed recovery codes; today a lost phone needs an administrator reset.
- **A radiologist's assessment of any image model** on the clinic's own studies before `AI_VISION_MODEL` is switched on.
- **Password reset by email or SMS** to the account owner. Today an administrator sees the one-time password (see SECURITY.md, "Administrator trust").
- **Encryption at rest and backups**: configure at the database and disk level, with a tested restore.
- **Shared rate-limit store (Redis)** if more than one app server runs. The limit is per process today.
- **Run and fix the Docker image**; it is written but has never been built.
- **Accessibility test** with a screen reader, and a usability test with real staff on a phone and a low-end PC.
- **Legal**: DPDP Act (India) / HIPAA obligations, consent wording, retention policy, breach process.

## Next features, most useful first

1. **Dictation.** Record the visit and transcribe locally. The scribe currently needs the conversation as text. Whisper is weak on Indian-language clinical speech (see BENCHMARK.md), so this needs a model chosen and measured for the clinic's languages, and the owner's approval to download it.
2. **Printable prescription and visit summary**, including Hindi and Telugu.
3. **Reminders** by SMS or WhatsApp for appointments, refills and overdue care. Needs a messaging provider and consent.
4. **ABDM / ABHA integration** (India's health-data exchange): verify ABHA numbers, share records with consent.
5. **Unit conversion for outside results** (for example creatinine µmol/L to mg/dL) with the factor shown, instead of refusing them.
5a. **Live laboratory feed.** Results can be pasted or uploaded as HL7 v2 messages today. A listening port (MLLP) or an authenticated API for analysers, and outgoing orders (ORM/OML), are not built.
6. **Referral and discharge letters** drafted with the same evidence check.
7. **Billing and insurance claims.**
8. **Per-patient access restrictions** ("break the glass") beyond role-wide access.
9. **Multi-clinic** (tenant) support.
10. **DICOM and PACS.** Imaging stores PNG or JPEG pictures; there is no DICOM viewer, windowing, measurement or link to a scanner.
11. **Pharmacy stock**: inventory, batches and expiry, purchase orders. The counter records what was handed over, not what is on the shelf.
12. **Beds, admissions and transfers**, operating theatre lists, and other in-patient hospital management.
13. **A larger reference library**: loading PDF guidelines directly, and multilingual search.

## Removed from the original project and not coming back without real data

Digital twin, genomics, "agent swarm", predictive timeline, WhatsApp sync. They were screens showing hard-coded numbers. They can return when there is a real data source and a way to verify the output.

## Known shortcuts in the code

Search for `// shortcut:`.

- Appointment times use the server time zone (`TZ`).
- Sign-in rate limit lives in process memory.
- The laboratory and pharmacy queues are audited as one list view, like the other worklists, not per patient shown.
- Audit writes take one database-wide lock so the chain has a single order; fine for one clinic.
- The reference library scores every passage in memory, limited to 2,000 passages; move to pgvector beyond that.
- Study pictures are stored in the database, at most 3 per study and 5 MB each.
- The kidney failure risk equation was checked against two independent open-source implementations and hand-calculated cases, not against the original paper's tables.
- The Today worklist builds one query clause per patient with vitals that day.
- The access log shown to patients covers chart opens and actions on their record, not their appearance in a staff worklist (those are audited without a patient id).
- A name part shorter than three letters is masked only as part of the full name when text is sent to a non-local model.
- The "AI-drafted" mark on a note is set when the author ran the scribe for that patient in the previous 12 hours, even if they then typed the note by hand.
- Demo vitals are seeded relative to "now"; the deteriorating-patient list shows the last 24 hours, so re-seed to see it again later.
- The older diagnosis aid (`src/lib/clinicalEngine.ts`) covers 21 conditions and is loosely typed.
