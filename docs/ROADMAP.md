# Roadmap

Things deliberately **not** built yet. Nothing here is half-present in the product.

## Needed before real patients

- **Clinical review** of every rule in `src/lib/clinical/` and the triage rules by a practising clinician, and a local decision on the drug list, the test catalogue and the price list.
- **Every staff member sets up two-step sign-in and keeps their recovery codes.** It is required by default since 1.5 (`REQUIRE_STAFF_2FA=false` turns it off and the System tab warns).
- **A radiologist's assessment of the DICOM viewer and of any image model** on the clinic's own studies. The viewer is not a certified diagnostic display; `AI_VISION_MODEL` should stay off until a model has been assessed.
- **A speech model measured on the clinic's own recordings and languages** before dictation is relied on.
- **A second administrator or a physician on every shift who can confirm account requests.** Since 1.5 a new account, a password reset and removing two-step sign-in each need a second person, and the one-time password is split between the two. There is still no reset by email or SMS to the account owner; the system sends no messages.
- **A ward's and a pharmacist's review of the high-alert classes, the list of everyday generic names the system treats as ordinary (`COMMON_GENERICS`), and the clinic's own medicine list**, and of who may give a dose with no second check. The classes are a starting set from the ISMP and WHO lists, matched by name; since 1.5 an unknown name is handled as high-alert until someone classifies it.
- **A clinician who is a native speaker checks the Hindi and Telugu dosing phrases** in `src/lib/clinical/sig.ts` before a printed sheet in those languages is given to a patient. They were written for this project and are printed beside the English line.
- **Encryption at rest, and scheduled, off-site backups.** `scripts/backup.sh` makes an encrypted backup (when `BACKUP_PASSPHRASE` is set) and proves it restores; scheduling it and copying it off the machine are described in DEPLOYMENT.md and are the operator's job. The database files themselves are not encrypted.
- **Monitoring and alerting**: uptime, errors, disk space, failed backups. Only a health address exists.
- **Shared rate-limit store (Redis)** if more than one app server runs. The limit is per process today.
- **TLS and a reverse proxy** in front of the app; the Docker stack was run without one.
- **A screen-reader test by a person and a usability test with real staff** on a phone and a low-end PC. Automated accessibility checks pass; that is not the same thing.
- **Legal**: DPDP Act (India) / HIPAA obligations, consent wording, retention policy, breach process. No compliance is claimed.

## Next features, most useful first

1. **Whole printed sheets in Hindi and Telugu, and a licensed list of Indian brand names.** Since 1.5 the visit summary, discharge summary and bill print on one layout, and a prescription written as fields carries a Hindi or Telugu dosing line from fixed phrases. Headings and free text are still English: free text is never machine-translated, because no measured translation model for clinical text was found. The brand list needs the owner (see OWNER-DECISIONS.md, item 5).
2. **Reminders** by SMS or WhatsApp for appointments, refills and overdue care. Needs a messaging provider and consent.
3. **ABDM / ABHA integration** (India's health-data exchange): verify ABHA numbers, share records with consent. Blocked on the clinic registering in the ABDM sandbox for a client id and secret; then the M1 (ABHA), M2 (provider) and M3 (user) milestones and certification.
4. **Compressed, colour and multi-frame DICOM.** Uncompressed greyscale files are read today. Studies can arrive from a scanner gateway over DICOMweb since 1.3, but the gateway must send them uncompressed (Orthanc can be set to do this); query and retrieve (QIDO-RS, WADO-RS) are not built.
5. **A bundled local speech model** once one is chosen and measured; dictation works today with any speech service the clinic runs.
6. **More unit conversions for outside results.** A published list of pairs is converted since 1.3; units outside it are still refused.
7. **Sending orders and ADT messages automatically** instead of as downloads. A bridge for analysers that speak MLLP exists since 1.3; it has not been tried with a real analyser.
8. **Insurance claims and tax invoices** (GST), refunds and credit notes. Billing covers price list, invoices and payments.
9. **Purchase orders and supplier returns** for the pharmacy; stock covers batches, expiry and reorder levels.
10. **Operating theatre lists and nursing care plans.** Since 1.5 the medicines round follows the times of day of a prescription written as fields; one written in words is still read from its words. Converting old free-text prescriptions to fields is a prescriber's job, one at a time.
11. **Care-team access** (only the treating team opens a chart) beyond role-wide access plus restricted records.
12. **Multi-clinic** (tenant) support. One clinic per installation today.
13. **A larger reference library**: loading PDF guidelines directly, and multilingual search.
14. **Evaluation sets for letters and dictation**, and fine-tuning once consented data exists (see AI.md).

## Removed from the original project and not coming back without real data

Digital twin, genomics, "agent swarm", predictive timeline, WhatsApp sync. They were screens showing hard-coded numbers. They can return when there is a real data source and a way to verify the output.

## Known shortcuts in the code

Search for `// shortcut:`.

- Appointment times use the server time zone (`TZ`).
- The results lists page by position, not by a fixed marker: when someone else deals with an item while you are paging, the rest move up one. Reload before treating a page as complete; change to keyset paging if a list reaches thousands.
- Sign-in rate limit lives in process memory.
- Audit writes take one database-wide lock so the chain has a single order; fine for one clinic.
- The reference library scores every passage in memory, limited to 2,000 passages; move to pgvector beyond that.
- Study images are stored in the database: 3 pictures of 5 MB, or 200 DICOM images of 8 MB, per study.
- The Today worklist builds one query clause per patient with vitals that day.
- A name part shorter than three letters is masked only as part of the full name when text is sent to a non-local model.
- The backup file is encrypted only when `BACKUP_PASSPHRASE` is set.
- The imaging interface runs under the smallest staff role that may file images, because roles belong to people; a dedicated interface role would be cleaner.

Limits that are not marked in code:

- The laboratory, pharmacy and ward lists are audited as one list view, not one entry per patient shown, so appearing on a list is not in a patient's "who has seen my record".
- Looking through a DICOM study is audited once per person per study per 10 minutes, not per image.
- A stock batch is offered only when the drug words and strength match the prescription text exactly; a prescription typed without a strength is offered no batch and the pharmacist records it by hand.
- A laboratory result that could not be filed is named in the acknowledgement to the laboratory, but nothing on the clinician's screen says a result is missing.
- A medicine with no interval on the prescription has only a fixed one-hour guard against charting the same dose twice; upgrade when prescriptions carry a structured interval.
- The medicines round reads timing from the prescription text; a prescription with no recognisable timing is shown as "no timing on the prescription" and never as due or overdue. The first dose of a stay is "due", never "overdue".
- A fluid entry can be removed by the person who charted it, with an audit entry; nothing else on the nursing chart can be changed.
- A restricted patient still appears by name on the ward board, the deteriorating-patient list and the results list (see SECURITY.md).
- The kidney failure risk equation was checked against two independent open-source implementations and hand-calculated cases, not against the original paper's tables.
- The "AI-drafted" mark on a note is set when the author ran the scribe for that patient in the previous 12 hours, even if they then typed the note by hand.
- Demo vitals are seeded relative to "now"; the deteriorating-patient list shows the last 24 hours, so re-seed to see it again later.
- The older diagnosis aid (`src/lib/clinicalEngine.ts`) covers 21 conditions and is loosely typed.
