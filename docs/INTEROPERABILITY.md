# Interoperability

What Sanativa can exchange with other systems today. Everything listed under "works" was run; everything else is listed as not built.

## FHIR R4 (read only)

| What | Where |
| --- | --- |
| Capability statement (public) | `GET /api/fhir/metadata` |
| Whole record of one patient | `GET /api/fhir/Patient/{id}/$everything` |
| One kind of resource for a patient | `GET /api/fhir/Patient/{id}/{Type}` |
| A patient's own copy | "Download my record" in the portal |

Types: Patient, Observation (vitals and results, LOINC coded where the catalogue has a code), Condition (ICD-10), AllergyIntolerance, MedicationRequest, MedicationDispense, Immunization, Encounter (visits and hospital stays), ServiceRequest (test orders), ImagingStudy and DiagnosticReport.

The caller must be signed in with a role that may export clinical data; a restricted record answers 423 until a reason is given. There is no search, no write, and no SMART-on-FHIR app launch.

## HL7 version 2.5.1

| Direction | Message | How |
| --- | --- | --- |
| In | `ORU^R01` laboratory results | Paste on the Laboratory page, or a laboratory system sends `POST /api/hl7` |
| Out | `OML^O21` laboratory order | "Download as an HL7 order message" on each order |
| Out | `ADT^A01`, `A02`, `A03` admit, transfer, discharge | Download from a hospital stay |
| Out | `ACK` | The answer to every inbound message |

**Inbound interface.** Set `HL7_API_KEY` (32 or more characters). The sender posts the message as the request body with `Authorization: Bearer <key>`. The answer is an HL7 acknowledgement: `AA` accepted (also for a message already received, so a resend is harmless), `AR` rejected with the reason (unknown patient, date of birth mismatch, malformed message), `AE` if the server failed. Without the setting the address answers 404. Results are matched to the patient by record number **and** date of birth, attached to the open order when the order number is echoed, checked against the test catalogue's units, and critical values are flagged like results typed at the bench.

Transport is HTTPS only. The classic MLLP socket that many laboratory analysers speak is not built; an interface engine such as Mirth Connect can bridge MLLP to this address.

## DICOM

Import of DICOM Part 10 files through the browser, described in [RADIOLOGY.md](RADIOLOGY.md). No network services (C-STORE, query/retrieve, DICOMweb).

## Terminology

ICD-10 search for conditions, a local drug list for prescribing, and LOINC codes on the laboratory catalogue. No SNOMED CT (it needs a national licence).

## ABDM / ABHA (India)

The ABHA health account number is stored on the patient and validated for format. **Nothing else of ABDM is built**: no ABHA creation or verification, no Health Information Provider or User role, no consent manager. That needs the clinic to register in the ABDM sandbox and obtain a client id and secret, then pass certification; the steps are in [ROADMAP.md](ROADMAP.md).

## How it was tested

14 unit tests for the HL7 builders and parser; database tests for import, duplicates and the order link; a browser test that posts a result to `/api/hl7` with a wrong key (401), the right key (`AA`), a repeat (`AA`, nothing added) and an unknown patient (`AR`), then checks the result on the chart; and the access test for every role. No message was exchanged with a real laboratory system, scanner or national gateway.
