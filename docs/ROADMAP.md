# Roadmap

Things deliberately **not** built yet. Nothing here is half-present in the product.

## Needed before real patients

- **Clinical review** of every rule in `src/lib/clinical/` and the triage rules by a practising clinician, and a local decision on the drug list, the test catalogue and the price list.
- **Every staff member sets up two-step sign-in and keeps their recovery codes.** It is required by default since 1.5 (`REQUIRE_STAFF_2FA=false` turns it off and the System tab warns).
- **A radiologist's assessment of the DICOM viewer and of any image model** on the clinic's own studies. The viewer is not a certified diagnostic display; `AI_VISION_MODEL` should stay off until a model has been assessed.
- **A speech model measured on the clinic's own recordings and languages** before dictation is relied on. Since 1.6 a local Whisper model is set up and `scripts/eval-speech.ts` measures it; only six synthetic English sentences have been measured, and Hindi and Telugu not at all.
- **A native speaker checks the Hindi and Telugu headings on printed sheets** (`src/lib/sheetWords.ts`), as for the dosing phrases below. The sheet says so on its face until then.
- **The first real run of the ABHA check against the ABDM sandbox**, with the clinic's own credentials. Until then only practice mode is known to work.
- **A second person vouches for any approver account that one administrator opened alone** (see DEPLOYMENT, "Accounts and recovery").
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

