# Roadmap

Things deliberately **not** built yet. Nothing here is half-present in the product.

## Needed before real patients

- **Clinical review** of every rule in `src/lib/clinical/` and the triage rules by a practising clinician, and a local decision on the drug list, the test catalogue and the price list.
- **Make two-step sign-in mandatory** (`REQUIRE_STAFF_2FA=true`). Recovery codes exist since 1.2.
- **A radiologist's assessment of the DICOM viewer and of any image model** on the clinic's own studies. The viewer is not a certified diagnostic display; `AI_VISION_MODEL` should stay off until a model has been assessed.
- **A speech model measured on the clinic's own recordings and languages** before dictation is relied on.
- **Password reset by email or SMS** to the account owner. Today an administrator sees the one-time password (see SECURITY.md, "Administrator trust").
- **Encryption at rest, and scheduled, encrypted, off-site backups.** `scripts/backup.sh` makes a backup and proves it restores, but it is run by hand and the file is not encrypted.
- **Monitoring and alerting**: uptime, errors, disk space, failed backups. Only a health address exists.
- **Shared rate-limit store (Redis)** if more than one app server runs. The limit is per process today.
- **TLS and a reverse proxy** in front of the app; the Docker stack was run without one.
- **A screen-reader test by a person and a usability test with real staff** on a phone and a low-end PC. Automated accessibility checks pass; that is not the same thing.
- **Legal**: DPDP Act (India) / HIPAA obligations, consent wording, retention policy, breach process. No compliance is claimed.

## Next features, most useful first

1. **Printable prescription, visit summary, discharge summary and bill**, including Hindi and Telugu. Invoices and referral letters have a print button that uses the browser; nothing has a designed print layout yet.
2. **Reminders** by SMS or WhatsApp for appointments, refills and overdue care. Needs a messaging provider and consent.
3. **ABDM / ABHA integration** (India's health-data exchange): verify ABHA numbers, share records with consent. Blocked on the clinic registering in the ABDM sandbox for a client id and secret; then the M1 (ABHA), M2 (provider) and M3 (user) milestones and certification.
4. **Compressed, colour and multi-frame DICOM**, then DICOMweb or a link to a PACS so studies arrive from the scanner. Uncompressed greyscale files are read today.
5. **A bundled local speech model** once one is chosen and measured; dictation works today with any speech service the clinic runs.
6. **Unit conversion for outside results** (for example creatinine µmol/L to mg/dL) with the factor shown, instead of refusing them.
7. **MLLP listener** for analysers that cannot post over HTTPS, and sending orders and ADT messages automatically instead of as downloads.
8. **Insurance claims and tax invoices** (GST), refunds and credit notes. Billing covers price list, invoices and payments.
9. **Purchase orders and supplier returns** for the pharmacy; stock covers batches, expiry and reorder levels.
10. **Operating theatre lists, nursing care plans, medication administration record** for in-patients.
11. **Care-team access** (only the treating team opens a chart) beyond role-wide access plus restricted records.
12. **Multi-clinic** (tenant) support. One clinic per installation today.
13. **A larger reference library**: loading PDF guidelines directly, and multilingual search.
14. **Evaluation sets for letters and dictation**, and fine-tuning once consented data exists (see AI.md).

## Removed from the original project and not coming back without real data

Digital twin, genomics, "agent swarm", predictive timeline, WhatsApp sync. They were screens showing hard-coded numbers. They can return when there is a real data source and a way to verify the output.

## Known shortcuts in the code

Search for `// shortcut:`.

- Appointment times use the server time zone (`TZ`).
- Sign-in rate limit lives in process memory.
- Audit writes take one database-wide lock so the chain has a single order; fine for one clinic.
- The reference library scores every passage in memory, limited to 2,000 passages; move to pgvector beyond that.
- Study images are stored in the database: 3 pictures of 5 MB, or 200 DICOM images of 8 MB, per study.
- The Today worklist builds one query clause per patient with vitals that day.
- A name part shorter than three letters is masked only as part of the full name when text is sent to a non-local model.
- The backup file is not encrypted.

Limits that are not marked in code:

- The laboratory, pharmacy and ward lists are audited as one list view, not one entry per patient shown, so appearing on a list is not in a patient's "who has seen my record".
- Looking through a DICOM study is audited once per person per study per 10 minutes, not per image.
- A stock batch is offered only when the drug words and strength match the prescription text exactly; a prescription typed without a strength is offered no batch and the pharmacist records it by hand.
- A restricted patient still appears by name on the ward board, the deteriorating-patient list and the results list (see SECURITY.md).
- The kidney failure risk equation was checked against two independent open-source implementations and hand-calculated cases, not against the original paper's tables.
- The "AI-drafted" mark on a note is set when the author ran the scribe for that patient in the previous 12 hours, even if they then typed the note by hand.
- Demo vitals are seeded relative to "now"; the deteriorating-patient list shows the last 24 hours, so re-seed to see it again later.
- The older diagnosis aid (`src/lib/clinicalEngine.ts`) covers 21 conditions and is loosely typed.
