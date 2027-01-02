# Interoperability

What Sanativa can exchange with other systems today. Everything listed under "works" was run; everything else is listed as not built.

## FHIR R4 (read only)

| What | Where |
| --- | --- |
| Capability statement (public) | `GET /api/fhir/metadata` |
| Whole record of one patient | `GET /api/fhir/Patient/{id}/$everything` |
| One kind of resource for a patient | `GET /api/fhir/Patient/{id}/{Type}` |
| A patient's own copy | "Download my record" in the portal |

Types: Patient, Observation (vitals and results, LOINC coded where the catalogue has a code), Condition (ICD-10), AllergyIntolerance, MedicationRequest, MedicationDispense, MedicationAdministration (doses given, held or refused during a stay), Immunization, Encounter (visits and hospital stays), CarePlan (the nursing care plan of a stay, one per need), Procedure (operations that took place, with side, surgeon, anaesthetist when one is named, and times, each implant as a `focalDevice` with its maker, device identifier (GTIN) when it was scanned, lot, serial number and expiry, the signed operation note and the signed anaesthetic record with what was added to each; an operation called off after a recorded anaesthetic is exported as not done, with the reason), ServiceRequest (test orders), ImagingStudy and DiagnosticReport.

The caller must be signed in with a role that may export clinical data; a restricted record answers 423 until a reason is given. There is no search, no write, and no SMART-on-FHIR app launch.

## HL7 version 2.5.1

| Direction | Message | How |
| --- | --- | --- |
| In | `ORU^R01` laboratory results | Paste on the Laboratory page, or a laboratory system sends `POST /api/hl7` |
| Out | `OML^O21` laboratory order | "Download as an HL7 order message" on each order |
| Out | `ADT^A01`, `A02`, `A03` admit, transfer, discharge; `A11` cancelled admission, for a stay withdrawn as entered for the wrong patient | Download from a hospital stay |
| Out | `ACK` | The answer to every inbound message |

**Inbound interface.** Set `HL7_API_KEY` (32 or more characters). The sender posts the message as the request body with `Authorization: Bearer <key>`. The answer is an HL7 acknowledgement: `AA` accepted (also for a message already received, so a resend is harmless), `AR` rejected with the reason (unknown patient, date of birth mismatch, malformed message), `AE` if the server failed. Without the setting the address answers 404. Results are matched to the patient by record number **and** date of birth, attached to the open order when the order number is echoed, checked against the test catalogue's units, and critical values are flagged like results typed at the bench.

Transport is HTTPS. For an analyser that only speaks the classic MLLP socket, run the bridge on the same machine as the application: `HL7_API_KEY=... node scripts/mllp-listener.mjs` (port 2575, `MLLP_PORT` to change). It forwards each framed message to `/api/hl7` and frames the acknowledgement back; it stores and decides nothing. MLLP has no encryption or sign-in, so the bridge listens on `127.0.0.1` unless `MLLP_HOST` is set, and must only ever face a private laboratory network. It passes its own framing self-test (`--self-test`, run in CI) and has not been connected to a real analyser.

**Units.** A result in the catalogue's unit is filed as it is. A result in a unit on the published list in `src/lib/clinical/units.ts` (for example creatinine in µmol/L) is converted, and the original value and factor are kept in the result's note. Any other unit is skipped and named in the acknowledgement.

Since 1.40 a unit that needs arithmetic (µmol/L, g/L, cells per microlitre) is converted only when the result line's LOINC code (OBX-3 with the coding system `LN`) is this record's code for the test, or the code that test carries in moles (14682-9, 14771-0, 14647-2, 39469-2). The test is matched by name, and a name does not say which sample was measured. With another code, a local code or none, the result is not filed: it goes to the clinicians' list with its value and unit. A unit that is only another name (mEq/L for mmol/L, 10^9/L for 10^3/µL) is filed whatever the code. A result filed under a LOINC code that is not this record's carries a note naming it.