1. **Free text on printed sheets in the patient's language, and the licensed list of Indian brand names loaded.** Since 1.6 the fixed headings of every sheet print in Hindi or Telugu beside the English, and an importer for the Common Drug Codes for India files exists, tested on made-up files only. What a clinician typed is still printed as typed, and the real list waits for the owner to accept its licence (OWNER-DECISIONS, item 5).
2. **Reminders sent automatically** by SMS or WhatsApp for appointments, refills and overdue care. Needs a messaging provider registered in the clinic's name (OWNER-DECISIONS.md, item 7). Since 1.8 the front desk has a list of reminder calls to make for tomorrow's visits; since 1.10 each patient's agreement to SMS and to WhatsApp is recorded (at the desk or by the patient in the portal), and a person sends the reminder from the clinic's own phone through a link and records it. Still to do: sending without a person, delivery status, reminders in Hindi and Telugu once a native speaker has read them, and the answers in the FHIR export (a Consent resource). Since 1.11 a recall list shows who is due a visit for a medicine running out or an overdue diabetes or blood pressure check, with calls and agreed messages recorded.
3. **ABDM / ABHA beyond the number check.** Since 1.6 an ABHA number can be checked by a code (practice mode works; the sandbox client is unverified until the clinic has credentials). Next: creating an ABHA, linking care contexts and sharing records with consent (M2, M3), which need a public address ABDM can call back, and then certification.
4. **JPEG-family, colour and multi-frame DICOM.** Uncompressed and, since 1.6, RLE-packed greyscale files are read. JPEG, JPEG 2000 and JPEG-LS, colour and multi-frame files (cine loops, most ultrasound) are still refused; a gateway must send those uncompressed (Orthanc can).
5. **A speech model that understands Telugu, and speech on a graphics card.** The local Whisper model was measured on 25 Dec 2026 on 10 Hindi and 10 Telugu FLEURS recordings (a small, non-clinical sample: preliminary, not evidence of clinical performance): Hindi is readable when the language is chosen (30% of words wrong, 14% of characters) and must be read before saving; Telugu is not usable (90% of words wrong) and should be retyped. The candidate for Telugu is AI4Bharat IndicConformer: its licence tag is MIT, but the model is access-gated on Hugging Face, so the owner must accept its conditions and download it personally (OWNER-DECISIONS, item 6). It also needs a Python runtime and a small local server in front of it, which is not built. Then measure on clinical speech by real clinicians. Long recordings are slow without a graphics card.
6. **More unit conversions for outside results.** A published list of pairs is converted since 1.3; units outside it are still refused.
7. **Sending orders and ADT messages automatically** instead of as downloads. A bridge for analysers that speak MLLP exists since 1.3; it has not been tried with a real analyser.
8. **Insurance claims and tax invoices** (GST). Billing covers price list, invoices, payments and, since 1.7, credit notes and refunds. A refund is a record that the money went back; nothing is sent to a bank or payment provider.
9. **Paying suppliers, and returns that reduce what is owed.** Since 1.7 purchase orders are written, sent and received against. Since 1.9 a supplier's invoice is recorded against its order and compared with what arrived, a bill for more than arrived is paid only with a reason, a return names its supplier, and the supplier's credit note is recorded against the return. Not built: a second person to approve a payment, sending the payment to a bank, tax (GST) lines on a supplier's invoice, and a statement per supplier that nets invoices against credit notes. Units returned after receipt do not reduce what an invoice is checked against; the credit note is the record of that.
10. **Theatre lists and nursing care plans, further.** Since 1.18 there are operating theatre lists: theatres, operations booked from the chart, clashes refused, the three safety pauses recorded in order, moving and calling off. Since 1.19 the surgeon writes, signs and adds to an operation note, and an operation puts its surgeon and, on its day, the nurses on the care team. Still to do there: an anaesthetic record, an implant register and a printed operation note; a theatre roster, so that not every nurse is on the team on the day (a shortcut in `access.ts`); the note on a portal page; coded procedures; holding the surgeon across theatres (a shortcut in `theatre.ts`); putting back operations a wrongly recorded death called off; a bill line; the coming operation on the portal; overruns. Since 1.17 a hospital stay has a nursing care plan. Still to do there: editing or reopening a need; ready-made plans a ward can pick from (the coded nursing lists are licensed, so this would be the clinic's own); a message when a review is overdue; the plan on a portal page; reading more than the newest 50 reviews of one need (a shortcut in `nursing.ts`). Since 1.5 the medicines round follows the times of day of a prescription written as fields; one written in words is still read from its words. Converting old free-text prescriptions to fields is a prescriber's job, one at a time.
11. **Care-team access, further.** Since 1.14 a clinic can limit opening a chart to the patient's care team (`CARE_TEAM_ACCESS=true`); since 1.15 the inbox and the schedule's visit reasons follow the rule, the patient's own physician can be recorded and the attending physician is stored by account; since 1.16 a ward can have a roster of its nurses and the attending physician can be changed during a stay. Still to do: shifts (a roster says who works on a ward, not who is on duty); refusing a move between wards by a nurse who is outside the team (marked as a shortcut in `transfer`); the deteriorating-patients list shows every clinician a name and a score on purpose.
12. **Multi-clinic** (tenant) support. One clinic per installation today.
13. **A larger reference library**: loading PDF guidelines directly, and multilingual search.
14. **Evaluation sets for letters and dictation**, and fine-tuning once consented data exists (see AI.md).

## Removed from the original project and not coming back without real data

Digital twin, genomics, "agent swarm", predictive timeline, WhatsApp sync. They were screens showing hard-coded numbers. They can return when there is a real data source and a way to verify the output.

## Known shortcuts in the code

Search for `// shortcut:`.


- Appointment times use the server time zone (`TZ`).
- The check that a supplier's invoice is not entered twice reads every recorded invoice number; store a comparison key with an index when a clinic has tens of thousands (`src/server/purchasing.ts`).
- One person in the pharmacy records a supplier's invoice and marks it paid, and "paid" is a record: nothing is sent to a bank. Add a second approver and a payment file when the clinic pays suppliers from this screen (`src/server/purchasing.ts`).
- The recall list works out overdue checks on each view for at most 200 patients with a long-term condition and keeps each answer in memory for five minutes; store them nightly when a clinic has more (`src/server/recall.ts`).
- The recall list's day counts (a supply of 28 days or more is continuing; listed from 7 days before it ends to 90 days after; 14 days before a patient is contacted again) are the developers' choice, not a published standard; have the clinic's lead clinician set them (`src/lib/recall.ts`).
- A medicine whose name has a digit in it (Vitamin B12, B6) is cut at the digit by the shared ingredient reader, so two such medicines can be taken as one and a refill missed; fix the reader with its safety tests (`src/lib/clinical/medSafety.ts`).
- A death is recorded by one person and confirmed by a second (1.12.0), which a clinic with one clinician and no other staff cannot do: reminders stop but the portal stays open and visits stay booked until someone else confirms. Add a way for the server's owner to confirm from the console, as for account requests (`src/server/deaths.ts`).
- When a death is confirmed, a prescription or laboratory order is not stopped: it stays on the record as written, and it is the hand-over, the new sample and anything new (medicine, test, referral, admission) that are refused (1.13.0). Imaging, notes and vaccines can still be added, and unpaid bills are untouched. Mark the orders themselves as stopped, and give them back if the death is taken back (`src/server/access.ts`, `src/server/deaths.ts`).
- When a death is taken back, the visits it cancelled are not booked again and are listed for 30 days only; a patient's page loads the 50 newest steps of the death record (`src/server/deaths.ts`, `src/server/chart.ts`).
- A stay entered for the wrong patient can be withdrawn (1.13.0) only while nothing is charted in it and it is not on a bill. One with a dose, fluid or handover charted stays, still blocks an earlier date of death, and what was charted is not moved to the right patient. A dose, fluid or bill line added in the instant a stay is being withdrawn can land on it; lock the stay in the nursing and billing writes (`src/server/inpatient.ts`, `src/server/nursing.ts`).
- A result from an outside laboratory (HL7) is filed with the time that laboratory gives, even after a death on the record, because refusing it would lose a result. A "sample collected" tick already on an order is trusted even if made between a death and its confirmation, and changing a date of death does not recheck sample times already filed. A time typed at the bench is read in the server's time zone, as booking is. Show such results to a physician as "dated after the death" rather than filing them silently (`src/server/lab.ts`).
- The death record is the clinic's own note that a patient has died: there is no certificate, cause of death or notification to an authority, and a relative has no account of their own to read the record.
- A visit takes only the steps the schedule offers (1.13.0), and a visit marked done cannot be changed. "Arrived" can be undone, so the check that the patient attended a visit after a date of death rests on it only until someone undoes it; every step is in the audit trail. Staff cannot decline a portal request from the schedule (the patient cancels it) (`src/lib/visit-status.ts`).
- The recall list knows a patient was seen only from an appointment: a walk-in seen yesterday can be listed today. Count visits from the notes once walk-ins are common (`src/server/recall.ts`).
- On the recall list, a long-term medicine started on a ward and continued at home on the same order (bought outside) is not seen as running out, and an order written before the bed was assigned counts as a home supply; link a prescription to its stay and mark discharge medicines (`src/server/recall.ts`).
- Restricted records are left off the recall list rather than shown without detail (`src/server/recall.ts`).
- A reminder is a telephone call or a message a person sends from the clinic's own phone and then records; the system sends nothing and cannot know a message arrived. Connect a messaging provider when the clinic has an account (`src/lib/patient-messages.ts`, `src/server/appointments.ts`).
- The words a patient is told before agreeing to reminders were written by the developers and are in English only; have a lawyer read them, and change the version with the text (`src/lib/patient-messages.ts`).
- A ten-digit number starting 6 to 9 is taken as an Indian mobile, and a foreign mobile of ten digits or fewer (Singapore) is refused; use a full numbering library such as libphonenumber when a clinic has many patients with foreign numbers or is in another country (`src/lib/patient-messages.ts`).
- One person at the billing desk can write a credit note and record a refund alone; both are on the audit log. Add a second person's approval above an amount once a clinic has more than one clerk (`src/server/billing.ts`).
- The results lists page by position, not by a fixed marker: when someone else deals with an item while you are paging, the rest move up one. Reload before treating a page as complete; change to keyset paging if a list reaches thousands.
- Sign-in rate limit lives in process memory, and so do the per-minute limits on the machine interfaces and on ABHA code requests (`src/lib/limit.ts`).
- The ABDM sandbox client follows third-party descriptions and has never been run against ABDM (`src/lib/abdm.ts`).
- The Common Drug Codes importer has only read made-up files; column headings of the real package are not published (`src/lib/cdci.ts`).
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
