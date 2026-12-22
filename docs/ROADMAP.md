# Roadmap

Things deliberately **not** built yet. Nothing here is half-present in the product.

## Needed before real patients

- **Clinical review** of every rule in `src/lib/clinical/` and the triage rules by a practising clinician, and a local decision on the drug list.
- **Two-factor sign-in (TOTP)** for staff.
- **Password reset by email or SMS** to the account owner. Today an administrator sees the one-time password (see SECURITY.md, "Administrator trust").
- **Encryption at rest and backups**: configure at the database and disk level, with a tested restore.
- **Shared rate-limit store (Redis)** if more than one app server runs. The limit is per process today.
- **Run and fix the Docker image and CI workflow**; they are written but have never been executed.
- **Accessibility test** with a screen reader, and a usability test with real staff on a phone and a low-end PC.
- **Legal**: DPDP Act (India) / HIPAA obligations, consent wording, retention policy, breach process.

## Next features, most useful first

1. **Dictation.** Record the visit and transcribe locally (Whisper running on the clinic machine). The scribe currently needs the conversation as text.
2. **Printable prescription and visit summary**, including Hindi and Telugu.
3. **Reminders** by SMS or WhatsApp for appointments, refills and overdue care. Needs a messaging provider and consent.
4. **ABDM / ABHA integration** (India's health-data exchange): verify ABHA numbers, share records with consent.
5. **Lab and device import** (HL7 v2 / FHIR) so results arrive without typing.
6. **Referral and discharge letters** drafted with the same evidence check.
7. **Billing and insurance claims.**
8. **Per-patient access restrictions** ("break the glass") beyond role-wide access.
9. **Multi-clinic** (tenant) support.

## Removed from the original project and not coming back without real data

Digital twin, genomics, "agent swarm", predictive timeline, WhatsApp sync. They were screens showing hard-coded numbers. They can return when there is a real data source and a way to verify the output.

## Known shortcuts in the code

Search for `// shortcut:`.

- Appointment times use the server time zone (`TZ`).
- Sign-in rate limit lives in process memory.
- The access log shown to patients covers chart opens and actions on their record, not their appearance in a staff worklist (those are audited without a patient id).
- A name part shorter than three letters is masked only as part of the full name when text is sent to a non-local model.
- The "AI-drafted" mark on a note is set when the author ran the scribe for that patient in the previous 12 hours, even if they then typed the note by hand.
- Demo vitals are seeded relative to "now"; the deteriorating-patient list shows the last 24 hours, so re-seed to see it again later.
- The older diagnosis aid (`src/lib/clinicalEngine.ts`) covers 21 conditions and is loosely typed.