**Results in words (since 1.5).** A culture, a microscopy report or any other result that is not a number is filed whole as a report, one for each test requested (`OBR`), up to 8,000 characters. An organism (`OBX` of type `CE` or `CWE`) is listed with the sensitivities the laboratory reported for it. A sensitivity panel is linked to its organism by the parent result in `OBR-26` (sub-id first, then the organism's name); where a message names more than one organism and does not say which a sensitivity belongs to, it is shown under "organism not named" and the report is marked, never guessed. `S`, `I`, `R`, `SDD` and `NS` are shown exactly as sent with the MIC beside them: the system holds no breakpoint tables and interprets nothing. The specimen is read from the `SPM` segment sent under that test (or, failing that, `OBR-15`); an `SPM` sent ahead of every test covers the whole message, and one sent under a sensitivity panel belongs to the culture whose organism the panel names. A preliminary report or number (`OBX-11` = `P` or `S`, or a line with no status under a test whose `OBR-25` is not final) is marked as such and does not close the order. Every report waits on "Results to review" until a physician marks it read. The bench can also type a report against an order on the Laboratory page.

**Results that cannot be filed.** A number the laboratory did not give as one (">14", "<0.01"), a result in a unit that is not converted, or one not marked final is not put in the results table. It is not lost either: each one is named in the acknowledgement, kept with the laboratory's text, and shown to clinicians on "Results to review" and on the patient's chart until a physician records what was done. A message in which nothing can be filed is answered with a rejection (`AR`, HTTP 400), so the laboratory knows, and the clinicians are told as well. Sending the same message again adds nothing.

## DICOM

Import of DICOM Part 10 files through the browser, and receipt from a scanner gateway or PACS over DICOMweb, both described in [RADIOLOGY.md](RADIOLOGY.md).

**DICOMweb store (STOW-RS, PS3.18 section 10.5).** Set `DICOMWEB_API_KEY` (32 or more characters). The sender posts `multipart/related; type="application/dicom"` to `POST /api/dicomweb/studies` with `Authorization: Bearer <key>`, one study per request, at most 200 images of 64 MB each and 72 MB in all (8 MB a file until 1.44); a request of 16 MB or more, or one that does not state its length, is filed in its turn, and when three such requests are already arriving or waiting the answer is 503 with `Retry-After`; a larger study is sent in several requests and joins the same study. Every image must carry the record number (0010,0020) and date of birth (0010,0030), and both must match one patient, or nothing is stored (409). The answer is DICOM JSON listing the stored instances. A repeat stores nothing twice. No query or retrieve (QIDO-RS, WADO-RS) and no C-STORE; a free gateway such as Orthanc can receive C-STORE from a scanner and forward over DICOMweb, and must be set to send uncompressed images.

## Terminology

ICD-10 search for conditions, a local drug list for prescribing, and LOINC codes on the laboratory catalogue. No SNOMED CT (it needs a national licence).

## ABDM / ABHA (India)

The ABHA health account number is stored on the patient and validated for format.

**Checking an ABHA number (since 1.6).** Under a patient's registration details, front-desk staff, nurses and physicians can send a code to the phone linked to the ABHA number and enter the code the patient reads out. The answer is compared with the registration and differences in name, date of birth and sex are listed in plain words; nothing on the record is overwritten. The check, and how it was made, is stored on the patient and audited; it is cleared when the number is changed. Five code requests a minute per person.

| `ABDM_MODE` | What happens |
| --- | --- |
| `off` (default) | The check is not shown. |
| `mock` | Practice mode. Nothing leaves the machine; the code is shown on screen; the record says "Practice check. No real verification has been made." |
| `sandbox` | Calls the ABDM sandbox with `ABDM_CLIENT_ID` and `ABDM_CLIENT_SECRET` (the app refuses to start in this mode without them). |

**Not verified:** the sandbox client has never been run against ABDM. Its request shapes (gateway session, public key, RSA-OAEP encryption of the number and the code, the version 3 sign-in paths) come from third-party descriptions and are tested against a stand-in only. The first real run needs the owner's credentials: see [OWNER-DECISIONS.md](OWNER-DECISIONS.md), item 4.

**Not built:** creating an ABHA, the Health Information Provider and User roles, linking care contexts and the consent manager (milestones M2 and M3). Those need a public web address that ABDM can call back, and certification before production.

## How it was tested

14 unit tests for the HL7 builders and parser; database tests for import, duplicates and the order link; a browser test that posts a result to `/api/hl7` with a wrong key (401), the right key (`AA`), a repeat (`AA`, nothing added) and an unknown patient (`AR`), then checks the result on the chart; and the access test for every role. No message was exchanged with a real laboratory system, scanner or national gateway.
