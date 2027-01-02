# Security

Sanativa holds health records, so this page is written to be checked, not admired. It says what protects the data, where each control lives in the code, and what is **not** protected yet.

**Not a compliance statement.** No one has audited this software against HIPAA, India's DPDP Act, ISO 27001 or any other standard. The controls below are the technical groundwork those frameworks expect; policies, agreements, training, backups and an audit are still yours to do.

## Controls

| Area | What happens | Where |
| --- | --- | --- |
| Sign-in | Email and password against the database only. bcrypt (cost 12). Unknown emails take the same time as wrong passwords. No demo or built-in accounts. | `src/lib/auth/options.ts` |
| Brute force | 5 wrong passwords lock the account for 15 minutes (counted atomically). 20 sign-in posts per address per 15 minutes. | `options.ts`, `src/proxy.ts` |
| Two-step sign-in | Required for staff by default since 1.5 (`REQUIRE_STAFF_2FA=false` turns it off). Authenticator-app code (TOTP, RFC 6238, 30-second steps, one step of clock drift allowed). The secret is stored encrypted (AES-256-GCM). A code is accepted once: the last used step is stored and an equal or older one is refused, with a conditional write so two simultaneous sign-ins cannot both use it. A wrong code counts toward lockout. Turning it on needs the account password and ends every session of that account. `REQUIRE_STAFF_2FA=true` lets staff do nothing except set it up. | `src/lib/auth/totp.ts`, `src/lib/crypto.ts`, `options.ts`, `src/server/admin.ts` |
| Sessions | Signed, http-only cookie. Re-checked against the database on **every** request: deactivation, role change, password change or reset end access at once. Absolute limit 8 hours; browser signs out after 15 idle minutes (since 1.45 a scan upload that is sending holds this off, for at most two hours after the last key or touch). | `options.ts`, `src/components/shell.tsx` |
| Account changes | A new account, a password reset and removing two-step sign-in are asked for by an administrator and confirmed by a different administrator or a physician; neither can do both. The one-time password is made in two halves: the first is shown once to the person who asked, the second is kept encrypted and shown once to the person who confirms. An unconfirmed account cannot sign in. A request lapses after 72 hours. Only where no second administrator or physician exists does one person act alone, and the audit log says so. | `src/server/admin.ts`, `src/lib/auth/requests.ts` |
| Temporary passwords | The holder can do nothing except choose their own password; choosing it ends all their sessions and they sign in again. | `src/server/admin.ts` |
| Authorisation | Every service function begins with `authorize(actor, permission)`. Server actions and API routes only reach data through those functions. | `src/server/*`, `src/lib/auth/roles.ts` |
| Roles | Administrator: accounts, audit log, registration details; **no** chart, schedule, messages or export. Front desk: registration and schedule. Medical assistant, nurse, physician: increasing clinical rights; only physicians prescribe, sign notes, acknowledge results, export FHIR. Patient: own record only. | `roles.ts` |
| Patient isolation | Portal functions take the patient id from the session, never from the request. | `ownPatientId()` |
| Audit | Every read, search, list, change, export and AI use on patient data writes an `AuditEvent` with who, what, which patient, when. If the audit write fails the request fails. Sign-ins (success and failure) are logged. Audit text carries no clinical content. | `src/lib/audit.ts` |
| Audit integrity | Each entry stores an HMAC-SHA256 fingerprint over its own content and the previous entry's fingerprint, written inside a transaction under a database lock so entries have one order. "Check the log has not been altered" recomputes the chain and reports the first entry that was edited, removed or inserted. | `src/lib/audit.ts`, `verifyAuditChain()` |
| Laboratory and pharmacy roles | A laboratory technician sees the bench queue (name, record number, date of birth, sex, tests ordered) and nothing else. A pharmacist sees prescriptions waiting, with allergies and current medicines. Neither can open a chart, export a record or view imaging. | `src/lib/auth/roles.ts`, `src/server/lab.ts`, `src/server/pharmacy.ts` |
| Outside results (HL7) | A message is filed only when the record number and a second identifier (date of birth) both match one patient; a message without a valid date of birth is refused. A catalogue test reported in another unit is refused, never converted. At most 100 results a message. The same message from the same laboratory is accepted once. Only numeric values are filed; everything else is listed as skipped. | `src/lib/hl7.ts`, `importHl7()` |
| Uploaded pictures | PNG or JPEG only, decided by the file's first bytes and never by its name or declared type; at most 3 per study and 5 MB each. Served only to roles with imaging access, each view audited, with `nosniff`, `Content-Security-Policy: default-src 'none'` and `no-store`. | `src/lib/image.ts`, `src/server/imaging.ts`, `src/app/api/imaging/[id]/route.ts` |
| Transparency | Patients see who opened their record. | `/portal/access` |
| Input | zod validation on every service input. No raw SQL except `SELECT 1` in the health check. React escapes output; no `dangerouslySetInnerHTML`. | throughout |
| Browser | Per-request nonce Content-Security-Policy (`script-src 'self' 'nonce-…' 'strict-dynamic'`, `connect-src 'self'`, `frame-ancestors 'none'`), HSTS, `nosniff`, `X-Frame-Options: DENY`, `Cache-Control: no-store`, camera/microphone/geolocation disabled. | `src/proxy.ts`, `next.config.ts` |
| Redirects | Post-sign-in destination must be a same-site path of printable ASCII. | `safeCallbackUrl()` |
| Errors | The browser receives a generic message and a reference; logs record the error type, not its content. | `src/lib/action.ts`, `src/lib/api.ts`, `src/app/error.tsx` |
| Data kept | No SSN or Aadhaar field. Patients are archived, not deleted; archiving closes their portal sign-in. | `prisma/schema.prisma`, `src/server/patients.ts` |
| AI | See [AI.md](AI.md). Local by default; identifiers masked before any non-local call; prompts and answers are not stored, only counts. | `src/lib/ai/*` |
| Secrets | `.env`, validated at start; a placeholder `NEXTAUTH_SECRET` is refused in production. | `src/lib/env.ts` |
| Dependencies | `npm audit`: 0 known vulnerabilities on 23 Dec 2026. CI fails on high-severity advisories. | `.github/workflows/ci.yml` |
| Restricted records | A physician can restrict a record. After that anyone, including that physician, must type a reason to open it; access lasts 4 hours, is audited, and the patient sees the reason. The chart, every chart write, prescribing checks, AI drafts, images, stays, referrals, FHIR and HL7 downloads all ask the same question. Lifting the restriction needs a reason too. | `src/server/access.ts` |
| Care-team access (1.14 to 1.16) | Off unless the clinic sets `CARE_TEAM_ACCESS=true`. When on, a physician, nurse or medical assistant opens a chart freely only when on the patient's care team: the clinician of a visit in the last 12 months or coming up (not one they booked, confirmed or put back themself), nurses and medical assistants on the day of a visit, during a hospital stay the nurses on the ward's roster (every nurse where the ward has none) and the physician who admitted or is stored as attending, the patient's own physician, or a person named by hand by someone on the team. Anyone else types a reason, as for a restricted record: four hours, audited before the record opens, and shown to the patient with the reason. Lists show such a patient by name only, including what a message says (its urgency stays) and, for clinicians, the reason for a visit. Nobody puts themself on a team: the own physician is set by the desk or a colleague on the team, the attending is changed by someone on the team for another physician, and a ward's roster is kept by the administrator, who reads no chart. A restricted record still asks everyone. `src/server/access.ts` |
| Lists and restricted records | The ward board shows who is in a bed and their early-warning score but not why they were admitted; the results list shows whose result waits and how serious, not the test or value. | `closedRecords()` in `src/server/access.ts` |
| Recovery codes | Ten single-use codes for two-step sign-in, stored encrypted with the same key as the two-step secret. | `src/lib/auth/recovery.ts` |
| Key for stored secrets | `DATA_KEY` is required in production; the server refuses to start without it. | `src/lib/env.ts` |
| Laboratory interface | Off unless `HL7_API_KEY` (32+ characters) is set; the key is compared in constant time; a message is accepted once, for one patient, matched on record number and date of birth; the caller gets an HL7 acknowledgement, never patient data. | `src/app/api/hl7/route.ts`, `src/server/lab.ts` |
| Uploaded DICOM | Size and count limits before parsing; compressed and deflated files refused without unpacking; the patient number in the file must match the chart; images are served only through an authorized, audited route with a fixed content type. | `src/lib/dicom.ts`, `src/server/imaging.ts` |
| Money and stock | Integer paise; a payment locks its invoice and cannot exceed what is owed; each service is billable once; stock cannot go below zero and an expired or different medicine cannot be handed over from a batch. These are database rules or locked updates, not only checks in code. | `src/server/billing.ts`, `src/server/pharmacy.ts` |
| First account | A new installation creates one administrator only while no account exists; the one-time password is printed once in the server log and must be changed at first sign-in. | `src/lib/auth/bootstrap.ts` |

## How it was tested

- 162 unit tests (126 when this list was first written), including permissions per role, lockout, callback URL, de-identification, two-step codes (RFC 6238 vectors, reuse), sealed secrets, the audit chain (edit, removal, insertion), upload type detection, HL7 parsing and unit matching.
- 21 database tests and 27 browser tests since 1.2.0 (see [TESTING.md](TESTING.md)), including every role's refusals and the restricted-record rules.
- `scripts/smoke.mjs`: 76 checks (58 before 1.2.0) against the running production build, signing in as each role and trying what it must not reach, including the rate limit with a header that used to bypass it.
- By hand: a session dies immediately when the account's password is reset; a temporary-password holder gets 403 from the API and is redirected from every page.
- An independent review (a second AI reviewer reading the code with no knowledge of the author's reasoning) reported 11 findings. What was done with each:

| # | Finding | Outcome |
| --- | --- | --- |
| 1 | Sign-in rate limit skipped by a `next-router-prefetch` header; lockout counter not atomic; client-supplied forwarded address trusted | Fixed: API requests always pass the gate; atomic increment; the last forwarded hop is used. Verified by the smoke test. |
| 2 | An administrator can reset a clinician's password and sign in as them | **Partly open.** Self-reset is blocked and every reset is audited. Since 1.4 one administrator cannot reset both the password and two-step sign-in of an account, which protects accounts that have two-step on; see "Administrator trust" below for what remains. |
| 3 | Password change did not end other sessions; 8-hour limit could slide | Fixed with a per-account session version checked on every request and an absolute sign-in time. Verified live. |
| 4 | Archived patients kept portal access and their messages vanished | Fixed: archiving deactivates the portal account; schedule lists skip archived patients. |
| 5 | Open redirect using a tab character in `callbackUrl` | Fixed and tested. |
| 6 | Forced password change enforced only by page layouts | Fixed: enforced in `can()`, so it covers every service function. Verified live. |
| 7 | De-identification missed names in Indian scripts, ABHA numbers, addresses | Fixed and tested. Matters only when a non-local model is configured. |
| 8 | Listing patients without a search term, and pending requests, were not audited | Fixed. |
| 9 | A physician could sign another author's draft | Fixed: only the author signs. |
| 10 | Administrators saw visit reasons and override text | Fixed: no schedule permission; audit detail carries no clinical text. |
| 11 | "AI-drafted" mark came from the browser | Fixed: taken from the server's own AI log. |

### Second review, version 1.1.0

A second independent reviewer read only the 1.1.0 changes: no critical or high findings, 6 medium, 6 low.

| # | Finding | Outcome |
| --- | --- | --- |
| 1 | The audit check still says "intact" if every fingerprint is removed, and cutting off the newest entries is not detected | **Partly open** (narrowed in 1.4 by the audit receipt; see Known limits). The check now reports when fingerprinting began and how many older entries are uncovered, so removal shows as a later start date or a larger count. Real proof needs the latest fingerprint kept outside the database; see "Known limits". |
| 2 | Changing the key locks out everyone with two-step sign-in, including administrators | **Fixed in 1.2.0:** `DATA_KEY` is required in production, and recovery codes exist. Earlier: **Mitigated.** A command-line reset exists and the upgrade notes say to set `DATA_KEY` once. The key is not yet required at start-up, to keep existing installations starting. |
| 3 | An outside result in a different unit was stored as if it were in ours | Fixed: refused with a message. Tested on the database and in unit tests. |
| 4 | Outside results could match on record number and surname | Fixed: a valid date of birth is required. Tested. |
| 5 | A partial outside message closed the order; no limit on message size | Fixed: closes only when complete; 100 results a message. Tested. |
| 6 | Double hand-over and double result entry under simultaneous requests | Fixed: unique constraint and a row lock. Tested with simultaneous calls. |
| 7 | Two-step set-up needed no password and left other sessions alive | Fixed and tested, also in the browser. Wrong passwords typed on the account page now count toward lockout (fixed in 1.2.0). |
| 8 | Unauthenticated posts to the sign-in page could carry a large body | Fixed: the page answers 405 to anything but a read. Verified with a request. |
| 9 | A document without punctuation became one enormous passage | Fixed and tested. Each question still scores every passage in memory (limit 2,000). |
| 10 | An administrator could add a document that steers answers | Fixed: only physicians manage the library; the model is told passage text is not instructions. A misleading document from a physician is still quoted faithfully. |
| 11 | Laboratory and pharmacy queue views are audited once, not per patient | **Open**, the same as the other worklists; listed in the roadmap. |
| 12 | Date limits were fixed when the server started | Fixed in all three places, including one from 1.0.0. |

### Third review, version 1.2.0

A third independent reviewer read the 1.2.0 code (wards, billing, stock, restricted records, DICOM, HL7 interfaces, dictation, the first-administrator start-up) without the author's reasoning. It read the code and ran nothing. No critical findings; 5 high, 5 medium, 13 low. Each was checked against the code before acting.

| # | Severity | Finding | Outcome |
| --- | --- | --- | --- |
| 1 | High | An HL7 message holding several patients filed every result under the first one | Fixed: refused. Unit test. |
| 2 | High | Any physician could lift a restriction without giving a reason, read, and restrict again | Fixed: lifting needs a reason like opening. Database test. |
| 3 | High | An AI reply draft read the whole chart of a restricted patient from the inbox | Fixed. Database test. |
| 4 | High | A small "deflated" DICOM file was unpacked in memory before being refused, and could exhaust the server | Fixed: refused before unpacking. Unit test. |
| 5 | High | A stock batch was matched to a prescription by the first word, so another strength or another insulin could be offered and accepted | Fixed: drug words and strength must match; a prescription with no strength is offered nothing. Unit tests. |
| 6 | Medium | Prescribing and its safety check showed allergies, medicines and conditions of a restricted patient with no reason given | Fixed: every chart write and check asks for access first. Database test. |
| 7 | Medium | The imaging AI draft did not ask for access to a restricted record | Fixed. Not exercised by a test: no image model is installed. |
| 8 | Medium | The imaging AI draft loaded every image of a study to use three | Fixed. |
| 9 | Medium | Trimming an HL7 message took quadratic time on a long run of blanks | Fixed. Unit test with 200,000 blanks. |
| 10 | Medium | The ward board and worklists showed details of restricted patients | **Partly fixed.** The board hides the reason for admission and the results list hides the test and value (database test). The deteriorating-patient list still shows the name and score on purpose: hiding a deteriorating patient is the greater harm. |
| 11 | Low | The billing desk can start an invoice for a restricted patient and sees the names of the tests, medicines and studies to be billed | **Open.** Billing has to see what it bills; listed under known limits. |
| 12 | Low | Audit details named the service billed and the specialty referred to, where administrators could read them | Fixed. |
| 13 | Low | A discharge racing a bed move could mark the wrong bed for cleaning | Fixed: one conditional transaction. |
| 14 | Low | A batch received again with another expiry date kept the old date silently | Fixed: refused. Database test. |
| 15 | Low | A hand-over could race a "stop" of the prescription | Fixed: the hand-over locks the prescription row. |
| 16 | Low | DICOM files were counted only after all were read | Fixed. |
| 17 | Low | Simultaneous uploads could file one study twice or add images to a study being signed | Fixed: unique rule in the database and a row lock. Database test. |
| 18 | Low | Cancelling an invoice and releasing its services were two steps | Fixed: one transaction. |
| 19 | Low | A POST to the sign-in page with a prefetch header skipped the request gate | Fixed. Verified with a request (405). |
| 20 | Low | The audit log stored the first forwarded address, which the client controls | Fixed: the entry the proxy appended. |
| 21 | Low | The HL7 endpoint reads a body sent without a length in full before measuring it | **Fixed in 1.3.0.** Both machine interfaces stop reading at their size limit, with or without a stated length. |
| 22 | Low | If the audit write failed, the first administrator existed but its password was never printed | Fixed: printed first. |
| 23 | Low | Two chart list functions lacked their own access check | Fixed. Database test. |
| 24 | High | Found by the automated reviewer on the pull request: admitting, moving and discharging a patient, and writing or closing a referral, did not ask for access to a restricted record | Fixed, together with the same gap in ordering and cancelling tests and saving a note. Database test of each. |
| 25 | Low | Found by the first run of the checks on GitHub: slices of one study requested at the same moment each wrote their own "viewed" entry instead of one | Fixed: requests that arrive together share one check. Nothing was under-logged. |

The reviewer judged these correct as written: payment locking and the overpayment and void rules, stock decrement and expiry refusal, one stay per patient and per bed, the constant-time key comparison, DICOM size and pixel bounds, image response headers, the speech address coming only from settings, and the scoping of the patient's own access log and bills. Not reviewed in this round: sign-in and session code, the audit chain, the reference library and most browser components (covered by the two earlier rounds, not re-read).

### Fourth review, version 1.3.0

A fourth independent reviewer read the 1.3.0 code (medicines round, fluid chart, handover, prescription sheet, unit conversion, the imaging and analyser interfaces, the encrypted backup) without the author's reasoning. It read the code and ran nothing. No critical findings; 2 high, 6 medium, 3 low. Each was checked against the code before acting. Nine are fixed, one partly, one accepted.

| # | Severity | Finding | Outcome |
| --- | --- | --- | --- |
| 1 | High | "Twice weekly" was read as twice a day and "once a month" as daily, so a weekly medicine such as methotrexate could show as due every day; "stat then daily" was read as a single dose | Fixed: only a plain once-a-week is a weekly schedule; monthly, fortnightly and changing schedules are shown as "no timing" and never as due. The length of a course ("for 1 week") is no longer mistaken for how often. Unit tests. |
| 2 | High | An as-needed medicine, or one whose timing could not be read, could be charted as given twice within minutes with no warning | Fixed: the interval the prescriber wrote ("every 6 hours as needed") is the least gap; with no interval, a second "given" inside one hour asks for a reason. Unit and database tests. |
| 3 | Medium | The allergy stop also blocked the cephalosporin-with-penicillin caution that prescribing allows, and a dose the prescriber had knowingly overridden could never be charted, so the record would be wrong | Fixed: the stop uses the same line as prescribing. Where the prescriber's documented override of that alert is on the prescription, the dose can be charted with the nurse's reason. Database test. |
| 4 | Medium | A result that only changed the name of its unit was rounded to three figures: sodium 119.6 became 120 and lost its critical flag | Fixed: such values keep every digit. Unit test. |
| 5 | Medium | Times in the AI handover draft were in UTC, 5.5 hours off the clinic's clock | Fixed: the clinic's time zone, as on the screen. |
| 6 | Medium | The imaging interface promised 64 MB a request, but the proxy cut every request at 16 MB | Fixed: that one address is not buffered by the proxy (it checks its own key). A browser test sends a 21 MB study and counts 40 stored images. |
| 7 | Medium | An interrupted encrypted backup could leave the unencrypted dump on disk | Fixed: the clean-up is set before the dump and removes files first. Since 1.4 the database password goes to `psql` and `pg_dump` through the environment, not the command line. |
| 8 | Medium | Writing or signing an imaging report did not ask for access to a restricted record (present since 1.1) | Fixed. Database test. |
| 9 | Low | A laboratory message with a result that could not be filed was acknowledged with only a count | Fixed in 1.4: the acknowledgement names each result that was not filed and why, and each one is kept on the clinicians' "Results to review" list and the chart until a physician records what was done. |
| 10 | Low | Removing a fluid entry left no trace of what it said | Fixed: the audit entry records the route, volume and time. |
| 11 | Low | The bed board shows how many doses are due for a restricted patient | **Accepted.** An overdue dose is a safety signal the ward must see; the board already shows such a patient's name and early-warning score. |
| 12 | Medium | Found by the automated reviewer on the pull request: "every morning and evening" was read as once a day, so the evening dose showed as not due | Fixed: two or three times of day are read as that many doses; text that contradicts itself is not scheduled. Unit test. |

The reviewer judged these correct as written: constant-time key comparison on both interfaces, a machine cannot add images to a reported study or file a study under a second patient, machine matching needs record number and date of birth, only the person who charted a fluid entry can remove it, and the row lock on a prescription while a dose is recorded.

### Fifth review, version 1.4.0

A fifth independent reviewer read the 1.4.0 code (unfiled laboratory results, the second check for high-alert medicines, the two-administrator rule, the audit receipt, the patient's view of a stay, the backup script) without the author's reasoning. It read the code and ran nothing. No critical findings; 4 high, 3 medium, 6 low. Each was checked against the code before acting. Eleven are fixed and two partly.

| # | Severity | Finding | Outcome |
| --- | --- | --- | --- |
| 1 | High | Unfiled results could be silently dropped: two results with one name in a message (two organisms) kept only the first; a test name with a colon was cut; a second patient's message reusing a message number lost its row; and a message with nothing in it still claimed the clinicians had been told | Fixed: the key is the message, the patient and the result's place in the message; name and reason are carried apart; the claim is made only when something was kept. Database tests for each case. |
| 2 | High | One "reason" box served three questions: any ten characters written to explain an early dose or an overridden allergy also waived the second check, and the waiver was visible only in the audit log | Fixed: "no second person available" is its own box. What is written there is stored on the dose and shown, in red, in the dose history. An ordinary reason never waives the check. Database and browser tests. |
| 3 | High | The high-alert list missed common wording: "Inj. potassium chloride", "IV magnesium sulphate", the spelling "sulfate", a route written only in the instructions, and brand names | Fixed: route words are read anywhere in the name and the instructions, both spellings match, and common brand names are listed. A brand that is not on the list still gets no check: see Known limits. Unit tests. |
| 4 | High | The two-administrator rule could be passed by waiting 24 hours, by sending both resets at the same moment, by creating a second administrator account, and does nothing for an account without two-step sign-in | **Partly fixed.** The hold now lasts until the owner takes the account back, not a day, and the check and the change are one locked step. Still open: an administrator can create a second administrator account and use it, and an account that never set up two-step sign-in is taken over by a password reset alone. See "Administrator trust". |
| 5 | Medium | The list of unfiled results shows the oldest 100 with no sign that more are waiting, so a backlog or a flood from the laboratory key could bury new ones | **Partly fixed.** The list says when it is cut at 100, and the menu count is the true total. There is no paging and no limit on how many messages a key holder may send (each message is limited to 100 results). |
| 6 | Medium | Once dealt with, an unfiled result and the note about it could not be read anywhere; and a nurse could clear a positive culture, while acknowledging a filed abnormal result is a physician's step | Fixed: what was done is listed on the chart's results tab, and only a physician can close an unfiled result. Nurses see the list. |
| 7 | Medium | A result in words was cut to 40 characters with no mark, which can lose or reverse its meaning | Fixed: 240 characters, and marked where it is cut with a pointer to the laboratory's own report. |
| 8 | Low | A restricted patient's row on the unfiled list still named the laboratory; the laboratory name and message number had no length limit | Fixed. |
| 9 | Low | A second check confirmed late was still usable but no longer shown | Fixed: the round shows every check that can still be used. |
| 10 | Low | After a dose was held or refused, a confirmed check stayed usable for 30 minutes although the patient's state had changed; repeat requests could bank spare checks | Fixed: holding or refusing spends any waiting check, and asking again returns the one already open or ready. (Two requests at the very same moment could still create two: see finding 14.) |
| 11 | Low | A malformed database address could be echoed, password included, in the backup script's error | Fixed: the error is caught and a general message is printed. |
| 12 | Low | Deleting old backups also deleted their audit receipts, and the message overstated what a receipt proves | Fixed: receipts are kept, and the wording says a receipt proves the log up to its own entry. |
| 13 | Low | A receipt with an entry number too large for the database would raise an error instead of "not a receipt" | Fixed. |
| 14 | Medium | Found by the automated reviewer on the pull request: two people asking for a second check at the same moment could create two; once both were confirmed, the dose used one and the spare could authorise a later dose | Fixed: asking takes the same lock as recording a dose, so the second person gets the first request; and a recorded dose spends every check waiting for that prescription. Database test. |

The reviewer judged these correct as written: one check cannot cover two doses (the prescription row lock takes them one at a time, and a failed dose gives the check back); checks are bound to the stay and the prescription; confirming your own request is refused and confirming asks for access to a restricted record; laboratory text is shown as text, never as markup; the patient's view of stays is limited to the signed-in patient and to stays that have ended.

### Sixth review, version 1.5.0

A sixth independent reviewer read the 1.5.0 code (two-person account changes, structured prescriptions and the fail-closed high-alert check, laboratory reports in words, the printed documents) without the author's reasoning. It read the code and ran nothing. No critical findings; 4 high, 4 medium, 8 low. Each was checked against the code before acting. Thirteen are fixed, one partly, two are open and listed under Known limits. Most were not attacks but ways a safety check could fail quietly.

| # | Severity | Finding | Outcome |
| --- | --- | --- | --- |
| 1 | High | A culture's organisms and sensitivities could vanish: they were stored unchecked, and read back as nothing if there were more than ten organisms or a name was too short or too long | Fixed: checked when the message is read. A list the table cannot hold is written into the report's text, and the report is marked. Unit test. |
| 2 | High | Sensitivities could be filed under the wrong organism when one message carried two cultures that both numbered their first organism 1 | Fixed: the number counts only where the organism's name agrees and, when the panel names its parent test (OBR-29), only inside that test. One that fits two organisms is shown apart and marked, never guessed. Unit test. |
| 3 | High | A combination was read only up to its first strength: "Paracetamol 500 mg + Phenytoin 100 mg" was checked as paracetamol alone, for allergies, interactions and the high-alert question | Fixed: every part is read. "per dose" and "per 5 mL" after a slash are still read as a strength. Unit test. |
| 4 | High | Three ways a high-alert medicine passed as ordinary: a brand the safety rules know (Coumadin) was not known to the high-alert list; hydrocodone was missing from it; and "not high-alert" was accepted for an unknown name with no ingredient given | Fixed: the high-alert check reads what a brand contains; hydrocodone and four more opioids added; a test holds the two lists against each other; "No" needs the ingredient. |
| 5 | Medium | A wrong entry on the clinic's medicine list outlived its removal: prescriptions written meanwhile kept "not high-alert" as if a prescriber had said so | Fixed: only a person's answer is stored. What the list or the rules say is read again at the bedside, so correcting the list corrects every prescription. Database test. |
| 6 | Medium | The bedside checks ignored what the prescription knew: the allergy check read only the brand as written; a five-day course was still due on day nine; a single dose was due again after re-admission | Fixed: the allergy check reads the ingredients; a course stops being due when its days are over; a dose given in an earlier stay stays given. While fixing it: the bedside looked only at the first allergy alert, so an alert the prescriber had overridden could hide one recorded later. Fixed and tested. |
| 7 | Medium | While only one administrator exists, that person can create a physician account alone, sign in as it, and keep it as a second "person" who confirms their own later requests | Fixed in 1.6: an approver the requester opened alone cannot confirm that requester's requests until someone at the server vouches for the account (`scripts/confirm-account-request.ts --vouch`), which is audited (database test). The account is still marked "opened by one person" until then. It is not blocked: in a clinic of two, blocking it would send every request to the server script. See Known limits. |
| 8 | Medium | A preliminary number was filed like a final one and could close the order; the test-level status (OBR-25) was ignored | Fixed: a preliminary number is still filed (as before) but marked preliminary in its note, and it never closes the order; a line with no status of its own takes its test's. Unit test. |
| 9 | Low | A laboratory message cancelled at the same moment could be re-opened by the import | Fixed: only an order still waiting is updated. |
| 10 | Low | Two times of day a minute apart shortened the too-early guard to an hour | Fixed: times must be at least an hour apart. Unit test. |
| 11 | Low | Potassium chloride written with no route and no word such as "tablet" or "infusion" got no second check | Fixed: a medicine that is high-alert when injected is handled as injected when nobody wrote how it is given, and the round says "route not written". Unit test. |
| 12 | Low | Saving a name on the clinic's list again without the high-alert box cleared the mark with no trace of what it was | Fixed: the audit entry records what the entry said before. |
| 13 | Low | The server script that confirms a request did not check that someone had not just refused it | Fixed: it takes the same lock as the page and checks again. |
| 14 | Low | A very large page number raised an error for the person asking | Fixed: capped. |
| 15 | Low | All results in one message are attached to the first order number in it | Fixed in 1.6: each result, report and unfiled result goes to the order its own test line names (OBR-2), and each order closes on its own results (unit and database tests). A result sent under no number, in a message that names several orders, is filed on the chart and linked to none. |
| 16 | Low | A missed dose at a fixed time stops showing as overdue once the next dose's window opens | Fixed in 1.6: each dose record names the scheduled time it answers, so a time nobody recorded stays on the round, the handover and the board count for 24 hours, until someone records what happened to it (unit and database tests). |

The browser tests found one more, in the new work itself: after the second person pressed Confirm, the request left the list and took the second half of the one-time password with it, so nobody ever saw it. The answer now stays at the top of the page. Browser test.

The reviewer judged these correct as written: once a real second person exists, no one administrator can create or take over an account alone (confirming your own request or a change to your own account, signing in to an unconfirmed account, a lapsed request, two decisions at once, and the halves of the password in lists, the audit log and server logs were each checked); the results lists hide what a restricted record's result says, and marking a report read asks for access to it; laboratory input is size-limited, the key is compared in constant time, and nothing is rendered as markup; a patient reaches only their own printed papers, the clinician's note sections are never selected for a handout, drafts and void bills never reach the portal, and the discharge sheet returns nothing before the access check.

### Seventh review, version 1.6.0

Two independent reviewers read the whole 1.6.0 change, one for security and one for correctness. Neither found a critical fault.

| # | Severity | Finding | Outcome |
| --- | --- | --- | --- |
| 1 | High | The two-person rule held in one direction: an administrator could confirm requests made by an approver account they had opened alone | Fixed: neither of such a pair counts as the other's second person until someone else has confirmed the account. Database test in both directions. |
| 2 | Medium | The medicine-list importer cut a long ingredient list short, so an ingredient could be missing from allergy and high-alert checks | Fixed: a list that does not fit is skipped and counted; a name with any unreadable brand is not loaded. Unit test. |
| 3 | Medium | Refused calls counted against the interface limit, so a sender that kept retrying was never let back in | Fixed: only accepted calls count. Unit test. |
| 4 | Medium | A recording of a few minutes became too large once the browser turned it into plain WAV | Fixed: the browser falls back to the original file; the limit is one shared number. |
| 5 | Medium | A small packed scan could unpack to a very large image | Fixed: at most 8 MB unpacked. Unit test with a hand-written file. |
| 6 | Low | The ABHA check could be written against a number changed in the meantime; wrong codes were not on the audit log | Fixed: written only if the number is unchanged (409 otherwise); failures audited; ten attempts a minute for each user. Database test. |
| 7 | Low | Names in Indian scripts and initials were dropped before comparing with ABDM's answer | Fixed. Unit test. |
| 8 | Low | A missed dose could be charted without a reason when a later dose was on hold | Fixed: a dose time older than one that already has a record needs a stated reason, the same as a time the round lists as missed. Database test. |
| 9 | Low | Vouching at the server overruled a request that was waiting or had been refused | Fixed: vouching does nothing when any creation request exists for the account. |
| 10 | Low | The sheet-language choice accepted a built-in property name | Fixed: only the listed languages. |

The correctness reviewer confirmed the first finding and added: a sensitivity panel filed under the wrong order (fixed, unit test); missed and current doses labelled alike (fixed, the day is shown); a page left open could answer a different dose (fixed: the form sends the time it showed, and the database allows one record per time); a course that ended hid a time nobody recorded (fixed); what differed in an ABHA check was not kept (fixed). **One finding stays open and is documented**: a dose charted late is timed at the moment of recording, because there is no "time actually given" field yet. The decoder for packed scans was read line by line and no fault was found.

A third reviewer then read the fixes themselves (the code as it was first pushed for this version) and found seven more faults, none a security hole, all fixed before the merge with a test each:

| # | Severity | Finding | Outcome |
| --- | --- | --- | --- |
| 11 | High | A two-day course could show a third dose as due: a time of day just after the course's end opened its window before the end | Fixed: a time at or after the end of the course is never due, missed or next. Unit test. |
| 12 | High | A sensitivity panel's words (for example "ESBL: Positive") were added to the report of whichever culture came last in the message | Fixed: they go to the report of the culture the panel's parent field names. Unit test. |
| 13 | Medium | A parent order number carrying a namespace (`ORD-A&HIS`) was not recognised, so the panel fell back to the order before it | Fixed: the number is the part before the namespace. Unit test. |
| 14 | Medium | The last unrecorded time of a course that had ended could be recorded as given with no reason | Fixed: any time recorded after its course ended needs a reason. Database test. |
| 15 | Medium | A later release of a licensed medicine list never removed withdrawn names, because the release date was part of the label being matched | Fixed: a list is known by the words before the first comma of its label; a later release removes what it no longer has and relabels the rest. Database test. |
| 16 | Medium | With last night's dose unrecorded, tonight's dose given a little ahead of time could only be filed as last night's, and the screen showed the time without the day | Fixed: the next time is offered beside the old one; days are shown. Database test. |
| 17 | Low | A page loaded while nothing was due sent no dose time; if a time had fallen due since, the record was filed against it unasked | Fixed: such a record is refused and the nurse is asked to reload. Database test. |

A fourth reviewer read the fixes for findings 11 to 17 and found three more, fixed with a test each:

| # | Severity | Finding | Outcome |
| --- | --- | --- | --- |
| 18 | Medium | The fix for finding 12 took the first report under the parent's order number; when two cultures share one order number the panel's words could go to the wrong one | Fixed: among reports under that number, the one holding the organism the panel names, else the one already open. Unit test. |
| 19 | Low | The fix for finding 14 asked for a reason even when the last dose of a course was recorded on time, just after the course's end | Fixed: a reason is asked only once that dose's own window has closed. Database test. |
| 20 | Low | With every dose of a course recorded and the course not quite ended, one more dose was accepted without a reason | Fixed: it needs a reason. Database test. |

The same reviewer traced the dose form against the server and found no case where a dose that is due cannot be recorded, and found the medicine-list change safe for names the clinic entered. Nobody independent has read the fixes for findings 18 to 20; their tests are what stand behind them.

Codex, the automated reviewer used on earlier pull requests, had reached its usage limit on the previous pull request; whether it reviewed this one is stated on the pull request itself.

### Eighth review, version 1.7.0

One independent reviewer read the whole 1.7.0 change (late charting, credit notes and refunds, purchase orders) before it was pushed; a second read the fixes. Neither found a way for the wrong role to reach these functions, and both traced the money rules (a refund never exceeds what was paid; a paid bill never owes again; two desks at once take turns) and found them sound.

| # | Severity | Finding | Outcome |
| --- | --- | --- | --- |
| 1 | High | A high-alert dose charted late could lean on a second check confirmed after the dose was given, and used up a check meant for the next dose | Fixed: only a check confirmed in the half hour before the stated time counts, and only checks asked for by then are spent. Database test. |
| 2 | High | A time written in by hand could be filed under a different dose time (08:05 under the 14:00 dose) | Fixed: the time must fit the dose it is filed under. Database test. |
| 3 | High | The supplier's price on a purchase order became the price charged to patients | Fixed: the order's cost never touches the shelf price; a new batch keeps the medicine's selling price and reorder level unless told otherwise. Database test. |
| 4 | Medium | A dose could be dated before the medicine was prescribed | Fixed (the minute it was prescribed in is allowed). Database test. |
| 5 | Medium | A dose given just before a course ended could not be charted afterwards | Fixed for courses without fixed times, on the server and on the round. Database test. |
| 6 | Medium | The reason for a credit note or refund was copied into the audit detail administrators read | Fixed: the amount only; the reason stays on the invoice. Database test. |
| 7 | Medium | Two credit notes could turn an unpaid bill into a "receipt" that could not be cancelled | Fixed: with nothing paid a credit cannot take all that is left, and such a bill can still be cancelled. Database test. |
| 8 | Medium | A line could leave a purchase order while it was being sent | Fixed: removing a line and sending take the same lock as adding one. |
| 9 | Medium | (second reviewer) The fix for 5 let an extra dose into an ended course that has fixed times | Fixed: the exception is only for courses without fixed times. Database test. |
| 10 | Low | (second reviewer) An order line typed in another letter case started a second spelling of the medicine on the shelf, with no price | Fixed: it joins the spelling already kept. Database test. |
| 11 | Low | (second reviewer) Two people removing the same order line at once: the second saw a general error | Fixed: it is told the line is already gone. |

Left as they are, and why: reading the purchase-order pages writes no audit row (no patient data, the same as the stock page); one person can credit and refund alone (listed under known shortcuts in the roadmap).

A third reader then read the fixes for 9 to 11, confirmed three of the five changes in that round, and found three more:

| # | Severity | Finding | Outcome |
| --- | --- | --- | --- |
| 12 | High | The fix for 10 compared names with the database's case-blind match, which reads "%" and "_" as wildcards: a delivery of "Dextrose 5%" was filed under "Dextrose 50%", on the shelf and on an order | Fixed: names are compared letter for letter. A database test that failed before the fix. |
| 13 | Low | The late-charting form was offered for a course that had ended before this admission, where no time could be accepted | Fixed: not offered. |
| 14 | Low | A dose could be recorded as held or refused after a course had ended | Fixed: the same rule as for a dose given. |

Nobody independent has read the fixes for findings 12 to 14. Codex was asked and could not review 1.7.0: its usage limit was reached.

### Ninth review, version 1.8.0

One independent reviewer read the reminder-calls change. No finding of high or medium severity. It checked who can now see a patient's mobile number on the schedule and found no new exposure (every role with the schedule already has the patient list, which shows numbers, restricted patients included; administrators have neither). Four low findings, all fixed: tomorrow's count included patients with no number; two desks could record the same call (now one, by a row lock; database test); the patient's access log lacked a wording for the event; the note on a call could not be entered. The audit detail carries the outcome only, never the note. A second reviewer read the fixes, confirmed all four, and found one fault they introduced: the outcome "spoke to the patient" was preselected, so an unanswered call could be recorded as answered by a hurried click. The outcome is now a required choice with nothing preselected. Nobody independent has read that last one-line fix.

### Tenth review, version 1.9.0

Two independent reviewers read the supplier invoices and credit notes. Neither found a way for another role to see or change them (only the pharmacist holds `stock:manage`; every function checks it first; the access check for all eight roles passes), and nothing here touches patient data. The findings were about keeping the record true. First reviewer, six, all fixed: an invoice was hidden once its order was cancelled (an unpaid one stayed in the total with no way to reach it); two requests at the same moment could record the same invoice twice (now one transaction that locks the order and takes a per-supplier lock; test with four at once); spacing in a supplier's name and the database's pattern characters got past the duplicate check (now compared in code after tidying spaces and capitals); a mistyped invoice could never be corrected (now removable with a reason before payment, logged with its number and amount); returns waiting for a credit note and orders with an unpaid invoice fell off their lists; an amount too large for the column gave an error page. Second reviewer, on the fixes, four, all fixed: paying and removing one invoice at the same moment gave a crash message to the one that lost (now a plain "not found"); a non-breaking space got past the duplicate check (the reason the comparison moved into code); the removal log did not say which invoice was removed; one hint on the stock page was wrong. Open and accepted: one person records an invoice and marks it paid (a listed shortcut; nothing is sent to a bank); the duplicate check reads every recorded invoice number (a listed shortcut, fine at clinic scale); units returned after receipt do not reduce what an invoice is checked against. A third reviewer read the second set of fixes: no fault in the code, lock order consistent (the order row first, then the per-supplier lock), no path left that stores the same supplier's invoice twice; it found three fixes without a test that would fail on the old code, and those tests were added.

### Eleventh review, version 1.10.0

Two independent reviewers read the reminders by SMS and WhatsApp, and a third read the function that reads a typed phone number. Neither of the first two found a way for any role or patient to see or change another patient's answer (the desk path needs `patients:write`; the portal path takes the patient only from the signed-in account and ignores an id in the request), and neither found a way to record a reminder by message without a current yes on that channel for the number on the record, including when an answer, a change of number and a reminder arrive at the same moment. No finding was high.

First reviewer, ten, all fixed:

| # | Severity | Finding | Fix |
| --- | --- | --- | --- |
| 1 | Medium | The record and the portal load twenty answers; after twenty later answers on one channel the current answer on the other was cut off, so the patient saw "off" and had no Stop button while the schedule still offered the message | The current answers are loaded first. Database test with 25 later answers; it fails without the fix |
| 2 | Medium | A typed number could be turned into a different number: a Singapore number dialled with 00 became an Indian one, a number with the 91 forgotten went to country 98 | A number that can be read two ways is refused. Unit tests per case |
| 3 | Medium | The browser test could not pass as written (a field lookup matched three fields) | Exact lookup; the run that showed it is recorded in STATUS.md |
| 4 | Low | A yes with no parent named stayed in force after the date of birth was corrected to a child's | Saving the details ends it; a parent's yes stays. Database test |
| 5 | Low | The desk could not record a child's no without a name in the browser, though stopping never needs one | The browser no longer requires it; the server still requires it for a yes |
| 6 | Low | The form kept "Agrees" selected after saving, so changing only the channel recorded a second yes | The form clears after each answer |
| 7 | Low | A patient who had said no looked like one never asked | The schedule says "Said no" |
| 8 | Low | The "Record an answer" link was shown to a role that cannot record one | Shown only with `patients:write` |
| 9 | Low | Nothing stopped a reminder for a patient marked as having died | No yes, no reminder of any kind, off tomorrow's list. Database test |
| 10 | Low | The same yes could not be recorded afresh after the wording changed or a different person answered | A repeat is refused only when wording and person are the same. Database test |

It also noted an older fault: two saves of one patient's details at the same moment could leave two phone numbers. A save now locks the patient's row first.

Second reviewer, on those fixes, six, all fixed: a landline written with +91 was read as a mobile; `+44 (0)7700 ...` kept the 0 that is not dialled from abroad; every Singapore mobile was refused (taken when the country code stood apart, until the third reviewer showed that rule was unsafe); unusual spacing got a landline past the check; the browser test's last step could pass before its save happened; the banner still said "reminder calls" though the count now includes messages.

Third reviewer, on the function that reads a typed number after those fixes: it still broke its first rule. A number with the 91 forgotten after a + became a foreign number when spaced another way (`+987 654 3210`); a country code starting with 0 was accepted; letters and extensions were silently dropped, which could change the number; brackets hid an area code. The function was replaced by stricter rules: only digits, spaces, brackets, hyphens and a + are read; a foreign number needs its country code and at least eleven digits; anything that could be read two ways is refused. Each case has a unit test. It also found three steps in the browser test that could pass without the behaviour (a cancellation not waited for, an access-log line that matched the desk's entry, a date not checked); all three now check what they say. Nobody independent has read this last replacement; its tests include every input the three reviewers named, and a generated test types 3,000 Indian mobiles behind right and wrong prefixes and 3,000 foreign numbers with random spacing and checks that each comes back as the number meant or is refused.

The cost of the stricter rules: a ten-digit foreign number such as a Singapore mobile is refused, and so is an Indian mobile typed as two digits, a gap and eight. The desk sees that the number does not read as a mobile and can retype it.

Left as it is: an agreement that ended more than twenty answers ago can show as "not asked" instead of "ask again" (nothing can be sent either way).

### Twelfth review, version 1.11.0

Two independent reviewers read the recall list: the first the whole change, the second the fixes. Neither found a way for a role without `schedule:write` to open the list or record a contact, a way to record a message without a current agreement that covers it, or a change to appointment reminders from the new wording.

First reviewer, 11 findings, one high. All fixed except where noted:

- **High: a patient who died in hospital could still be listed.** Nothing in the application set the "has died" flag; a stay could end as "died" and leave the patient's record as before. Ending a stay as "died" now marks the patient as having died, and the list also leaves out any patient with a date of death or a stay that ended that way.
- Overdue care brought in people a visit cannot settle (a declined vaccine, a medicine the clinician chose not to prescribe), who would have returned to the list for ever. Only an overdue HbA1c in diabetes and blood pressure in hypertension count now.
- A patient seen two days ago was listed again; a visit booked five months ahead hid a patient whose tablets end this week; a portal request past its date stopped counting. The rule is now: a request waiting (asked in the last 30 days), a visit booked within 30 days, or a visit held in the last 14 days keeps a patient off.
- A newer short course of the same medicine hid a continuing supply that was ending.
- A generic name with two ingredients was keyed differently from the same medicine written out, so a renewal was missed.
- A medicine given on a ward counted as a supply taken home.
- Each recorded call re-read up to 200 charts. Overdue care per patient is now kept in memory for five minutes; recording a contact always checks afresh.
- The desk was shown the kind of reason and the date. It now sees only "A visit is due"; the note box says "no clinical detail".
- Tests that could pass with the behaviour broken were tightened (exact messages, the boundaries of each day count, which visits count).
- Not changed: a name with a digit in it (Vitamin B12) is cut at the digit by the shared ingredient reader (ROADMAP).

Second reviewer, reading those fixes, 9 findings, one high:

- **High: the ward fix went too far.** A home prescription that a ward nurse charted one dose of (or recorded as held) dropped off the list for good. An order now counts as ward-only when it was written during the stay it was given in and never handed over at the pharmacy; the test covers both cases.
- **Medium: the reply to "Record call" still carried the reason** (REFILL or CHECK) to the desk's browser. The reply now holds only the record's id, with a test.
- The order of the list told the desk who was there for a check only: the desk's list is now in name order.
- Recording for a patient left off the list (asked not to be rung, no agreed message) said so, which revealed they were due: the reply is now the same as for a patient who is not due.
- A portal request nobody answered kept a patient off for ever: only a request from the last 30 days counts.
- **Left as they were in 1.11.0 (the portal and visits were done in 1.12.0, see the thirteenth review):** after a death is recorded, the patient's portal account stays open, future appointments are not cancelled, and the patient's status still reads "active"; the date of death is the moment the stay was ended; a death recorded in error needs the database to correct (the patient's two fields and the stay's "leaving to"). A patient seen without an appointment (a walk-in) is not known to have been seen. A patient whose sex is not recorded gets no overdue-check reason.

A third reviewer read the second set of fixes only and found nothing serious: all five hold. It asked for a missing test (the desk's name order; added) and for the limits of the ward rule to be written down (ROADMAP). The last commit adds only that test, a comment and these notes.

### Thirteenth review, version 1.12.0

Five independent reads of the death record: two of the whole change (one for correctness, one for security), then three in turn, each of the fixes made after the one before. None found a way for a role without `patients:write` to record or decide a step, for one person to both record and confirm, or for a patient's portal session to read any of it. The last read, of the final fixes, found nothing of medium or higher severity; its three small points are done (the first statement of the upgrade made safe to run twice, a test that depended on the time zone, a limit written down).

First reads of the whole change (correctness: 8 findings, one high; security: none critical or high, 3 medium, 6 low). All fixed except where noted:

- **High: a death on the ward could be passed over and then undone.** If the desk had already recorded a report, ending the stay as died opened nothing and said nothing, and refusing the desk's report then cleared the mark. A stay now cannot be ended as died while a step waits (the whole discharge is refused, and says why). Database test.
- **Medium: the front desk could refuse a death a physician recorded**, putting a patient who died on the ward back on the reminder and recall lists. A death recorded by a physician or a nurse can be refused only by a physician or a nurse. Database test.
- **Medium: visits could be put back after a confirmed death** by giving a portal request a time, or by setting a cancelled visit back to booked, and a booking made at the same moment as a confirmation could slip past it. Booking, confirming a request, putting a visit back and a portal request now take the same lock on the patient as the confirmation, and are refused once the record shows a death. Database test.
- **Medium: the upgrade marked older records with no safeguard, and the screen claimed more than was done.** See the upgrade below.
- **Low:** a death recorded on the ward had no audit entry of its own (it has one, and a confirmation's entry lists the account closed and the visits cancelled); who told the clinic could reach an administrator or travel in the portal's own data (removed from both); the list of steps showed the note and visits of a restricted record (it shows the name and the step only, as does the patient's page); identifiers from the browser were not checked to be text; a ward time of death on a day that does not exist was accepted; staff could still write to the patient through the portal (refused, for a new conversation and a reply).

The next two reads, each of the fixes before it (2 medium and 6 low; then 2 medium and 5 low):

- **Medium: the upgrade could skip a real death in silence**, or close the portal of a patient the record shows alive. It now does one of three things to every older record. A stay ended as died, with nothing after it: marked, portal closed, visits cancelled, one row saying what was closed, so taking it back reopens exactly that. A date of death already on the record, with nothing after it: the same. A record that contradicts itself (ended as died or given a date of death, yet admitted or seen afterwards): nothing is closed, reminders stop, the date moves off the patient onto a step, and a physician or a nurse must confirm or refuse it. Ten kinds of older record are replayed in a database test, twice, to show a second run adds nothing.
- **Medium: one clinician could confirm a death dated before a later ward admission.** A date of death before the patient's latest admission is refused, as one before an attended visit already was: such a step can only be refused and the death recorded again with the right date. Unit and database tests.
- **Medium: a check that could never fire.** A guard against one person holding both accounts read who opened each account; only administrators open accounts and they cannot record a death, so it was removed, and the limit is stated below.
- **Low:** a visit's status is changed only from the status it was read at (a death confirmed in between is not overwritten); a visit booked again is no longer listed as "still cancelled"; the prompt for adding a date says that it closes the portal; the test that replays the upgrade reads the file whatever its line endings.

Left as they are:

- **Two staff accounts held by one person count as two people.** Staff accounts are opened by an administrator under the two-person rule of 1.5.0; nothing here checks further.
- **Any visit status could be set from any other by a direct call** (a held visit marked "did not attend"). Since 1.13.0 a visit takes only the steps the schedule offers and a visit marked done cannot be changed; "Arrived" can still be undone.
- **A report can be recorded again straight after it is refused.** Each attempt is in the audit trail.
- **One person stops reminders alone**, by design: a wrong report costs a missed reminder until a second person refuses it; a wrong confirmation would close a living patient's portal, so that needs two.
- **(Closed in 1.45.3: a step on a death record and its audit entry are one transaction.) The audit entry was written after the change was saved**, as everywhere in the application then: a crash between the two left the step itself (who recorded, who decided, when) but no audit line. Its detail is cut at 500 characters, so a death that cancels more than about fifteen visits lists only the first of them there; the step holds them all.
- **An admission entered for the wrong patient blocked an earlier date of death for good.** Since 1.13.0 it can be withdrawn while nothing is charted in it (fourteenth review).
- **Open prescriptions and laboratory orders stay as written** when a death is confirmed (since 1.13.0 the hand-over, a new sample and anything new are refused), unpaid bills are untouched, and a stay that ended as "died" still reads so after the death is taken back.

### Fourteenth review, version 1.13.0

Two independent reads of the three changes: one of the whole change, one of the fixes made after it. The second found nothing of medium or higher severity and confirmed each fix; its small points are done (a clearer refusal message, two missing tests, the interoperability document) or listed in ROADMAP (a visit booked between a death and its confirmation can still be marked as attended; the collection time of a sample never ticked as collected).

First read: nothing high, three medium, three low. It also checked every place that reads a hospital stay (bed board, chart, bill, printed summary, portal, recall list, nursing, FHIR, the death record) and found each right for a withdrawn stay.

- **Medium: "Book again" could book a visit with nobody.** A cancelled portal request has no clinician and a placeholder time; the new button turned it into a booked visit, past the step that gives a request a clinician and checks for a clash. A visit with no clinician is no longer put back to booked, and the button is not shown for it. Database test.
- **Medium: a nurse could withdraw a stay a physician had discharged**, and the signed summary then showed on no screen. Withdrawing a stay that has ended needs the permission to discharge, and the summary stays on the stay's page. Database test.
- **Medium: a sample drawn before a death could no longer be reported by hand.** Orders not yet ticked as collected were hidden from the bench once the death was confirmed, but the bench enters results on those rows too. They are listed again, with "patient has died: take no new sample"; ticking a new sample is still refused. Database test.
- **Low:** a wrong "Arrived" could not be undone after a confirmed death (arrived can now be cancelled); the HL7 message for a withdrawn stay named the wrong message structure (now `ADT^A11^ADT_A09`); a referral is refused after a confirmed death like the other new orders.

Left as they are:

- **A dose, fluid or bill line added in the instant a stay is being withdrawn can land on it.** The checks and the write are not under one lock with the nursing and billing writes. Listed in ROADMAP.
- **The check after a death is a read before the write**, not under the lock that booking uses: an order placed in the same instant as the confirmation can get through.
- **Not tested:** the refusal for a stay that is on a bill, and the count of doses and handovers (only a fluid entry is exercised).

### Fifteenth review, version 1.13.1

One independent read of the whole change (a visit after the day of death, and the time a sample was taken). Nothing of medium or higher severity. Its low points, all done:

- **A result typed into the chart by hand** had no check against the date of death. It now has the same one, by the day.
- **A blank sample time could be filed as "now" just after a death was confirmed**, because the patient was read without the lock a confirmation takes. The read is now under that lock.
- **A test that would fail if run in the hour after midnight**, a misplaced code comment, and a hint not tied to its field for screen readers.

Left as they are, and listed in ROADMAP: results arriving by HL7, a "sample collected" tick made between a death and its confirmation, and sample times already filed when a date of death is changed. Not tested: the schedule hiding the two buttons (the server's refusal is tested).

### Sixteenth review, version 1.14.0

Two independent security reads: the whole change, then the fixes. Nothing critical or high. Four medium findings in the change, all fixed:

- **A clinician could join any team by booking a visit.** Booking needs no chart, so a physician or nurse could book a visit under their own name (or any visit today), open the chart with no reason asked, and cancel. A visit the reader booked themself no longer counts. Database test.
- **The recall list named medicines and overdue checks of patients outside the reader's teams.** It now shows such a patient as the desk sees them: that a visit is due. Database test.
- **One stated reason was enough to add oneself to the team for good**, or to strike the real team. Names are now added and taken off only by a physician or nurse who is on the team; a reason opens the record for four hours and nothing more. The patient is shown who was added and taken off, by name. Database test.
- **The setting did not reach a Docker installation**, because the compose file lists its variables one by one. Added there and to `.env.example`.

Low points done: the audit row is written before the grant, so a record cannot open without its trace; the browser tests pin the setting off for the usual server.

Left as they are, and listed in ROADMAP:

- **The shared lists** (schedule with visit reasons, the patient inbox and its threads) followed neither care-team access nor a restriction. Closed in 1.15, see the seventeenth review; the deteriorating-patients list is left open on purpose.
- **The attending physician was matched by name.** Stored by account since 1.15. During a stay every nurse is on the team.
- **No screen set the patient's own physician.** Added in 1.15.

A second independent read, of those fixes, found one more medium gap and four low ones, all fixed:

- **Medium: a clinician could confirm a patient's portal request to themself** and so be on the team with no reason asked, because the request was booked by the patient. Whoever confirms a request, or puts a cancelled visit back, is now recorded as having booked it. Database test.
- **Low:** the recall list's order still hinted at when a hidden patient's medicine runs out (hidden rows now sort last); a nurse on the team only for the day could name herself for good (nobody names themself); taking a name off now deletes exactly the row that was found.

Those last fixes were read by nobody independent.

### Seventeenth review, version 1.15.0

One independent security read of the whole change (the inbox, the schedule, the own physician, the attending by account). Nothing critical, high or medium. It confirmed that no other function returns a conversation or a visit reason ungated, that `setOwnPhysician` is the only writer of the own physician, and that the patient's own portal paths are unchanged. Six low points, all fixed:

- the inbox printed the word "null" for a conversation with no triage note;
- the front desk could not record the own physician of a restricted record, and could not give the reason it was asked for (being the own physician never opens a restricted record, so the check protected nothing there);
- a stay admitted with nobody chosen stored no account, so a physician sharing the admitting nurse's name would have matched; whoever admits is now stored, and the audit row names the attending;
- the notes on reminder calls were still readable where the visit reason was hidden;
- the page for a conversation that needs a reason had no link to the chart, and a hidden possible emergency did not say to phone the patient;
- tests were missing for the patient's own conversation with the rule on, for a restricted record with the setting off, and for the desk on a restricted record.

Accepted and written down:

- **The front desk can record any clinician as a patient's own physician**, which puts that clinician on the team. It is audited and the patient sees it, by name.
- **A name sent in words** (not from the form) still makes a stay that is matched by name.
- **Every clinician sees a name and an early-warning score** on the deteriorating-patients list.

Not proven in a browser: the hidden inbox row and the conversation page that asks for the chart. The database tests cover the rule. The fixes were read by nobody independent.

### Eighteenth review, version 1.16.0

One independent security read of the whole change (ward rosters, the change of attending physician, the stay that needs a reason). Nothing critical, high or medium. It confirmed that only the two roster functions write a roster and only the administrator may call them, that the database filter does what is meant, that nobody becomes the attending by their own hand with care-team access on, and that every nursing function asks a nurse who is not the ward's for a reason cleanly. Seven low points:

- two handovers at once could both go through, the second on a stale reading: the write is now conditional on the attending that was read (no test: it needs two requests at the same instant);
- a test meant to prove "a physician's account" was refused for another reason first, and one asserted a clean-up the app never performs: both rewritten, and a roster holding only a closed account is now tested (the ward stays closed to other nurses, and the administrator sees why);
- the browser test showed only adding and removing a name: it now shows a rostered ward closing a stay to another nurse on the bed board and on the stay page;
- the patient's access log had no plain words for two new events;
- a physician who hands over and so leaves the team saw a warning in place of the confirmation: they are now sent back to the wards.

Accepted and written down as a shortcut in the code: a nurse who opened a chart with a reason can move the patient to another ward, also her own, and is then on that ward's team for the stay. Refusing it could stop a move at night; both steps are audited and the patient sees them, and it never gives more than every nurse had before rosters.

Not proven in a browser: the handover form (the test data has one physician account). The fixes were read by nobody independent.

### Nineteenth review, version 1.17.0

One independent security read of the whole change (the nursing care plan), then a second reader on the fixes. Nothing critical. The first read found:

- **High, fixed:** a stay with care plan needs on it could still be withdrawn as "entered for the wrong patient". The needs would then have stayed on the wrong patient's record, impossible to close, and gone out in that patient's own copy of the record. The withdrawal now refuses, as it does for a dose, a fluid entry or a handover, and the button is not offered. Tested.
- **Medium, fixed:** a need left open when the stay ended stayed "active" for good, with a red "review due" on a finished stay. Nothing is due once a stay has ended, and the export calls such a need "revoked" with the stay's end as its end; a need dropped before its aim was met is "revoked" too, not "completed". Tested.
- **Low, fixed:** two people adding the same need in the same instant could both get through, and so could a need added as the stay ended: the stay is now locked while its plan is read and written. The nurse's words reach the handover draft on one line, cut to 500 characters, eight needs at most. Only three reviews could be read anywhere: the rest are now one click away (the newest 50, marked as a shortcut). The note field named no need to a screen reader. "Looked at every shift" read as if it had been done.
- **Low, accepted:** closing a need has no confirmation and no reopening; the choice says "close", and a need closed by mistake is written again.
- **Found beside the change, fixed:** in the handover draft the medicines-round and fluid facts used the same labels as the chart's medicine list and a liver score, so a sentence citing one could be checked against the other.

Confirmed sound: both writes check the permission, the restricted-record and care-team rule, and that the stay is open, and leave an audit entry with no free text in it; the bed board gains a count only; an administrator, the front desk and the patient cannot write to a plan.

The second reader approved the fixes: nothing of medium or higher severity, four low points, all fixed. A need could still land on a stay in the instant it was being withdrawn, and a review could be written in the instant a stay ended: withdrawing and reviewing now hold the stay as adding does. The handover draft's line about a need was cut from the end, where "worse" and "review overdue" sat: how the need stands now comes first. Two people adding the same need at once had no test: it has one.

No test: what the handover draft is given about the plan (it needs a running model); a review or a withdrawal racing a write (they need two requests at the same instant). These last fixes were read by nobody independent.

### Twentieth review, version 1.18.0

One independent security read of the whole change (operating theatre lists), then a second reader on the fixes. Nothing critical or high. No way was found to read or change an operation without the permission and the chart check. Five medium points, all fixed and tested unless said otherwise:

- A finished operation still held its planned time, so a patient who had to go back to theatre could not be booked. One that is signed out now gives its time back.
- The green "Recorded." of one pause stayed on screen under the next pause, where it read as that pause being done. The form is reset at each pause (seen in the browser test's screenshot, not tested).
- Operations called off by a confirmed death were reported nowhere and stayed gone if the death was taken back. The count is now in the audit entry and on the list of decided death records, which also says, after a correction, that they are to be booked again. They are not put back automatically.
- A death one person had reported and nobody had confirmed blocked booking and sign in, with a message pointing at a step that was itself refused. Only a confirmed death stops them now, as for a visit.
- An operation that ran past midnight dropped off the day's list, and the side was not prominent at the pause. Today's list keeps anything not signed out; the pause box repeats patient, operation and side.

Low points fixed: the booking of an archived record no longer holds a theatre; ids from the browser are checked; a sign in checks the day against what is in the database at that moment; two people signing the same patient in at once get the right message; a time out is refused after a confirmed death; the sign in is not offered on a future day; long text wraps on a phone.

The second reader found the fixes correct in the server code and raised three points, all fixed: the "operations called off" count was only in a message that vanishes with its button, so it is now on the list of decided death records and in the confirmation question (seen in no browser; the database test reads the list); one new test proved nothing and was rewritten to fail without its rule; an operation booked on a past day that never started was on no current list and held its theatre for good, so today's list now carries it. These last fixes were read by nobody independent.

Accepted and written down: with care-team access on, the surgeon and the theatre team are outside a patient's team unless tied another way, so each row is veiled and needs a reason; the surgeon is not held across theatres (a shortcut in the code); the tests fix "today" once and can fail in the few seconds around midnight.

### Twenty-first review, version 1.19.0

One independent security read of the whole change (the operation note; the surgeon and theatre nurses on the care team), then a second reader on the fixes. Nothing critical or high. The first reader found no way to read a note's text without the permission and the chart check, and no way to change a signed note. One medium point and six low ones:

- **Medium, fixed and tested.** The note form sends every field, so a physician with an older copy of the form open could wipe, or sign over, a draft a colleague had saved since. The form now says which copy it was filled from, and a save from an older copy is refused with what was typed left on the screen.
- Low, fixed: Enter in a one-line field pressed "Sign note" (the draft button now comes first); a note could be signed while the operation was under way (signing now waits for the sign out); the care-team ties had no end (now 30 days for the surgeon and 2 days for the nurses of an operation left open); the surgeon's reminder capped silently at 20 (it now gives the full count); one test asserted nothing and three rules had no test.
- The second reader approved the fixes and raised four low points, all fixed: the stale-copy check could be slipped past when the same person did something else on the chart between a colleague's save and their own (the form now keeps the copy it holds itself, and a save returns the new one); the nurses lost the patient at the sign out and not at the end of the day; a surgeon signing in an operation booked more than 30 days earlier was off the team during it; no test saved twice from one form. Forms now also submit by POST, so a click before the page is ready cannot put what was typed in the address bar. These last fixes were read by nobody independent.
- Accepted and written down: whoever books an operation can name any physician as surgeon, which puts that physician on the team (as booking a visit does; it is audited and the patient sees it); every nurse is on the team on the day of an operation, there being no theatre roster; operations finished before 1.19 show as owing a note.

### Twenty-second review, version 1.20.0

One independent security read of the whole change (the anaesthetic record; the printed sheet of an operation's signed papers), then a second reader on the fixes. Nothing critical or high. The first reader found no way to read a record's text, a draft or the printed sheet without the permission and the chart check, no way to change a signed record, and no draft in the print or the export. One medium point and seven low ones:

- **Medium, fixed and tested.** An operation can be called off after the sign in, when an anaesthetic may already have been given. The record was then hidden from everyone, could not be saved or signed, and was neither printed nor exported, so drugs a patient had received were in the database where no clinician could see them. The record now stays on the chart of such an operation, can be finished and signed, is printed with why the operation was called off, and is exported with the operation as not done.
- Low, fixed: a time years before the operation was accepted (a time more than a day before the sign in is now refused); "Emergency" could be ticked with no class and was then shown nowhere (now refused); "Anaesthesia given" was pre-chosen from the booking, so a change of plan could be signed as the plan (now chosen each time, with the booking shown beside it); the export left out the start and end; a person without the theatre permission who opened a printed sheet's address got the error page (now "not found"); three tests were weaker than they read.
- The second reader approved the fixes and raised three low points, all fixed: the chart told the writer a called-off operation was "still under way" above the button that signs its record; with care-team access on, calling an operation off ended the surgeon's and the nurses' tie at once, so they gave a reason to open the chart of a patient who had just had an anaesthetic (an operation called off after the sign in now counts like one that finished); and the screen half of the medium fix had no browser test (it has one now). It confirmed that nothing can unset a sign in, so a record cannot be signed while the patient is in theatre, and that an operation called off before the sign in gets no record, print or export.
- Accepted and written down: with care-team access on, the anaesthetist is on no team by the operation alone, because the booking names no anaesthetist, and so gives a reason to open the chart (a roadmap item); a server set to another time zone than its users shifts the times typed into the record, as it does for appointments (the documented shortcut).

### Twenty-third review, version 1.21.0

One independent security read of the whole change (the anaesthetist of an operation: naming, the clash rule, the reminder, the care-team tie), then a second reader on the fixes. Nothing critical or high. The reader looked for any way a physician could get the care-team tie by their own action and found none: who named the anaesthetist is written by the server, and naming oneself, at the booking or later, gives no tie. Two medium points and seven low ones:

- **Medium, fixed and tested.** Naming someone on an operation already under way compared planned hours, so a person free now could be refused for good (an operation under way cannot be moved), and a person operating next door could be named. For an operation under way the question is now who is in theatre at this moment.
- **Medium, fixed and tested.** The audit entry of a naming gave only the new name, so after a name was changed or cleared nothing said who had been named before, and that person's openings of the chart were unexplained. The entry now says who was named and who before, and a booking says whom it named.
- Low, fixed: a naming and a move of the same operation at the same instant could each pass against the other's old value (a naming now holds the patient row, as a move does, and reads the operation again inside it); a colleague could not confirm someone who had named themself; a booking up to a year ahead put its anaesthetist on the team at once (now from 30 days before); a local case with someone named was reminded for ever; a name whose account had been closed could be cleared by accident from the list; one test could fail by the clock late in the evening; four gaps in the tests.
- The second reader approved the fixes and raised four low points, all handled: the new patient lock in a naming could deadlock with the first save of a note or record, which holds the operation and then needs the patient (the naming now takes a lock that does not block that; nothing would have been lost, one of the two would have seen an error); a colleague confirming someone who had named themself left an audit entry that did not say so (it does now); for an operation under way the planned check is gone and the sign in checks the patient, not the people, so someone booked into an operation that starts before this one ends can be named on it (marked as a shortcut and on the roadmap); tests for a closed account and a tighter one for the under-way case, added. It confirmed that only the server writes who named the anaesthetist and always as the person acting, so no race or forged request turns a self-naming into a colleague's.
- Accepted and written down: whoever may open the chart can name any physician as anaesthetist, which puts that physician on the team (as booking with a surgeon does; it is audited with both names and the patient sees it); the named anaesthetist, like the surgeon, can move a booked operation and so the days their tie covers; two namings of one person made in the same instant can both pass (the surgeon's shortcut); an operation left signed in keeps its people from being named on another under way.

### Twenty-fourth review, version 1.22.0

One independent security read of the whole change (the theatre count sheet, implants, the implant register), then a second reader on the fixes. Nothing critical. Both readers worked from the code; neither ran it.

- **High, fixed and tested.** The implant register listed a record closed to the reader (restricted, or outside the care team) for any two characters of its lot or serial number, with the maker, lot, serial number and expiry shown, and left nothing in that patient's trail. A closed record is now found only by its whole lot or serial number of four characters or more, as a recall notice gives it; it shows who and when, with the kind of implant, the maker, the site and the expiry hidden; and each such finding is written in the patient's own access history.
- **High, fixed and tested.** Striking out a count after the closing count could turn "does not agree" into "agrees" (an addition struck out, or the first count entered again to match) or make the sheet vanish (everything struck out), and the ordinary sign out then passed. A closing count now stands only if it was taken after the first count, the last addition and the last strike-out, and a sheet on which a closing count was ever taken cannot be emptied: the team counts again.
- Medium, fixed and tested: the check that a serial number is used once read `_` and `%` as wildcards, was not safe against two saves at the same moment, and counted implants in archived records; a blank count box was read as zero; four tests would have passed with their rule broken (chart access on the four writers, the list's veil, the closed register row, the wildcard case).
- Low, fixed: a count was stamped before its lock was taken; 31 February was stored as 3 March; the register cut its results before dropping closed records; archived records were silently left out of a recall search (they are now counted); an expiry date could show a day early west of UTC; the second counter could be the person signed in.
- The second reader approved after two changes, both made: the wildcard test was reordered so that it fails without the escape, and a nurse left with no first count after a strike-out is now told to enter it again. Its low points were also handled: striking out a closing count that a later one had already replaced no longer reopens an agreeing sheet; entries are stamped after everything already on the sheet, whatever the clock did; a test saves one sticker twice at once.
- Accepted and written down: the second counter is a typed name, so "two people" rests on the person signed in; whoever may open a chart can record or withdraw an implant on it (audited, and the patient sees it); counts written on the wrong patient's sheet with a closing count among them are cleared only by counting again (a shortcut); a search of the register by maker or kind is written to the audit log once, not in each patient's trail, as with the other lists.
- Not read by anyone independent: the changes made after the second reader.

### Twenty-fifth review, version 1.23.0

One independent security read of the whole change (the patient's implant card: the clinic's printed card and the patient's own on the portal), then a second reader on the fixes. Nothing critical or high, and no way was found for anyone to read implants they should not. Both readers worked from the code; neither ran it.

- Found sound: the permission is checked first, then chart access, then the read, so a closed record answers the same with or without an implant; the patient's own card goes through `ownPatientId()`; staff are turned away from the portal page and patients from the clinic's; withdrawn implants and other patients' are left out; an archived record has no card; who entered an implant and its expiry are not on the card; both reads are audited with the patient, and the clinic's is named in the patient's access history.
- **Medium, fixed.** The card read as a complete list of a patient's implants, and tells the patient to show it before a scan. It now says on its face, and on the portal, that only implants placed and recorded at this clinic are listed, and to tell of any other.
- **Medium, fixed with a test.** No test pinned the order of checks: had the "no implant" answer been moved ahead of chart access, a closed record would have told a reader whether it holds an implant, and every test would have passed. A restricted record with no implant is now tested to answer as closed.
- Low, fixed: the portal showed an implant while its operation was still under way (it now waits for the sign out, like the rest of the portal); the access check's label claimed more than it checks; the empty portal page had no heading; the card now carries the date of birth, since it is carried for years.
- The second reader approved after one change, which was made: with the portal waiting for the sign out, a patient whose operation was never signed out could hold the clinic's printed card and read "No implant is recorded for you" on the portal. The page now says an implant appears once the operation is signed out and to ask the clinic. Its low points were also handled: the date of birth prints the stored day whatever the server's clock; the tests now assert the clinic's card during an operation and the exact implants left after a withdrawal.
- Accepted and written down: "placed on" follows the server's clock, as every date in the application does; a closed record reached by its address shows the general error page, as the printed operation sheet does; a "no implant" answer to staff is not audited (the reader already has the chart); the access check cannot prove the theatre permission on demo data that holds no implant (the database test does).
- Not read by anyone independent: the changes made after the second reader.

### Twenty-sixth review, version 1.24.0

One independent read of the whole change (reading an implant's barcode; the stored device identifier), for correctness as much as security, then a second reader on the fixes. No security hole was found. Both readers ran the pure reader on barcode text; neither ran the application, and nobody had a scanner.

- Found sound: the server checks the device identifier itself; a device identifier does not find a record closed to the reader and is not shown of one found by its lot; the card and portal stay gated; the new column is a nullable addition; identifiers are looked up in an order that cannot confuse one for another; the check digit, the century rule and "day 00" follow GS1.
- **High, fixed and tested.** With a scanner that drops its separators, a lot or serial number could be read too long, with another part joined to it, and no warning: a wrong lot in the register. A lot or serial number that runs to the end of a barcode with no separator between any two parts is now always given with a line to check where it ends, and is left empty, to be typed, when a date or the other of the two may be inside it.
- **High, found by the second reader in that fix, fixed and tested.** One stray separator anywhere, even at the very start, switched the guard off. Only a separator between two parts now counts as the scanner passing them on, and what may be joined to the last part is pointed out even then.
- Medium, fixed: each scan overwrote all four boxes, so a label's second barcode erased the first (a scan now fills only what it holds; a different device identifier clears the last pack); a failed scan stayed in the box and the next was joined to it; a scanner aimed at the Lot or Serial box saved the raw barcode as the lot (Enter in a box of this form no longer saves, and the server refuses a lot that is a whole barcode); the device identifier box cut a mis-aimed barcode to 14 characters, which pass the check one time in ten (it no longer cuts); a part the reader did not know dropped everything after it and was reported as "not in it" (it is passed over where separators mark its end, more parts are known, and "not read" is said as such); one browser assertion could not fail.
- Low, fixed: the separator key was also caught with Alt, which is how some keyboards type "]"; the separator as some scanners type it; characters no barcode holds; two different device identifiers, lots, serial numbers or expiry dates in one scan; a device identifier of all zeros; an empty lot; the same pack saved twice under two spellings of the maker; the message left on screen after a save; wording.
- Accepted and written down: with a scanner that drops separators about one numeric lot in twenty is left to be typed although nothing was wrong (the price of not guessing); a lot of 16 or more digits that happens to begin like a barcode is refused; two packs of the same model scanned one after the other without saving keep the first one's serial number if the second barcode has none; HIBC and ICCBBA barcodes are not read.
- Not checked by anyone: a real scanner. How a given scanner sends the separator, the keyboard layout and Caps Lock were imitated or reasoned. The steps a clinic should run on its own scanner are in the changelog.
- Not read by anyone independent: the changes made after the second reader.

### Twenty-seventh review, version 1.25.0

One independent security read of the whole change (the patient's coming operation on the portal), then a second reader on the fixes. Neither ran the tests or a browser. Nothing critical or high.

- Found sound: only the patient reaches these rows (the same gate as the rest of the portal; staff and unlinked accounts are refused, an archived record gives nothing); the function is not a server action; the selected fields leave out the theatre note, the reason for calling off and who booked or cancelled, and a test pins the list of fields; midnight follows the same clinic clock as the theatre list; operations under way, finished, or called off after the sign in are left out; one audit row per look, with the patient.
- **Medium, fixed and tested.** A booking mistake is corrected by cancelling and booking again, and the patient then read the mistaken one (another patient's operation, or their own with the wrong side) as "called off" for as long as its planned day lay ahead. A cancellation can now be marked "booked by mistake" and is then not shown.
- **Medium, fixed.** The planned start in theatre looked like an appointment time, and a patient could arrive at it, late and not fasted. The line now says "Planned start in theatre", and a sentence above the list says it is not when to arrive.
- **Medium, found by the second reader in that fix, fixed and tested.** Staff could not see the new tick afterwards, so a tick on a real cancellation would silently hide it from the patient. The theatre list and the chart now say "booked by mistake, not shown to the patient".
- Low, fixed: the tick was offered after the sign in, where it means nothing (now hidden and not stored); the patient's access history showed a booking and a cancellation of an operation they never saw, unexplained (it now says "booked by mistake", fixed words only); a called-off row led with "Planned start"; "planned anaesthesia: none"; the staff hint did not name everything the patient reads; no test for an archived record; no browser step for a called-off or mistaken booking.
- Accepted and written down: the tick cannot be changed after the cancellation; the words staff type as the operation's name are read by the patient, or by a parent or carer holding the login (staff are told beside the box); an operation left booked on a past day vanishes from the patient's list at midnight; after a wrongly recorded death is withdrawn, "called off on" shows the day the death was recorded.
- Not read by anyone independent: the changes made after the second reader.

### Twenty-eighth review, version 1.26.0

One independent security read of the whole change (a finished operation on the patient's bill), then a second reader on the fixes. Neither ran the tests or a browser. Nothing critical or high.

- Found sound: nothing is billed twice through two drafts, a removed line or a changed price (the reference of what was billed is unique, and the amount comes from the record); only a signed-out operation is offered; the anaesthesia kind comes from a checked list and a signed record always has one; the device identifier fits the price code; cancelling an invoice frees what was on it; the existing suggestions, the printed bill and the portal's bills are unchanged.
- **Medium, fixed and tested.** A mistyped implant is corrected by withdrawing it and recording it again, and the new record was offered for billing while the old one stood on a paid bill. While a withdrawn implant is on a bill, the operation's other implants are not offered, and the bill says which invoice and what to do.
- **Medium, fixed and tested.** Anaesthesia was billed as planned at discharge, and nothing corrected it when the anaesthetist later signed that something else was given. Anaesthesia an anaesthetist gives, or any for which a record has been begun, now waits for the signature.
- **Medium, fixed and tested.** A price code stopped at 30 characters, too short for many operations' names, with no message saying so. It is now 80, and the code that priced a suggestion is shown.
- **Medium, fixed and tested.** A service with no price stayed on the list after the desk typed a line for it, and could be typed onto a second bill. It is now added from the list with a typed price, once.
- **Medium, fixed and tested.** The desk read the operation's name, the anaesthesia and the implants of a restricted record, which clinicians outside the team cannot. Of a restricted record these lines are now general ("Operation", "Anaesthesia", "Implant"), with a general price code.
- Medium, found by the second reader in those fixes, fixed: the two notes about a withdrawn implant on the same draft contradicted each other and could lead a clerk to the double charge (the note now names the invoice and says what to do for a draft and for an issued bill); a typed price is per unit, and the box did not say so for a five-day stay; a record begun on a planned local was ignored; no test that a typed price cannot replace a list price.
- Low, fixed: the date on these lines followed the server's clock and the planned start (now the clinic's clock and the sign out); a name in another script gave the code `OT-`; a zero price gave a raw message and a very large one a database error; the same label on every price box; the trail did not say a price was typed.
- Accepted and written down: after a credit note the withdrawn line stays on its issued bill, so the corrected implant stays "not offered" and is typed by hand, and if that bill is later cancelled it could be offered as well; a restricted record's tests, scans and medicines are still named on its bill, as before this change, and lines added before the record was restricted keep their names; a price by an operation's name tells whoever reads the price list which operation a restricted bill was for; an anaesthetic record nobody signs keeps the anaesthesia off the list.
- Not read by anyone independent: the changes made after the second reader.

### Twenty-ninth review, version 1.26.1

One independent security read of the whole change (a restricted record's tests, scans, stays and medicines worded generally on its bill), then a second reader on the fixes. Neither ran the tests or a browser. Nothing critical or high.

- Found sound: nothing the desk is given by the invoice, its list, an error, the audit detail or a "not offered" note names the service; the keys, ids and action arguments on the page use the handle (a test's place in its order), not the stored reference with the test's name; nothing can be billed twice, because the stored reference is unchanged and unique, the tests of an order are never changed, and switching the restriction between loading the page and clicking changes only the wording; the patient's own bill pages show the patient their own lines.
- **Medium, fixed and tested.** The printed bill's server function returned whole invoice lines to the desk, with the stored reference that can name a test. It did not reach the browser, but it was the same exposure the invoice page was trimmed for. It now returns only what is printed.
- Low, fixed: the hint left out operations, anaesthesia and implants and claimed more than is true of lines already on a bill; the general price code was shown beside a specific price (it is hidden for a restricted record); the medicine line used the UTC day; the browser test could leave the record restricted when a step failed, and the database test left a price and its records behind and overwrote a demonstration price.
- Found by the second reader, done: an unpriced service of a restricted record gave the desk no way to price it (the page now says to ask the patient's doctor); the hint's wording; a browser step that would also have passed on an unpriced row; a time limit so a failing step leaves time to lift the restriction.
- Accepted and written down: lines put on a bill before the record was restricted keep their wording; a line the desk types or chooses from the price list is printed as entered; the amount can hint at the service to someone who knows the price list; the line keeps the general price code beside the specific price (a shortcut); the medicine line's local date has no test.
- Not read by anyone independent: the changes made after the second reader.

### Thirtieth review, version 1.27.0

One independent security read of the whole change (a list of patients with finished services not yet billed), then a second reader on the fixes. Neither ran the tests or a browser. Nothing critical or high.

- Found sound: the split of the per-patient reader changed nothing on a patient's own bill (filters, wording for a restricted record, the stored references, what is offered, priced and held back); only the billing desk holds the permission, and it is checked first; the page and its payload carry a name, a record number, counts, an amount, a date, a draft's number and the patient's id, as the Billing page already did, and nothing about what a service was; no list given to the database can pass its limit.
- **Medium, fixed.** A line typed by hand or chosen from the price list carries no link to its service, so that service stays on the list with an amount and a "Start invoice" button, which invites charging it twice. The page now says so, and each row links to that patient's invoices.
- **Medium, fixed and tested.** With the longest waiting first and only the first 100 shown, services that are never billed would sit on top and hide newer patients. The list is now read in parts.
- **Medium, found by the second reader, fixed and tested.** The page told the desk to look at the patient's invoices, but no screen showed one patient's invoices. The invoice list can now be asked for one patient.
- **Medium, found by the second reader, fixed and tested.** A stay was counted from its admission, so one that began over six months ago was never offered, on the list or the bill. It now counts from the day the patient left.
- Low, fixed: no test proved the quantity in the amount; naming no patient could have meant every patient (unreachable, now refused); the audit entry said nothing of how much was read; a stay with no discharge time would have broken the page; each service searched the whole price list; wording.
- Accepted and written down: a service never to be billed stays until it is six months old; the list reads six months of services on each view (a shortcut); no test proves that a page stops at 100 patients; laboratory and imaging lines on a bill use the UTC day while the list uses the clinic's.
- Not read by anyone independent: the changes made after the second reader.

### Thirty-first review, version 1.28.0

One independent security read of the whole change (a service marked as not to be billed, with a reason), then a second reader on the fixes. Neither ran the tests or a browser.

- Found sound: only the billing desk holds the permission, and it is checked first; the patient comes from the draft bill, so another patient's service is refused; only the reference the page was handed is accepted, never the stored one that names a test; services that are on a bill, held back or already marked are refused; the list of marked services gives a restricted record's services the same general wording, and the list across every patient carries the patient, an amount, the reason and who decided, never what; the patient's own access history shows the two steps without the reason; the new table only adds, and nothing deletes a patient outright.
- **High, fixed and tested.** The invoice id came back from the page unchecked. A hand-crafted request could pass a database filter in its place: the mark was saved, and the audit entry then failed because its record id was not text, leaving a mark with no trace. Ids are now checked as text before anything is read.
- **High, found by the second reader, already on `main` before this release, fixed and tested.** The same weakness in the functions that cancel and issue an invoice (and take a payment, give a credit or refund, remove a line, retire a price): a made-up id could have cancelled every unpaid invoice and made every billed service billable again, or issued every draft, in one step with no audit entry. It needed a signed-in billing clerk (or, for prices, an administrator). Every billing function now refuses an id that is not text, with a test for each.
- **Medium, fixed and tested.** An administrator could not tie a mark to a bill, and marks appeared in no list or total. The audit entry now names the bill, and the "Not yet billed" page lists every mark among the services of six months with its amount.
- **Medium, fixed and tested.** The audit entries for marking and for taking back named different records. Both now name the mark.
- Low, fixed: an archived patient's bill could be marked from; a service could be added to a bill and marked in the same instant (the two steps now take turns per patient, with a test of six rounds); the button "Bill it after all" did not bill; identical names for screen readers; wording on both pages; tests that passed with their fix removed.
- Accepted and written down: the reason is free text and may name the service to the administrator (the form asks not to); taking a mark back deletes the row, the audit entries remain; a service with no price shows no amount; a mark is made from a draft bill only; the amount on the list is at today's prices.
- Not read by anyone independent: the changes made after the second reader. Not done: the other server modules were not read for ids that are not text (see below), and the two-desks test was not run with the lock removed.

### Thirty-second review, version 1.28.1

An independent read of every server module for one weakness, then an independent security read of the fix. Neither ran the tests; the weakness itself was shown in a browser against the running app.

- **The weakness (high; already present before 1.28, closed in billing in 1.28.0 and everywhere in 1.28.1).** A server action's arguments arrive as the browser sent them. With an object such as `{"not": ""}` in an id's place, the database read a filter and the action applied to every matching record; with no id at all, the filter was dropped with the same effect. The audit entry then failed because its record id was not text, so nothing was recorded and the page said nothing was saved. It needed a signed-in account holding the action's permission.
- **Shown.** A nurse's altered request for one bed took all six free beds out of service. The same browser test now finds no bed changed.
- **What was reachable (21 of 105 functions outside billing; found by reading the code, only the bed case was tried).** Many records at once: a report saved or signed on every scan awaiting one; every stay with nothing charted withdrawn; every record restricted or unrestricted; every patient's own physician set or cleared; every draft purchase order sent; every free bed's status; all of a patient's own visits cancelled; all of one's own AI ratings. One record the user did not name: a discharge, a change of attending physician, images added to another study, a fluid entry, a care need or a handover on another stay. One read: prescribing alerts naming another patient's allergies and medicines, past a restriction.
- **The fix.** `refused()` in `src/lib/bound.ts` is the first thing each of the 119 actions that take an id or a switch does: text of 1 to 200 characters or a boolean, or the request is refused. A unit test reads the actions file and fails if an action does not apply it to every such argument, if a second file of server actions exists, or if the check is replaced. The six functions in which a made-up id meant every record parse it themselves as well.
- Found sound by the security read: all 141 actions accounted for; the previous-state argument is never read; every form field goes through a typed schema before it reaches a query; a form that is not a form fails before any write; missing arguments are refused and extra ones ignored; no legitimate caller is refused; the machine interfaces read no JSON; sign-in parses its input; there is no unsafe raw SQL.
- Low, fixed: the coverage test saw one file only and missed two declaration shapes; the documents still said the modules were unread.
- Accepted and written down: the other server functions trust their caller (see known limits); a repeated search word in an address shows an error page to whoever typed it. Both closed in 1.28.2 (thirty-third review).
- Not read by anyone independent: the second check inside the six functions and the stricter coverage test. Not done: an altered request for each of the other 118 actions.

### Thirty-third review, version 1.28.2

An independent security read of the whole change, then a second reader on the fixes. Neither ran the tests; the reviewers replayed the tests' own patterns on made-up functions and on the real ones.

- **What changed.** Each of the 134 remaining exported functions in `src/server` that take an id or a true/false switch calls `mustBeIds` / `mustBeFlags` (`src/lib/bound.ts`) straight after its permission check, or first where it has none of its own. Every page reads `searchParams` through `address()`, which keeps the first of a repeated word, and its page number through `wholePage()`.
- **Shown before the fix.** Against the 1.28.1 build, `?q=a&q=b` gave an error page on the patient list, billing and the medicine names; the same twelve addresses now open.
- **Found sound by the first read:** no path by which a made-up id or switch reaches a server function today (every action argument passes `refused()`, address parts are single pieces of text, sign-in parses its input); no check placed after a database read; no caller that legitimately passes an empty, over-long or missing id; `address()` gives a fresh plain object, so `?constructor=x` and `?__proto__=a` do nothing; no function was given the wrong check by the automatic edit. Where a function has no permission check of its own first, a person without permission who also sends a malformed id is told "not understood" instead of "forbidden": nothing is read, and nothing leaks.
- **Medium, fixed:** the test meant to keep every function checked could be satisfied by a check in a comment, in a closure that never runs, on `actor.id`, on `String(id)` or after another statement, and never looked at an id typed loosely. It now accepts only whole-line checks straight after the permission check, refuses loosely typed ids, optional ids (one named exception) and local stand-ins, and requires every other export to be one of 15 named helpers or a plain value. Each tightening was shown to fail on a made-up case.
- **Low, fixed:** text that cannot be an id gave an error page instead of "not found" (now 404 for such text, 400 for anything that is not text; one invoice page had done this since 1.28.1); `?page=1.3` and `?page=1e30` gave an error page on three lists and could have made the screen name a page it was not showing; the page test missed a renamed argument, a local stand-in and components; a new access-check line looked for a word that the page's own data always echoes.
- **Accepted and written down:** the function test asks only about arguments named as ids and switches (see known limits); billing and six older functions keep their own 1.28.1 check; a list stops at page 10,000.
- Not read by anyone independent: the changes made after the second reader (the page-number helper, the invoice loader's extra line, the last tightening of the tests). Not done: a made-up request sent to a running server for the newly checked functions.


### Thirty-fourth review, version 1.29.0

An independent security read of the first commit, then a second reader on the fixes. Neither ran the tests.

- **What changed.** `setPreparation` in `src/server/theatre.ts` writes, changes or clears free text on a booked operation (permission `theatre:manage`, chart access checked, ids checked, audit without the words). The patient reads it through `ownComingOperations`. Five columns on the operation hold the words, when and by whom, and the start and theatre they were written for.
- **Found sound by the first read:** who may write and who may read; no other reader of an operation gives the words out (record export, billing, implant card, printed sheet); React text only, no injection.
- **High, fixed:** the form sent which copy it was filled from but not which time it had shown, so a page opened before a move could save instructions for the new time unseen and clear the warning. The form now carries the planned start and theatre (`plannedAs`), and a save that differs is refused with status 409.
- **Medium, fixed:** the form's token followed refreshes of the page while the typed text did not, so a colleague's newer words could be overwritten after any other save on the chart. The box, its copy and the time it showed are now fixed together in the form (`src/components/chart/preparation-form.tsx`).
- **Second reader, medium, fixed:** a move to another theatre erased the time the words were written for and could not be undone by moving back; the theatre is now its own column. The save's write did not hold the theatre, so it could pass a colleague's theatre-only move in the same instant; it does now, and a test holds such a move open to prove it.
- **Low, fixed:** two of the fields stayed on a row the reader may not open; a missing field meant "remove"; invisible and order-forcing characters; wording that read as advice from the system about eating and drinking.
- **Known limits.** The words are free text nobody checks. A colleague's save under an open box is shown by a note that has no browser test. No message is sent to the patient. A change of planned length is not flagged.
- Not read by anyone independent: the changes made after the second reader.

### Thirty-fifth review, version 1.30.0

Three independent reads: a security read of the first commit, a second reader on the fixes, a third on the second fixes. None ran the tests.

- **What changed.** `preparationSheet` in `src/server/theatre.ts` (permission `theatre:read`, held by nurses and physicians) returns one booked operation's instructions for printing and stamps `Operation.preparationPrintedAt` the first time. It answers 404 when nothing is written or the operation is no longer to come, and 409 when the words were written for another time or theatre. `settlePaper` (permission `theatre:manage`) is the only thing that clears the note that a paper is out of date. `paperOld` and `stampPast` in `src/lib/theatre.ts` hold the rule.
- **Found sound by the first read:** who may open the sheet; a restricted record answers 423 before anything about the instructions, so the status tells nothing; the booking remark and the reason for calling off are not selected; rows a reader may not open carry no stamp; React text only; a repeated `?lang=` is handled.
- **High, fixed (first read):** the page is a GET that wrote the stamp, so any opening, a reload or a change of language cleared the out-of-date note for everyone. A stamp once written is now kept on every opening.
- **High, fixed (second read):** "the patient has the new sheet" could be pressed on the chart after a colleague changed the words again, clearing the note while the patient held the earlier words. The button is now on the sheet and carries that sheet's words stamp and plan; a difference is refused with 409.
- **Medium, fixed:** a sheet made between a save's reading and its write left a wrong paper unflagged (the save's write now holds the stamp); calling off hid that a paper was out (a reminder in the cancel form and on the row); a sheet handed over after a colleague said "told" was refused and went untracked (now accepted and stamped).
- **Low, fixed:** the language links of this page are no longer prefetched; the two stamps are strictly ordered, and each save is stamped after the last; wording; test steps that proved nothing.
- **Known limits.** The page writes on a GET: once, the first stamp, guarded. The system knows a sheet was opened, not that it was handed over. A restricted record shows the general error page here, as on the other printed theatre papers. The refusal of the sheet's button has a database test and no browser test.
- Not read by anyone independent: the changes made after the third reader.

### Thirty-sixth review, version 1.31.0

Two independent reads: a security read of the first commit, then a second reader on the fixes. Neither ran the tests.

- **What changed.** A permission `theatre:paper` (physician, nurse, front desk) now gates `preparationSheet` and `settlePaper` in `src/server/theatre.ts`, and a new `papersOf`, which gives the front desk a patient's sheets by planned start and theatre. `settlePaper` accepts "told" for an operation called off with a paper out. This widens what the front desk reads: on the sheet, the name of a coming operation, its surgeon and the instructions, for records that are not restricted. Each opening is audited and shown to the patient.
- **Found sound by the first read:** the permission gates only those three functions; administrator, pharmacist, laboratory, medical assistant and patient gain nothing; `closedRecords` is the right check for the desk, which cannot state a reason, and the function returns before its query and its audit row, so a restricted record gives no signal; "sheet" is refused on a called-off operation and both answers on one in theatre or done.
- **Medium, fixed:** the code and a test said the desk never sees what is being done, untrue of the sheet; the words are corrected and the desk's page says what the sheet shows and that opening it is recorded. After a confirmed death the desk was still asked to tell the patient; the confirmation now clears the mark.
- **Medium, fixed (second read):** a booked operation whose day had passed stayed on the desk's list with a hint that was untrue. It is no longer listed, and no sheet is made for it.
- **Low, fixed:** the sheet's address told the desk a restricted record from an unknown operation (an error page against "not found"); it answers "not found" for both. A refusal page offered the desk links it cannot open. A paper was chased without limit; a called-off one is now listed for a month.
- **Known limits.** Opening the sheet counts as a paper out, also for a look. A death taken back does not restore the mark; the person confirming is told in words (marked `// shortcut:` in `src/server/deaths.ts`).
- Not read by anyone independent: the changes made after the second reader.

### Thirty-seventh review, version 1.32.0

Two independent reads: a security read of the first commit, then a second reader on the fixes. Neither ran the tests.

- **What changed.** `Operation.preparationHanded` says that staff said the patient has the sheet (`settlePaper` "sheet"). Opening a sheet still stamps `preparationPrintedAt`, which now means "opened". A new answer "none" clears the stamp of a sheet that was only opened. `openersOf` reads who opened a sheet from the audit trail.
- **High, fixed.** "None" answered for every opening, while the note named only the time of the first. A nurse who had only looked could truthfully clear a note under a sheet a colleague had handed over without saying so. Now the note names everyone who opened the sheet since the note was last answered, the confirmation names them again, and the answer carries the number of the last opening its page showed.
- **Medium, fixed.** "None" was accepted for a sheet that was not out of date, which no screen offers; it is now accepted only for an out-of-date sheet or an operation called off. After the upgrade, hand-overs said before 1.32 read as "opened"; the migration now keeps them, and a database test runs its statement.
- **Medium, fixed (second read).** The answer was first bound to the openers' names: a re-opening by someone already named, or by a namesake, passed, and names beyond 200 characters could not be sent. It is now bound to the number of the last opening; names are for reading only.
- **Found sound:** every other combination of status, answer and state; the guarded writes (`preparationHanded` is in `settlePaper`'s guard; a flag without a stamp cannot arise); no new exposure (names reach only staff who may open that sheet; closed rows are blank; the portal does not carry them); the audit detail for each answer, free of the instructions' words.
- **Known limits.** A mistaken "The patient has this sheet" cannot be taken back while that sheet is current. An opening in the instant between the check and the write of "none" is not seen, and who opened a sheet depends on the audit trail (both marked `// shortcut:`). A death taken back does not restore a hand-over that was said.
- Not read by anyone independent: the changes made after the second reader.

### Thirty-eighth review, version 1.33.0

Two independent reads: a security read of the first commit, then a second reader on the fixes. Neither ran the tests.

- **What changed.** `preparationSheet` writes on every opening: one guarded `updateMany` that stamps the first and pushes the opener's name onto `Operation.preparationOpenedBy`. `settlePaper` guards every answer on that list being unchanged, binds "none" to the count and the stamp its page showed, and has a new answer "mistake". "sheet" keeps what it replaces in `preparationPriorAt` and `preparationPriorHanded`. The audit-trail lookup of 1.32 (`openersOf`) is gone, and with it both shortcuts of 1.32.
- **High, fixed.** "Mistake" at first only cleared the flag. Sequence: the patient holds sheet 1, the words change, a nurse says by mistake that the patient has sheet 2 (the note clears), then takes it back. Nothing flagged sheet 1 any more. Now "mistake" puts back the stamp and the flag that "sheet" replaced.
- **Medium, fixed (second read).** After such a restore the flag is true again, so a second "mistake" from a page loaded before the first was accepted and turned a true hand-over into "opened". "Mistake" now carries the stamp of the answer it takes back and is refused when that is no longer the current one.
- **Low, fixed.** The count "none" carried could be reached again after an answer; it is now tied to the stamp. "This cannot be undone" on an answer that can be. Tests that could not fail (an in-theatre "mistake" with the flag false; a closed row's raw list). The new stamp is placed after the opened mark it replaces, whatever the clock did.
- **Found sound:** Prisma's list `equals` in the guard is an exact, ordered comparison, and an opening racing any answer is refused on one side; no NULL lists; the prior fields and the raw list do not reach the portal, the FHIR export or a closed row; every other sequence of answers restores a true state; a flag without a stamp cannot arise.
- **Known limits.** A hand-over said before 1.33 has nothing stored to put back. The list of openings has no cap (marked `// shortcut:`). A death taken back does not restore a hand-over that was said.
- Not read by anyone independent: the changes made after the second reader.

### Thirty-ninth review, version 1.34.0

Two independent reads: a security read of the first commit, then a second reader on the fixes. Neither ran the tests.

- **What changed.** One new read, `preparationWorklist`, under the existing permission `theatre:paper` (physician, nurse, front desk). No new table, column or permission. The front desk's rows follow the rule of its per-patient list (`papersOf`): only operations with words or a paper, with when and where, never the operation.
- **High, fixed.** A record closed to the reader (restricted, or outside the care team with care-team access on) was dropped from every list. A restricted patient with no instructions was then on nobody's list, and the page said otherwise. The theatre team now gets the row with who, when and where, the operation not shown and no detail of what is missing; the front desk still gets nothing, not even in the count the audit trail keeps.
- **Medium, fixed.** A portal account counted as reaching the patient once it existed (first read), and still after a sign-in with the temporary password or before the words were written (second read). It now counts only if active, past its temporary password, and signed in to since the words were last saved.
- **Low, fixed.** A sentence that told the front desk to save instructions it cannot write; the header left out the out-of-date paper; a test that matched times against serialised dates.
- **Accepted, and why.**
  - A closed row tells the theatre team one thing the theatre list does not: that preparation is incomplete. It is administrative, and leaving it out is the greater risk.
  - The front desk now sees these names clinic-wide where before it looked a patient up. The fields are the same.
  - One audit entry per view, with no patient, as the theatre list and the recall list do. A patient's access history therefore does not show the view.
- **Found sound:** the page offers a sheet only where `preparationSheet` would make one; the window is today and fourteen days and holds across a clock change; the source-reading rules for server functions are met.
- Not read by anyone independent: the changes made after the second reader.

### Fortieth review, version 1.35.0

Two independent reads: a security read of the feature, then a second reader on the fixes. Neither ran the tests.

- **What changed.** One new write by the patient, `confirmPreparationRead`: `mustBeIds`, `ownPatientId`, the operation looked up by its id and the patient's own id together, booked, with words that are not for another time, and the stamp of the words as the page showed them. A guarded `updateMany` sets `Operation.preparationReadAt`; the audit entry is `portal.preparation.read`. `prepNeeds` treats a patient as reached only by that mark or a sheet handed over.
- **Critical, high:** none.
- **Medium, fixed (first read).** The new note told staff to "ask" a patient who had signed in. An answer by phone cannot be recorded, so the row would stay, and the only staff exit was to say a sheet was handed over. The note now sends them to the button or the sheet.
- **Medium, fixed (second read).** My fix cleared the mark on every move. The move form is also how the length is changed, so a change of length wiped a true confirmation with no sign to the patient. Only a new time or theatre clears it now.
- **Low, fixed.** The mark was selected into the printed sheet's data, which the front desk can call, though nothing showed it. A move away and back brought an ignored mark back.
- **Found sound:** another patient's operation and an unknown id answer the same 404, and 409 only for the patient's own, so there is no oracle; staff get 403; a saved word always changes its stamp, so a confirmation cannot survive a save made in the same instant; the mark is not in the export, on the printed sheet or in the desk's lists, and is blank for a closed record; a confirmed death cancels the operation, and the mark shows only while it is booked.
- **Accepted.** Between a death being recorded and confirmed the portal account still works, as before this change. A still-booked operation of a past day would be accepted by the server; the page never offers it. Two tabs pressing at once give the second a refusal that asks to read again.
- Not read by anyone independent: the change made after the second reader.

### Forty-first review, version 1.36.0

Two independent reads: a security read of the feature, then a second reader on the fixes. Neither ran the tests.

- **What changed.** One new write by staff, `recordPreparationSaid`, under the existing permission `theatre:paper` (physician, nurse, front desk), through `operationOf`, so a restricted record or one outside the care team asks for a reason first and the desk cannot open it at all. "Said" sets `preparationReadAt` and the recorder's name in one guarded write; "mistake" clears both. The audit entry is `theatre.preparation.said`, labelled in the patient's access history.
- **Critical, high:** none.
- **Medium, fixed (first read).** The question on the list named no patient, the row left the list at once, and no desk screen showed the record: a press on the wrong row was invisible. The question now names the patient, record number and day. The portal told the patient "you told the clinic that you have read this" when staff had recorded it; it now says the clinic recorded it and to call if that is not right, and the staff member's name never reaches the portal.
- **Medium, fixed (second read).** The sentence on where to undo a wrong record was the row's success message, which goes with the row. It is now on the page.
- **Low, fixed.** "Mistake" was allowed to `theatre:paper` though only the chart offers it; it now needs `theatre:manage`. "Said" was accepted for a day that has passed and for a patient recorded as having died. The take-back token is digits only.
- **Found sound:** "mistake" cannot clear the patient's own press, a colleague's later record, or anything on an operation that was moved, re-saved, started or called off; every earlier clearing of the mark now clears the name too; the name is not in the portal's data, the desk's lists, the printed sheet or the export; the action's `how` is a zod enum.
- **Accepted.** The system cannot know the patient said it. Three places show that it was recorded: the audit trail with the recorder, the chart, and the patient's own portal. The front desk cannot take back its own wrong record and asks a nurse or physician.
- Not read by anyone independent: the changes made after the second reader.

### Forty-second review, version 1.37.0

Two independent reads: a security read of the feature, then a second reader on the fixes. Neither ran the tests.

- **What changed.** Taking back a staff record of the patient's word no longer needs `theatre:manage`. Instead the guarded write matches any staff record for `theatre:manage`, and only `preparationReadById = the caller's account` for anyone else, which today is the front desk. `papersOf`, the desk's list, now returns whether the word can be recorded, and a record with its time, the recorder's name and whether it is the reader's own.
- **Critical, high, medium:** none.
- **Found sound.** The desk cannot take back a colleague's record, the patient's own press (name and account both empty), or a 1.36 record (no account). `operationOf` still runs first, so a restricted record answers 423 for both the record and the take-back. An actor always has an account id, so the filter cannot fall away. The account id does not leave the server. A closed record still returns no rows. What the desk learns (a colleague's name, that the patient uses the portal) it could already read on the preparation list and the sheet's openers.
- **Low, fixed.** The page offered the record for a patient recorded as having died, which the server refuses. The refusal read oddly for a nurse. The take-back's question claimed the patient would be "listed again". Tests added: another account at the desk, a record with no account, a restricted record.
- **No backfill of the account for 1.36 records, on purpose:** names are not unique, so matching by name could give the take-back to the wrong person.
- **Accepted.** Clerks who share one sign-in are one account. A booked operation whose day has passed leaves the desk's page. The chart's button is not hidden for a patient recorded as having died; the server refuses with the reason.

### Forty-third review, version 1.38.0

Three independent reads: a security read of the feature, then a reader on each round of fixes. None ran the tests.

- **What changed.** One new write, `recordPreparationCall`, under the existing permission `theatre:paper`, through `operationOf`, so a record closed to the reader answers 423. The preparation list now returns, per row where a call can help, the patient's telephone number and whether they may be rung, and the last three calls. One audit entry per call, `theatre.preparation.call`, with the outcome and not the note, labelled in the patient's access history.
- **Critical, high:** none.
- **Exposure, found sound.** Nurses and physicians already read telephone numbers on the schedule and the recall list; the desk reads registration details. A veiled row and a row where no call helps carry no number. A refusal tells the desk nothing its list does not. One audit entry per view of the list, as for the recall list.
- **No message channel, on purpose.** `MESSAGE_NOTICE` (what patients were told when they agreed to SMS or WhatsApp) covers a reminder before an appointment and a note that a visit is due. A message about an operation is outside it, and would be read by whoever holds the phone.
- **Medium, fixed, three rounds, one theme: a call must not be shown against instructions it was not about.** (1) A call about a sheet out of date because the instructions were removed was stored but never shown, so a colleague would ring again. (2) The fix for that showed a call made before the removal as if the patient had been told about the out-of-date sheet. The operation now keeps `preparationUnsetAt`, set when the instructions are removed or the operation moves to another time or theatre, and a row shows calls made strictly after the later of that and the last save. (3) A call from a page loaded before such a change was filed under the new state; the form now sends back the stamp its page showed and the server refuses a mismatch. Operations whose instructions were removed before the stamp existed get it from the sheet's opening on upgrade.
- **Low, fixed.** The call's time comes from the same clock as the stamps it is compared with. The page tells staff what to say to a relative or an answering machine, and that the desk reads the note.
- **Accepted.** The note is free text. `noReminders` ("asked not to be telephoned about appointments") is read as covering this call. A double press can store a call twice. A clock stepped back could leave an earlier call showing (a marked shortcut). Calls are on no screen once the row leaves the list.
- Not read by anyone independent: the changes made after the third reader.

### Forty-fourth review, version 1.39.0

One independent security read, which did not run the tests. No schema change.

- **What changed.** Two existing reads return more: `operationsOf` (the chart; `theatre:read` after the check that the reader may open the chart) and `papersOf` (the front desk's patient page; `theatre:paper`) now carry each operation's last five calls about preparing, each marked when it was made before the instructions or the plan last changed.
- **Critical, high, medium:** none.
- **Found sound.** No new audience: `papersOf` returns before its query for a record closed to the desk, also one restricted after the note was written. The desk reads the notes on called-off operations with a paper out and on earlier calls; whoever wrote a note was already told the desk reads it. Nothing reaches the patient's downloaded record, the portal or the printed sheets. The existing audit entries cover the reads.
- **Low, fixed.** The mark said "before the instructions last changed", untrue after a move. One test passed on an empty list. The list's sentence on who reads the note now names the patient's page.
- **Accepted.** An operation with its instructions removed and no longer booked shows its calls on the chart to nobody. The five-call cap has no test. A call cannot be corrected.
- Not read by anyone independent: the five small fixes.

### Forty-fifth review, version 1.40.0

Four independent reads of the unit conversions, none of which ran the tests. No schema change and no new permission; the risk here is clinical, a wrong number on a chart.

- **What changed.** More pairs in the conversion list (`src/lib/clinical/units.ts`), and the rule for when a laboratory message's result may be converted (`importHl7`).
- **Arithmetic and spellings:** found right in every read. No unit matches a rule it should not; nothing reduces to an empty unit.
- **First read, high, fixed.** The message's test is matched by name before its code. A result named "WBC" under a spinal-fluid code, sent per microlitre, was refused before only because of its unit; with the new pair it would have been converted and filed as the blood count.
- **Second read, high, fixed.** The fix recognised a foreign code only when the coding system was written exactly "LN". The rule now runs the other way: a conversion that needs arithmetic happens only when the code confirms the test, or is the code that test carries in moles.
- **Third read, high, fixed.** That rule also refused units that are only another name, leaving a potassium of 6.8 mEq/L under a local code unfiled and unflagged. A renamed unit now follows the path of the unit itself.
- **Fourth read: approved.** Added on its advice: a result left on the list that would be critical says so first.
- **Accepted, and written as a shortcut.** A result under another code in this record's own unit is filed as this record's test, as since 1.2, now with a note naming the code. Refusing it would drop the critical limits for the other common codes of the same test.
- **Stated cost.** A laboratory that sends a unit needing arithmetic with no LOINC code was converted by name since 1.3 and is now left for a person.
- **Sources.** Unit names: the UCUM table and the HL7 list of common UCUM codes. The four molar LOINC codes: two published lists, not loinc.org itself. "cumm" and "lakh": a laboratory's own page only.
- Not read by anyone independent: the follow-ups after the fourth reader.

### Forty-sixth review, version 1.40.1

One independent security read, which did not run the tests. No schema change and no new permission.

- **What changed.** `unfiledResults` returns the rows whose reason starts with "URGENT:" before the others on every page, marks each row, and counts them. The results page and the chart's notice show it.
- **Critical, high:** none.
- **Found sound.** Paging: every row on exactly one page for 0, 1, 49, 50, 51 and 120 urgent rows. Forging: `importHl7` is the only writer of a reason, and a reason can only open with one of four fixed texts, so a laboratory's message cannot make a row urgent or hide that it is. Disclosure: a restricted record's row tells a reader who may not open the chart that the result would be critical; the abnormal list already shows as much for a result in the record.
- **Medium, fixed.** A row written by 1.40.0 has "reported as" in lower case and would have been drawn with a dangling "Reported as".
- **Low, fixed.** A test counted urgent rows exactly and depended on which test file ran first. The banner gave the wrong reason. A restricted record's urgent row had no test.
- Not read by anyone independent: those fixes.

### Forty-seventh review, version 1.41.0

Three independent reads of the reader for colour and JPEG-compressed scans. No schema change, no new permission, one new dependency (jpeg-js 0.4.4, pinned). Scan files are untrusted input: they come from staff uploads and from the DICOMweb gateway.

- **First read: three high.** (1) A file of a few hundred bytes with repeated segments could keep the lossy decoder busy for minutes. (2) A damaged lossy stream was shown as a half-drawn picture. (3) A cut lossless stream was accepted. Fixed by walking the whole JPEG stream before any decoding (`jpegHeader` in `src/lib/dicom.ts`): at most 64 segments, one frame, one scan, lengths tied to contents, restart markers in order and in the number the picture size calls for, the end marker present.
- **First read: medium and low, fixed.** The picture size is checked against the DICOM header before decoding. A point transform is refused. Colour labels that contradict each other are refused. A reader error in the image-model path is a 400, not a 500. The viewer clears the previous picture on an error. The licence notices travel with the app.
- **Second read: one high.** The free JPEG Lossless decoder dropped the last value of about one valid file in eight, which the new end check then refused; it also gave wrong values for predictor 7 at 16 bits and for restart intervals. It was removed. The replacement is written in this project from T.81 Annex H.
- **Second read: medium, fixed or bounded.** Unpacking the largest accepted picture takes up to about half a second, and a request may carry 200 files: uploads are now read one at a time with a turn for other requests between two. A crafted run of bytes that made the lossy decoder skip a restart marker and leave half the picture blank is refused. Repeated component numbers are refused.
- **Third read: the new decoder is correct** against the standard as measured: 36,960 round trips, 22,176 of them from an encoder the reviewer wrote separately, no wrong value and no wrongful refusal; no read outside the data; 0.25 to 0.5 seconds for the largest pictures.
- **Third read: medium, fixed.** The refusal of the crafted run also refused about one valid lossless file in several hundred megabytes; it now applies only where the fault exists. A signed file whose DICOM header and JPEG data disagree about the bits stored is refused, not guessed. Four rules had no test (bits that are no code, the decoder's own restart check, codes of different lengths, a restart interval of several rows); each now has one that fails when the rule is switched off. A table with more codes than can exist is refused.
- **Accepted, written down.** JPEG has no checksum, so changed bits inside a stream that still decodes whole are not detected. The CPU cost of a full upload of worst-case files is bounded (about 80 seconds of work spread across turns) but not removed; both upload paths need a signed-in member of staff with the imaging permission or the gateway's key.
- Not read by anyone independent: the fixes after the third read. Codex was asked on the pull request; its result is recorded there.

### Forty-eighth review, version 1.42.0

Two independent reads of the fingerprint of stored images. One new nullable column (`ImagingImage.seal`), no new permission, no new dependency, one new setting (`SEAL_SCANS_AGAIN`).

- **What changed.** `sealOf` in `src/server/imaging.ts` is an HMAC-SHA256, keyed from `DATA_KEY` under its own purpose, over the patient, study, study label, kind of file, image identity, place in the series and the SHA-256 of the bytes. It is stored at filing and compared in `assertIntact` before `imageBytes` serves a file and before `draftImagingReport` sends one to a model. A mismatch or a missing fingerprint is a 409 and an audit entry.
- **Critical, high (first read):** none.
- **Medium (first read), fixed.** As first written, a file with no fingerprint was given one when first opened. A database writer could null the column, change the bytes, and have the change accepted in an innocent reader's name. Earlier files are now fingerprinted once, at server start; after that a missing fingerprint is refused. The refused picture's reason was lost when the picture failed before the page became interactive. One audit entry per earlier image would have crowded the patient's access history; there is now one entry in all, in no patient's name.
- **Low (first read), applied.** The fingerprint also covers the place in the series and the study's label. Both upload transactions have the same 30-second limit. The refusal's audit entry names the image. Images filed in the same moment have a fixed order.
- **High (second read), fixed.** The start-up step had no error handling: a database that was away for a moment, or one unreadable row, would have stopped the app from starting. It now logs and lets the app start; an unreadable file is counted in the audit entry and stays refused. `SEAL_SCANS_AGAIN` was not passed to the container by the compose file.
- **Medium (second read), fixed.** A recovery run did not close the one-time adoption of files without a fingerprint: both kinds of run now write the same marker. A recovery run records, before it begins and when it ends, that it ran and how many fingerprints did not match. The first start prints what it is doing. A later start that finds files without a fingerprint says so in the log. A test file left data behind that could fail two others on a later run.
- **Found sound (second read).** No code changes a fingerprinted field after filing, so a correctly filed image cannot fail its own check later: dates are read back as stored, there is no patient merge, study updates touch only the status and the report. The order of checks: permission, ids, lookup, chart access, then the fingerprint. Nothing reaches the model when any picked image fails. The start-up function is reachable from no action and no route.
- **Accepted, written down.** Someone who can write the database, and removes the start-up entry together with every later audit entry, leaves a shorter chain that still verifies; the next start then accepts files without a fingerprint. Only an audit receipt kept outside the database shows it (existing limit 1 in the table above). The first start after upgrading blocks requests until earlier images are fingerprinted.
- Not read by anyone independent: the fixes after the second read. Codex was asked on the pull request; its result is recorded there. The second read ran on a different model from the first because the first model's usage limit was reached.

### Forty-ninth review, version 1.43.0

Three independent reads of the reading and playing of clips (DICOM files of several frames). No new table, permission, dependency or setting. The reader runs on the server, where every frame is read before a file is kept, and in the browser.

- **High (security read), fixed. A small file could keep the server busy for minutes to hours.** Each frame was read by parsing the whole file again; one lookup in the table of frame starts was repeated for every entry, in one call that gave other requests no turn (measured: 26 seconds for a 1.3 MB file, and far more for 8 MB); a file could claim 999,999 frames; and the limit on unpacked data was applied after the first frame had been unpacked. Now `openDicom` parses a file once and hands out frames from that one reading; the starts of the frames are found in one pass, after the table's length is checked against the count; a file holds at most 2,000 frames; and the 2 GB limit on a request is applied from the header, before a picture is unpacked. Who could have sent such a file: staff with upload rights, or the holder of the gateway key.
- **High (correctness read), fixed. The screen could say what was not true of the picture.** The frame number followed the frame asked for, not the frame drawn ("Frame 4 of 2"; a number ahead of the picture during play; the old picture under the new image's number while it loaded). One speed was claimed from a rate meant for display, and for clips that give each frame a time of its own. A clip with no window was shown in the range of its first frame alone, so a black first frame washed the rest out to white. Now every label is taken from the picture on screen, a speed is claimed only from Frame Time, and the range is gathered over the frames seen.
- **Medium, fixed.** Pixel data in fragments under a syntax that says it is not packed was read with the fragment headers as pixels (this was so for single pictures before this version). A file that held more pictures than it stated was shown as fewer. The slower-than-recorded notice was raised when a frame was drawn again, and for clips with no stated speed. The image model was not told that it saw one frame of a clip.
- **Low, applied.** Enhanced storage classes are refused also when their per-frame descriptions have been stripped (21 classes by identifier). Video is refused by name. Only the last eight clips opened keep their file in the browser's memory.
- **Required (second read of the fixes), fixed.** A clip left playing started again by itself when returned to, and then said it was playing slowly. A single picture with padding after its data, which earlier versions read, was refused by the new check on clips; it is read again, and a clip stays strict.
- **Found sound.** Nothing writes into the file's bytes, so what is stored and fingerprinted is what arrived. A fragment cannot reach into the next file of a gateway request. With as many fragments as frames only one mapping is possible; otherwise each JPEG piece must be one whole stream, so a wrong grouping fails to decode. Server and browser run the same code with no state between calls. Timers are cleared on every change and on unmount.
- **Accepted, written down.** What remains is work in proportion to the size of the upload: parsing a file of a million tiny elements blocks for about a second (as before this version), and one request may still ask for 2 GB of unpacking, in slices of one picture. A count of frames that is missing, zero or not a number is read as one picture, as it always was; the checks on the data then refuse a file that holds more. One RLE picture split over several fragments, which earlier versions read, is now refused. A JPEG clip with no count is refused as damaged JPEG data, which is the wrong reason. The notice of slow playing stays after a single late frame.
- Not read by anyone independent: the fixes after the third read. No timing of a hostile file was run on the final code: the protections are tested by counting how often a file is parsed, and by reading. Codex was asked on the pull request; its result is recorded there. All three reads ran on a different model from this session's, whose usage limit for helpers was reached.

### Fiftieth review, version 1.44.0

Three independent reads of larger scan files: a DICOM file may be 64 MB where it could be 8. No new table, permission, dependency or setting. New: one address for the browser's uploads, left out of the request gate as the imaging interface is; a turn and a bounded number of places for large files.

- **High (security read), fixed. Any signed-in account could hold up every large upload.** The new address checked the session and the origin, but whether the role may file images was checked only inside the service, after 72 MB had been taken in and while holding the turn all large uploads wait for. A patient's portal account could do that over and over. The role is now checked before any of the body is read; a test shows the body untouched for a patient, the front desk, a pharmacist and an account that has not finished setting up.
- **Medium (security read), fixed. A slow sender held the turn, and nothing bounded the wait.** The body was read inside the turn, so one slow upload made every other large upload wait, and requests waiting with their bodies unread were cut off by the server's five-minute limit. The body is now taken in before the turn; at most four large uploads may be arriving or waiting (three from the imaging interface, so one place is left for a person), and the next is told the server is busy.
- **Medium (security read, then the second read), fixed. Large files on their way out were not bounded, and a reader could keep one in memory.** Only the read from the database took a turn. Now at most four large files may be on their way out. The second read found that the bound did not hold: a piece waiting to be sent kept the whole file alive, a reader who stalled near the end had no limit at all, and a reader who left while the file was being read still took a place for five minutes. Each piece is now a copy of one megabyte, the file is let go when the answer ends, a reader who has left takes no place, one who leaves gives it back, and one who takes nothing for a minute is cut off.
- **Low, fixed.** A form cut into a great many tiny pieces cost far more memory to read than its size: more pieces than a study has files are refused before the form is opened, and the form is opened with the boundary that was counted, whatever else the content type says. The request gate left the two scan addresses out by how their path begins; now by the whole path. The counts for the turn and the places are kept once for the process.
- **Required (correctness read), fixed. The upload form could leave a cut-off study and contradict itself.** More than 200 files were sent until the server refused the rest. A refused later part said "Nothing was stored" beside "the part before it was kept". An unexpected failure said only "Server error". The page was fetched again after a lost connection. Now the selection is checked before anything is sent; the message says what happened to each part; it names the file as it was chosen; and it points to where the study can be removed if the images already filed are not this patient's.
- **Medium (second read), fixed. "Was not filed" was said when that was not known.** After a lost connection, a failure on the server or an answer from something in between, the part may have been filed. The message now says that it is not known, and keeps "was not filed" for refusals.
- **Medium (correctness read, then the second read), fixed. The viewer.** Its 160 MB of kept clip files was counted for each study while a chart can hold thirty, and every study fetched its first image when the chart opened. The budget is now for the whole page and a study is fetched when scrolled to. The second read found that fetching the next image ahead of time could push a clip that is on screen out of memory, over and over, and that a "busy" answer to such a fetch was remembered: the viewer no longer fetches ahead from a clip, forgets a failed fetch, has "Try again", and stops what it is fetching when the chart is left.
- **Found sound.** The origin check (a missing or foreign origin is refused, a reverse proxy's forwarded host is honoured). The session is read afresh, so a deactivated account is turned away. The image address checks permission and the chart's restriction before a byte of the file leaves the database. The study named by an earlier part is only compared, never trusted. Stored bytes are exactly the file's.
- **Accepted, written down.** Four members of staff who may file images, or the holder of the interface key, can each stall an upload and so keep the places busy for five minutes at a time. A member of staff who may see images can hold a place by reading a megabyte a minute, for about an hour for the largest file. Both need an account and leave audit entries. A request just under 16 MB takes no turn and no place, as before this version. A database call that never answers holds the turn. Without a buffering reverse proxy a 64 MB upload needs about 2 Mbit/s.
- Not read by anyone independent: the fixes after the second read (the third of the three reads). Run once against the running production build, with a synthetic 21 MB clip: eight readers who left in the middle held no place afterwards, four stalled readers made the fifth wait, and a minute later the places were free and the four answers cut off. Not run: four uploads at once, and memory under load; the memory figures are arithmetic from one measured file. Codex was asked on the pull request; its result is recorded there. All three reads ran on a different model from this session's.

### Fifty-first review, version 1.45.0

Four independent reads of scan files sent in pieces: a security read and a correctness read of the first code, a second read of the fixes, and a third read of the fixes to those. New: one table (`ScanUploadPiece`, unfiled patient images held for hours), one address (`POST /api/imaging/upload/piece`, inside the request gate), no permission, dependency or setting.

- **High (both first reads), fixed. One request could stop every large upload until the server was restarted.** The upload address took the turn for large files and then called the join, which asked for the same turn: each waited for the other, and everything queued behind them, the imaging interface included. Any account that may file images could send it; no patient or piece had to exist, and no audit entry was written. The upload address now takes no turn and accepts 9 MB at most; only the join takes the turn. A test sends a join while the turn is held elsewhere and shows the address itself waits for nothing.
- **High (second read), fixed. A remembered answer could say "1 image stored" when the image was no longer on the chart.** To spare a second sending after a lost answer, the server remembers what it answered to a join. If the study was removed in between (as the form itself suggests after a refused later part), pressing the button again repeated the old answer and stored nothing. The answer is now repeated only while the study it names still stands for that patient; otherwise the file is sent again. Tested.
- **Medium (security read), fixed. A request of a few hundred bytes could start a costly join, as often as wished.** Before pieces, each filing needed the file sent again. Now a person has one join at a time; a second is told the first is still at work, and the form waits and asks again.
- **Medium (security read), fixed. "Two files a person" did not hold for pieces arriving together.** The count and the insert were separate steps. A person's pieces are now taken in one at a time; four files beginning in the same instant leave two.
- **Medium (second read), fixed. Nothing bounded how many of one person's pieces waited in memory.** Eight may wait for the person's turn; the next is told to come back. This bounds what waits to be stored, not what is still arriving: the request gate takes a body in first, 16 MB at most.
- **Required (correctness read), fixed. The idle sign-out ended exactly the uploads this was built for.** Only keys, touches and scrolling counted as use, so a file that took more than 15 minutes was signed out and started again from nothing. A part or piece that starts now counts, for at most two hours after the last key or touch; a piece being tried again does not. An unattended screen with an upload running can therefore stay signed in for up to two hours and a quarter, where it was a quarter of an hour.
- **Required (correctness read), fixed. Any refusal with status 409 made the form send the whole file again.** "This study has been reported" is a 409 too. "Pieces gone" is now 410, and only that is answered by sending again.
- **Required (correctness read, then the second and third reads), fixed. "Was not filed" and "not known" were said of the wrong cases.** A piece that never arrived was reported as "not known whether filed", and a later part then invited choosing the files again, which loses what had arrived. Now: a lost piece says the file was not filed and how to carry on; a join still at work, or a piece lost after the file had once been asked to be filed, says it is not known.
- **Low, fixed.** One file's pieces are for one patient (a piece for another patient under the same name is refused, so the audit trail names the right record). A piece is exactly its size at the join as well, so no gap can be filled with nothing. A failed clean-up no longer replaces the outcome of a join. Old pieces are removed every hour, not only when the next piece arrives. Backups leave the pieces out. The patient's access history names the new entry. A connection that goes quiet is given up after five minutes.
- **Found sound.** Every query on pieces is limited to the person who sent them; nothing returns a piece's bytes. Pieces sent for one patient cannot be filed to another. Permission and the chart's restriction are checked before a piece is stored and again before a join, and the filing repeats every check of an ordinary upload on the joined bytes. Memory for a join is set aside only after the count and the sum of the held pieces match.
- **Accepted, written down.** Someone who can write to the database can change a piece while it waits, and the changed file would then be fingerprinted as genuine: the fingerprint covers a file from the moment it is filed. A person who may file images can still fill the database faster through ordinary uploads than through pieces. If a session ends during the form's wait for a join, a later part is reported as "not filed" where "not known" would be exact; sending again stores nothing twice. The upload address still tells a restricted record from a missing one to someone who already holds a patient's id, as before.
- Not read by anyone independent: the small changes after the third read. No automatic test covers the idle sign-out's rule for uploads, the five-minute limit on a piece, or the hourly removal being started (the removal itself is tested). Codex was asked on the pull request; its result is recorded there.

### Fifty-second review, version 1.45.1

Two independent reads of a part of an upload being sent again by itself: the first code, then the fixes. No new table, address, permission, dependency or setting. The filing of a study changed.

- **High (first read), fixed. The repeat could be refused because of its own first sending.** If the answer was lost while the server was still filing a new study, the repeat arrived a second later, met the study's unique number and was refused with "being filed by another upload"; the form stopped with 13 parts unsent. The filing now looks again and adds to the study the first sending made. A database test holds an uncommitted new study while the upload starts, so the meeting is certain.
- **High (first read), fixed. A five-minute limit on a part would have stopped slow uploads that worked before.** Behind a proxy that takes the upload in first, a slower line could finish; the limit cut it off and started it again, each time. A part now has ten minutes.
- **Medium (first read), fixed. "Part N was not filed" could be untrue after a repeat.** The first sending is filed and its answer lost; the repeat is refused for a new reason (the session ended, the record was restricted, the report was signed). The form now says it is not known, drops the server's "nothing was stored", and points to reloading the page. A sending that is known not to have arrived (408, or the server's own "busy") does not count.
- **Medium (first read), fixed. Two sendings of the same images could both be counted as stored**, in the answer and in the audit trail. The count now comes from what was inserted, after looking again under the study's lock.
- **Medium (second read), fixed. A ten-minute sending did not fit inside the 15-minute idle sign-out**, so a repeat was cut short by the sign-out. Every sending, a repeat included, now holds it off. This changes what the fifty-first review recorded (a repeat did not count); the bound is unchanged, two hours after the last key or touch.
- **Low (second read), fixed. Uploads that met could take a study past 200 images**: the count was taken before the study's lock. It is taken again under it. A database test holds the lock while two uploads start, each of which would fit alone: one is refused and the study holds 200.
- **Low, fixed.** The button says that a part is being sent again before the pause, not after it. A final "late" answer is said as the line's fault. A cut-off upload is answered 408, as a cut-off piece is. The note about images "already on file" appears only for a part whose own earlier sending may have been filed.
- **Found sound.** A repeat sends the same files, patient and study as the first sending, through the same checks of session, permission, origin, size and chart access. A study reported in between is refused, also under the lock. Nothing in front of these addresses answers 429. No new way to load the server: the ordinary upload address never limited how many requests one person sends.
- **Accepted, written down.** The audit entry for a filing is written after the images are stored; if that write fails, the repeat succeeds and the trail says "already on file" (roadmap). After a proxy's 504 the first filing may still be running while up to three more start. Some browsers repeat a request by themselves on a 408; nothing was filed by then and filing skips what is on file.
- Not read by anyone independent: the changes after the second read, which include looking again under the lock. No automatic test covers the idle sign-out being held off, the ten-minute limit, or a second meeting in the same instant. Codex was asked on the pull request; its result is recorded there.

### Fifty-third review, version 1.45.2

Two independent reads of the audit entry being written inside the filing of a scan: the change, then the fixes. No new table, address, permission, dependency or setting. The audit writer (`src/lib/audit.ts`) can now write in a caller's transaction.

- **What changed.** Filing a scan (files, joined pieces, the imaging interface, pictures), saving or signing a report, and removing a study now write their audit entry as the last step of the same database transaction. The trail's lock is then held until that transaction ends.
- **Found sound.** No deadlock: after taking the trail's lock a transaction only reads and inserts audit rows and commits, so it never waits for something another audit writer holds. The chain stays one line: the last entry is read after the lock is granted, and numbers are given under the lock. The repeat of a new study that met another upload writes exactly one entry with the right count. Return values, entry texts and counts are unchanged.
- **Low, fixed and tested. A fault of the audit trail could be misread.** The new-study step treats a "unique" error as "another upload filed this study". With the entry written in the same step, a unique error of the audit table would have read "being filed by another upload", and a large file's pieces would have been dropped. Only the study number's clash is read that way now.
- **Medium, older, fixed and tested. Removing a study had the same gap, and it could not be repeated:** the study was gone and nothing said who removed it. Removal and entry are one transaction now.
- **Medium, older, fixed and tested. A study signed in the instant of its removal could be removed**, against the rule that a reported study stays. The removal is conditional on "not reported" now.
- **Low, older, fixed and tested. Saving or signing a report** wrote its entry afterwards; a failed entry on signing could never be written later.
- **High (second read), a test only, fixed.** A new test held one database connection and started five more pieces of work, then asked a question on a seventh. A machine with two processor cores has five connections, so the test would have failed on GitHub every time and left the trail's lock held for later tests. It now asks on the connection it holds and always lets go. It passes with three connections.
- **Medium (second read), fixed.** Saving a report now waits for the study's row inside a transaction, which gives up after five seconds by default; a signing during a long addition of images to the same study would have failed (nothing lost, the text stays in the form). It has 30 seconds, as filing and removal have. No test covers this limit.
- **Low (second read), applied.** The removal test checks the words of the refusal made under the lock, so it cannot pass by the earlier check. When images are being added and the study is removed in the same instant, the refusal says "reported or removed".
- **Low (second read), written down.** Which column a "unique" error names is read from the database's English message. A server set to another language would report a clash of two uploads as a plain error; nothing is stored twice and sending again finds the study. Three other modules rely on the same reading.
- **Low, applied.** The writer's comment states that the caller's transaction must be the default kind and must not be followed by a plain audit write. A test files several studies while other entries are written and checks the chain.
- **Not measured.** How long other audit writes wait while a 64 MB file is committed. They give up after five seconds, so a very slow commit would fail reads of patient data behind it; PostgreSQL writes most of a large transaction before the commit, so the added time is expected to be small.
- **Checked by hand, no automatic test.** An entry written inside a filing still carries the request's address and browser: one synthetic image was uploaded through the running production build as the demonstration nurse, its entry held both, and the study was removed again.
- Not read by anyone independent: the changes made after the second read. Codex was asked on the pull request; its result is recorded there.

### Fifty-fourth review, version 1.45.3

Two independent reads of the audit entry being written inside steps that cannot be repeated: the change, then the fixes. No new table, address, permission, dependency or setting.

- **What changed.** A visit note (saved as a draft, signed, discarded), a medicine handed over, every step on a death record, the end of a hospital stay (with the death it records), and the operation note and anaesthetic record write their audit entry as the last statement of the same database transaction. Each such transaction has 30 seconds, because it may wait its turn for the trail.
- **Found sound (first read).** In every changed function the entry is the last database work; after taking the trail's lock a transaction only reads and inserts audit rows, which have no foreign keys, so it never waits for a row another writer holds and the trail's lock cannot be part of a deadlock. Nothing reached inside these transactions writes a plain audit entry or opens its own transaction. One entry per step, two for a death on the ward; a refusal is thrown before the entry; a discharge that matched nothing writes none. No caller relies on a changed return value or wording. The narrowed "already handed over" check reads the clash the way two other modules do.
- **Two guards added with the change, tested.** Signing a visit note is conditional on it still being a draft, so two presses in the same instant sign once and leave one entry. Discarding is conditional too, so a draft signed in the instant of its discard stays. Both refusals say to reload the page.
- **Medium (first read), tests only, fixed.** The test of two presses could pass with the guard removed, and the test of the discard race depended on fixed pauses. Both now hold the note's row inside an uncommitted change until the second writer is seen waiting for it, and check the words of the refusal made under the lock. With either guard removed its test fails.
- **A fault found by the full run, fixed.** The new test file left a waiting death step behind, and a test in another file that counts waiting steps failed. Test files run in no fixed order; the new file now removes what it created.
- **Low, older, written down.** Confirming a death locks the patient and then that patient's operations; the first save of an operation note or anaesthetic record locks the operation and then needs the patient. If the two meet, the database stops one, nothing is saved by it and trying again works. This change does not widen it: the wait for the trail comes after all row locks are taken. It is in the roadmap.
- **Low, written down.** These steps now hold the rows they changed while they wait for the trail. Work waiting for those rows (booking a visit or an operation for that patient, a count or pause on that operation, a dose of that prescription) still gives up after five seconds, with nothing saved. Nothing slow runs while the trail's lock is held, so the wait is expected to be milliseconds. Not measured under load.
- **Low (first read), applied.** The writer's comment says that a second entry in the same transaction is fine and is given the transaction too.
- **Second read: approve.** Four low points, all in test code. Two applied: the helper that holds a row now shows a refusal made before any wait instead of a misleading time-out, and waits for the held change to end when it fails. Two noted: the fault test recognises a clash by its code, not by the table (the transaction-number check is the proof that change and entry are one); two test visits stay open beside signed notes.
- **Seen in a test run.** With a plain audit write left after an in-transaction one, the step gave up at 30 seconds and saved nothing: the limit is enforced.
- **No test.** The 30-second limit itself; a fault on the second of the two entries a ward death writes; refusing or withdrawing a step on a death record while the trail cannot take an entry.
- **Left as they were, listed in the roadmap.** A theatre pause (sign in, time out, sign out), calling an operation off, withdrawing a stay, additions to a signed theatre note, stock received or adjusted, and the rest of the application still write the entry just after the change.
- Not read by anyone independent: the change made after the second read (two lines in a test helper). Codex was asked on the pull request; its result is recorded there.

### Fifty-fifth review, version 1.45.4

One independent read of the audit entry being written inside five more steps. No new table, address, permission, dependency or setting.

- **What changed.** A theatre pause (sign in, time out, sign out), calling an operation off, an addition to a signed operation note or anaesthetic record, and withdrawing a stay write their audit entry as the last statement of the same database transaction, which has 30 seconds.
- **Found sound.** Refusals, their words and their status codes are unchanged; a refusal is thrown before the entry and nothing is half-written. Nothing runs after the entry in any of the five, and no plain audit write is reachable inside them. The only callers are the server actions, outside any transaction; confirming a death calls operations off with its own update, not through this function. No new lock cycle: each step takes its rows first (the patient and then the operation at the sign in, the operation alone otherwise, the stay for a withdrawal) and the trail's lock last, and the holder of the trail's lock never waits for a row.
- **Tests found sound.** The fault test alone would also pass on the old code; the check after it that the row is unchanged is what proves the rule, and each of the seven cases has one. The transaction-number check cannot match by coincidence. On the two addition tables it is right only while one addition exists, which is where it stands. Each of the five rules switched off fails a test.
- **Medium, older, wider, written down and not fixed.** A withdrawn stay is held while the withdrawal waits for the trail. A dose, a second check, a fluid entry or a handover charted in that wait reads the stay as open, waits for it, and is then saved on a withdrawn stay; a bill line can be added the same way. Before this change it needed the instant of the write. The care plan locks the stay and is not affected. The code's note says so and the roadmap has it as the next step.
- **Low, written down.** The older deadlock between confirming a death and the first save of a theatre note has a slightly wider window, because the operation is now held through the wait; one side is stopped, nothing is saved by it, and trying again works. A time out reads whether the patient has died without holding the patient, so a death confirmed during its wait does not stop it. Work behind a held patient, operation or stay still gives up after five seconds, and calling an operation off is now a transaction that can fail to start when the database is busy, with nothing saved.
- **Small point, applied.** Two variables in the pause's code had the same name.
- **No test.** A fluid entry, dose or handover charted while a withdrawal waits; the 30-second limit.
- Not read by anyone independent: the changes made after the read (the reworded note in the code and the renamed variable). Codex was asked on the pull request; its result is recorded there.

## Known limits

- **Pieces of a scan file wait in the database, unfiled, for up to six hours.** They are patient images outside any record: tied to the person who sent them and the patient they are for, readable by nobody through the app, left out of backups, and removed when the file is filed or refused, within an hour of being six hours old, and at every start. They are not sealed while they wait.
- **An upload in progress holds the idle sign-out off**, for at most two hours after the last key or touch.

- **Scan files pass through the server's memory whole.** A file of 64 MB costs about four times that for a moment when it is filed or read. Large files are handled one at a time and a bounded number may be arriving or leaving, but the bound is counted in one server process, is not shared between instances, and the worst case was worked out, not measured. Whoever may file or see images can keep the places busy for minutes (see the fiftieth review).
- **A clip is read for what its header says, and played by what it states.** Enhanced multi-frame files are refused, not interpreted. A recorded speed is claimed only from Frame Time. The viewer is not a cardiology or angiography workstation: no measuring, and no guarantee that every frame of a fast clip is seen.
- **The fingerprint of a stored image says it has not changed since it was filed, and nothing more.** It does not cover the report, a deleted image, or a picture copied over another of the same study; a file is checked when opened, not in a sweep; and it rests on `DATA_KEY` and on the audit trail's start-up entry. See "The fingerprint of a stored file" in [RADIOLOGY.md](RADIOLOGY.md).

- **Scan files are decoded on the server and in the browser.** Since 1.41 that includes JPEG data, decoded by jpeg-js for lossy files and by this project's own code for lossless ones, after a strict walk of the stream. A bit changed inside a file before it arrives cannot be detected (one changed after filing is caught by the fingerprint, since 1.42), and a full upload of worst-case files costs the server about 80 seconds of work, spread so that other requests are still served.

- **The test for server functions asks about ids and switches by name.** Since 1.28.2 every server function checks the ids (arguments named `id` or ending in `Id`) and true/false switches it is handed, and a test that reads the source fails if one does not. Text arguments under other names (a day, a status, a price code, a billing handle) are read by each function's own rules; the two reviewers of 1.28.2 read them by hand. A new function that takes a record's key under another name would not be caught by the test. Because the audit entry was what failed, the audit trail cannot show whether the weakness closed in 1.28.1 was ever used before then.
- **The death record.** It is the clinic's own note that a patient has died, recorded by one member of staff and confirmed by another on what they were told; nothing checks it against a certificate or a registry. Until the second person acts, reminders have stopped but the portal is open and visits are booked. A clinic with one clinician and no other staff cannot confirm at all. The dates compare by the server's calendar day (`TZ`).
- **The recall list.** The desk learns that a patient is due a visit, which for most patients means a long-term medicine or a long-term condition; it is not told which. A message that a visit is due names nothing clinical, but its arrival on a shared phone says the patient attends the clinic, as an appointment reminder does. Overdue checks are up to five minutes old. A death is known to the system only when a hospital stay is ended as "died".
Read these before using real data.

- **The medicines round reads a prescription from its fields when it has them, and otherwise from its words.** Since 1.5 a prescription can be written as dose, route, frequency and times of day, and the round then follows those times. One written in words is still read from the words: wording it cannot read is shown as "no timing on the prescription" and is never called due or overdue. A time of day nobody recorded stays on the round for 24 hours until someone records what happened to it; after that only the dose history shows the gap. Records made before 1.6 name no time and are matched to the time whose window had opened when they were written. Nothing here replaces the nurse's check of the prescription.
- **The second check for high-alert medicines matches names, and trusts the clinic's list.** It knows the classes in `src/lib/clinical/nursing.ts` (from the ISMP and WHO lists), the brand names the safety rules map, and the clinic's own medicine list. Since 1.5 a name none of them knows is handled as high-alert until a prescriber or pharmacist says what it is, so an unknown brand no longer passes silently. What remains: a pharmacist or physician who enters the wrong ingredient for a brand makes the system check the wrong thing until the entry is corrected (every change is in the audit log), and a misspelling of a known generic is treated as unknown, not corrected. No licensed list of Indian brands is included (see OWNER-DECISIONS.md, item 5).
- **A laboratory report in words is shown, not interpreted.** The system does not read a culture or decide whether it is urgent; it shows the organisms and the S, I or R the laboratory sent, holds no breakpoint tables, and makes sure a physician marks it read. A result the laboratory never sent, or sent for a patient it could not match, is not known to the system. A result sent with no order number, in a message that names several orders, is filed on the chart but linked to no order. Each machine interface takes at most `INTERFACE_MAX_PER_MINUTE` messages a minute (120 unless changed) and answers 429 beyond that, counted in one server's memory; each message is size-limited and the lists are paged with their true totals.
- **The imaging key is one shared secret**, like the laboratory key. Whoever holds `DICOMWEB_API_KEY` can file images for any patient whose record number and date of birth they know. The interface acts with a nurse's rights to file images because roles belong to people.
- **The analyser bridge (MLLP) has no encryption and no sign-in**: that is the protocol. It listens on this machine only unless `MLLP_HOST` is changed. Never expose it beyond a private laboratory network.
- **The backup script holds the database password in its environment** while it runs (not on a command line since 1.4). Run it on a server only administrators can sign in to. If Node is not installed it falls back to the old behaviour and says so.

- **Administrator trust.** Since 1.5 a new account, a password reset and removing two-step sign-in each need a second person (a different administrator or a physician), and the one-time password is split between the two. What remains: two people acting together can still do anything; while a clinic has only one administrator and no physician, that person acts alone (the audit log says so), and an approver account they opened alone at that time is only as trustworthy as they are, which is why it is marked "opened by one person" on the accounts list and should be checked by the next administrator; and anyone with command-line access to the server can confirm a request or remove two-step sign-in with a script (audited). There is no reset by email or SMS.
- **Two-step sign-in is required for staff unless it is turned off** (`REQUIRE_STAFF_2FA=false`), which the System tab shows as a warning. Patients' portal accounts are not required to use it.
- **Lost key or locked-out administrators.** `npx tsx --env-file=.env scripts/reset-two-factor.ts person@clinic.example` turns two-step off for one account from the server's command line. It needs database access, is written to the audit log, and is the way out when a clinic has only one administrator and the two-administrator rule holds a reset. `scripts/confirm-account-request.ts person@clinic.example` confirms a waiting request the same way when no second person can be reached.
- **The encryption key matters.** Two-step secrets, audit fingerprints and (since 1.42) the fingerprints of stored images use a key derived from `DATA_KEY` (required in production; in development it falls back to `NEXTAUTH_SECRET`). Losing or changing it makes stored two-step secrets unreadable (people set it up again) and makes the audit check report every earlier entry as altered. Set `DATA_KEY` once, back it up, keep it out of the database.
- **Reference documents are trusted input.** Whoever may add documents (physicians only) controls what the library quotes. The quote check stops invented text, not a misleading document.
- **Imaging drafts.** With an image model configured, pictures go to that model's endpoint. They are refused for a non-local endpoint unless `AI_ALLOW_PHI_TO_CLOUD` is set. Pictures can carry burned-in names; nothing removes them.
- **Role-wide access.** Any clinician can open any patient's chart (it is audited and visible to the patient) unless a physician has restricted that record. There are no care teams.
- **Restricted records are not hidden from every list.** A restricted patient still appears by name on the ward board, the deteriorating-patient list (with the score), the results list (without the result), the message inbox (with the urgency of a message; since 1.15 without what it says) and the appointment schedule (since 1.15 without the reason for the visit, for clinicians). The billing desk sees the names of services it bills. The laboratory and pharmacy queues show what their task needs. The front desk sees the reason for a visit it books and the registration details: it has to be able to book.
- **The laboratory key is one shared secret.** Whoever holds `HL7_API_KEY` can file results for any patient whose record number and date of birth they know. Give it to one system, rotate it if that system is replaced, and keep the endpoint behind the proxy.
- **The first administrator's one-time password is written to the server log.** Change it at once and treat that log as sensitive.
- **Dictation sends the recording to the configured speech service.** Keep that service on your own network; nothing checks that `AI_STT_URL` is local.
- **The DICOM viewer is not a certified display and the parser reads untrusted files.** Limits and refusals are in place and tested with crafted files, but the parser library has not had a security audit here.
- **Lockout can be used to annoy.** Five wrong passwords lock a known email for 15 minutes.
- **Rate limit is per server process** and trusts the address your reverse proxy appends. Run behind exactly one proxy you control, or adjust `src/proxy.ts`.
- **Encryption at rest** is a database and disk setting, not something this application does. **Backups** are a script you run (`scripts/backup.sh`, which proves the restore); the file is encrypted only when `BACKUP_PASSPHRASE` is set, and a lost passphrase means a lost backup.
- **TLS** must be provided by your reverse proxy. The app sends HSTS but does not terminate HTTPS.
- **Audit log is in the same database** as the data. The chain makes a silent edit by a database administrator detectable, but someone holding both database access and the server's key could rebuild it, and the newest entries can be cut off the end without a break in the chain. Since 1.4 the audit check gives a receipt to keep outside the system, and each backup saves one: checking the log against a receipt shows whether anything up to that entry was removed or rewritten. Entries written after the latest receipt are not covered, and a receipt only helps if someone keeps it elsewhere and checks. Ship the log to append-only storage for stronger guarantees.
- **The idle timer runs in the browser.** The server-side limit is the 8-hour absolute one.
- **Inline styles are allowed by the CSP** (`style-src 'unsafe-inline'`) because the chart library needs them.
- **The Docker stack was run without TLS, a proxy or the AI container.** See [DEPLOYMENT.md](DEPLOYMENT.md), "What was run".
- **Free text can still identify someone.** Masking before a non-local AI call covers the identifiers we know and common patterns; a relative's name or a village mentioned in a conversation is not caught. Prefer the local model.
- **The Hindi and Telugu dosing lines are fixed phrases that no native-speaking clinician has reviewed.** They are printed only beside the English line, only for prescriptions written as fields, and the sheet says so. Free text is never translated.
- **Reminders by SMS and WhatsApp.** The system keeps each patient's answer and refuses to record a message where there is no current yes for the number on the record. It does not send the message: a person does, from the clinic's own phone, so the system cannot stop a message that should not go, cannot know one arrived, and the number and the text pass to the mobile operator or to Meta. A landline typed with no gap after its area code cannot be told from a mobile written with a leading 0, and a foreign mobile of ten digits or fewer is refused. The words a patient is told before agreeing were written by the developers, in English, and have not been read by a lawyer; no compliance with the DPDP Act is claimed.

## Reporting a problem

Open a private security advisory on the GitHub repository rather than a public issue.
