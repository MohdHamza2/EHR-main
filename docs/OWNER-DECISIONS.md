# Decisions that need the owner

Everything else in the project proceeds without you. These need a person: a download you approve, terms you accept, or a registration in your name. No terms have been accepted and nothing has been registered on your behalf.

**Where each one stands (24 December 2026, after your decisions of that day):** 1 speech model: downloaded and measured in English; Hindi and Telugu still need test recordings. 2 sample scans: downloaded and read. 3 medical image model: not downloaded, waiting for you. 4 ABDM: built in practice mode, waiting for your registration. 5 Indian medicine names: importer ready, waiting for you.

Researched on 23 December 2026 from the publishers' own pages. Sizes and versions change: read the linked page before acting. Items marked *unverified* came from third-party sources or could not be confirmed on an official page.

---

## 1. Speech-to-text model (for dictation): done for English; Hindi readable, Telugu not usable with this model

**Your decision (24 December 2026).** Whisper `large-v3-turbo`, quantised q5_0, run locally with `whisper.cpp`.

**What was downloaded**, to `Downloads\sanativa-speech` (outside the project, nothing committed):

| File | From | Size |
| --- | --- | --- |
| `whisper-bin-x64.zip` (release b5907, the build for a PC without a graphics card) | https://github.com/ggml-org/whisper.cpp/releases | 9.2 MB |
| `ggml-large-v3-turbo-q5_0.bin` | https://huggingface.co/ggerganov/whisper.cpp | 574 MB |
| `test-audio-fleurs\` : 10 Hindi and 10 Telugu recordings with their words, `ATTRIBUTION.txt` (approved 25 December 2026) | https://huggingface.co/datasets/google/fleurs (validation split, first ten rows of each language) | 14 MB (I had estimated a few MB; the recordings are stored uncompressed) |

The runtime and the model are MIT licensed; the FLEURS recordings are CC BY 4.0 (Google Research). None needed an account. Audio stays on the machine.

**Measured on those recordings (25 December 2026):** with the language chosen, Hindi 30% of words wrong and readable; Telugu 90% of words wrong and not usable. Details in [AI.md](AI.md). A better Telugu model would be a new download and needs your approval when I propose one.

**What changed in Sanativa.** The browser now turns a recording into plain 16 kHz WAV before sending it, so the speech server needs no converter (no ffmpeg). The notes screen has a "Language spoken" choice. Speech has its own time limit of five minutes.

**To run it** (from the `runtime\Release` folder; one line):

`whisper-server.exe -m ..\..\model\ggml-large-v3-turbo-q5_0.bin -l auto -t 16 --host 127.0.0.1 --port 8177 --inference-path /v1/audio/transcriptions`

and in `.env`: `AI_STT_URL="http://127.0.0.1:8177/v1"`. Use `-t` equal to about three quarters of the processor's cores.

**What was measured** (`scripts/eval-speech.ts`, this PC, no graphics card used):

| Language | Recordings | Result |
| --- | --- | --- |
| English | 6 clinical sentences spoken by Windows' built-in voices (synthetic, clear, no accent or background noise) | every word recognised, medicine names included. Raw word error rate 23%, all of it numbers written as digits and "mg" for "milligrams" ("five hundred milligrams" came back as "500 mg"). About 14 seconds a clip with the language guessed, about 7 seconds of work for each 30 seconds of speech. |
| Hindi | none | **not measured** |
| Telugu | none | **not measured** |

This is a first check, not an accuracy figure for a clinic: six synthetic sentences say nothing about real voices, accents, two people talking, or a noisy room.

**Why Hindi and Telugu are not measured.** This PC has no Hindi or Telugu voice, and no recordings with known words were approved for download. Published figures for this model put Telugu well behind Hindi and English (*unverified*, from third-party tables).

**Your step, if you want them measured.** Approve a small download of read sentences with their written words, for example 10 Hindi and 10 Telugu clips from Google's FLEURS set (CC BY 4.0, a few MB, from https://huggingface.co/datasets/google/fleurs). I then run the same measure with and without the language given and report it here. If Telugu turns out too weak, the alternative is AI4Bharat IndicConformer (MIT, but it needs a Hugging Face login and sharing contact details, which would be yours to do).

**Still needed before anyone relies on it:** a measure on the clinic's own recordings (see the roadmap). A faster build that uses a graphics card exists (735 MB, same releases page); it was not downloaded.

---

## 2. Licensed sample scans: done

**Your decision (24 December 2026).** The de-identified TCIA sample set and pydicom's test files.

**What was downloaded**, to `Downloads\sanativa-sample-data` (outside the project, each folder with its licence and an `ATTRIBUTION.txt`):

| Set | Licence | Files | Size |
| --- | --- | --- | --- |
| TCIA "Pseudo-PHI-DICOM-Data", de-identified set: one X-ray (CR), one CT and one MR series, patients Pseudo-PHI-006, -011 and -021 | CC BY 4.0 | 22 | 5.4 MB as downloaded |
| pydicom test files: `CT_small`, `MR_small`, `MR_small_implicit`, `MR_small_bigendian`, `ExplVR_BigEnd`, `MR_small_RLE`, `JPEG2000`, `liver_1frame`, `rtdose_1frame` | MIT (see the licence file kept beside them) | 9 | 0.13 MB |
| Added 1 January 2027 for colour and JPEG (1.41), under the same decision: 18 more pydicom test files, among them `JPEG-LL`, `JPEG-lossy`, `JPGLosslessP14SV1_1s_1f_8b`, `US1_UNCR`, `color-pl`, `color-px`, `SC_rgb` and its JPEG twins, `MR_small_jpeg_ls_lossless`. Some come from pydicom's second store, pydicom-data | MIT (both licence files kept beside them) | 18 | 2.1 MB |
| Added 2 January 2027 for clips (1.43), under the same decision, in their own folder `pydicom-multiframe`: 17 more pydicom test files from the same two stores, among them two real ultrasound clips (`color3d_jpeg_baseline`, 120 frames; `examples_ybr_color`, 30 frames), 2-frame colour files uncompressed and RLE-packed, and enhanced CT and MR files | MIT (both licence files kept beside them) | 17 | 8.2 MB |

**What they showed** (`npx tsx scripts/check-dicom-samples.ts <folder>`):

- All 22 real scans are read: the 1760 x 1760 X-ray, both CT images and all 19 MR slices, with sensible value ranges and windows.
- The same MR slice stored three ways (explicit, implicit and RLE-packed) gives exactly the same values, which checks the RLE reader added in 1.6 against a file this project did not write.
- Five files are refused with a plain reason, as intended: two in the retired big-endian form, one JPEG 2000, one with 1 bit per value and one with 32.
- Since 1.43, of the 17 files added for clips, 7 are read and 10 refused with the reason. The 120-frame ultrasound clip is read to its last frame, and three of its frames match ffmpeg's decoding to within 3 in 255. The RLE-packed colour clip equals its uncompressed twin in both frames.
- Since 1.41, of the 27 library files, 19 are read (colour ultrasound stills, JPEG and JPEG Lossless among them) and 8 refused with the reason. A JPEG Lossless colour file gives exactly the values of its uncompressed twin.

**One thing for a lawyer, before the app is given to anyone outside the clinic:** since 1.41 the app ships one outside decoder (jpeg-js), whose licence asks that its notice travel with the software. The notice is in `THIRD-PARTY-NOTICES.md`; whether that file is enough for the way the app is distributed is a legal question.

**Not done:** nobody compared the pictures with a diagnostic workstation, and they were not looked at in the viewer by a radiologist. The attribution TCIA asks for is in `ATTRIBUTION.txt` and in [RADIOLOGY.md](RADIOLOGY.md).

---

## 3. Medical AI model licence (image drafts)

**What it is for.** The optional "AI draft" for imaging reports is switched off. Turning it on needs a medical image model, and its terms must be accepted by you, not by me.

**Recommendation.** `medgemma1.5:4b` (Google, about 3.3 GB through Ollama), used only to draft text that a physician rewrites and signs. It runs on a PC with 16 GB of memory; speed without a graphics card is not stated by the publisher.

**What you would be agreeing to** (Health AI Developer Foundations terms, last changed 15 November 2024, plus a prohibited-use policy):
- You may use, modify and redistribute it if you pass the terms on.
- Using it in the diagnosis or treatment of patients needs whatever health-regulatory authorisation applies. In India that question (CDSCO, software as a medical device) was **not researched** and needs legal advice before any clinical use.
- Automated healthcare decisions are forbidden. This matches how Sanativa already works: the model only drafts, a physician signs.
- You are responsible for the output and indemnify Google; Google may end the licence.
- The publisher describes it as a starting point for developers, not a clinical tool.

**Alternatives looked at.** LLaVA-Med: research use only, cannot be deployed. CheXagent-2-3b: MIT, chest X-rays only. Meditron and OpenBioLLM: text only, and both advise against patient care. RadFM: no licence shown.

**Cost.** Free. **Your steps:**
1. Read https://developers.google.com/health-ai-developer-foundations/terms and the prohibited-use policy linked from it.
2. If you accept, run `ollama pull medgemma1.5:4b` yourself. With Ollama there is no click-through: pulling and using it is the acceptance, which is why it must be you.
3. Tell me. I set `AI_VISION_MODEL`, and it stays an experiment until a radiologist has assessed it on the clinic's own studies.

---

## 4. ABDM / ABHA sandbox registration (India's health-data exchange)

**What it is for.** Verifying ABHA numbers and sharing records with a patient's consent. Sanativa stores the ABHA number and exports FHIR; the live connection needs credentials only the organisation can obtain.

**Where.** The old sandbox address now redirects to https://sandbox.nha.gov.in ; the exchange sandbox is https://sbxai.abdm.gov.in ; the current (version 3) documentation is https://docs.abdm.gov.in/docs/hiecm/v3

**What registering needs.** Organisation, product and contact details, an integration category, and acceptance of the sandbox terms. A committee approves it, then a client id and secret appear in the portal. You also need a public web address for callbacks and a test Aadhaar that can receive a one-time code. The fee, exact documents and approval time are not stated officially.

**What follows** (milestones): M1 create and verify ABHA; M2 share records as a provider; M3 fetch records with consent; M4 facility and professional registries.

**Going live** (official page updated 30 September 2026): functional testing by an empanelled agency, a review and demo, a security audit by a government-recognised auditor giving a "safe to host" certificate, an exit form that includes a **GST registration certificate** and a signed undertaking, a committee demo, then production keys.

**Cost and time.** *Unverified*: about ₹40,000 per milestone for functional testing (a forum post), the security audit extra, and six to nine months in total (a vendor's estimate). Treat these as rough until the agencies quote.

**Implication.** Production needs a GST-registered organisation. The sandbox itself can be used for building and testing first.

**What is built (1.6), without credentials.** A staff member at the front desk can check a patient's ABHA number by a code sent to the patient's phone; the answer is compared with the registration (name, date of birth, sex) and the check is recorded on the patient and in the audit log. It runs in three modes, `ABDM_MODE=off` (default), `mock` (practice: nothing is sent, the code is shown on screen, and the record says plainly that no real verification was made) and `sandbox`.

**What is not verified.** The sandbox client has never spoken to ABDM. Its requests follow third-party descriptions of the version 3 interface, because the official pages for the sign-in steps could not be read by this project; it is tested only against a stand-in. Expect corrections on the first real run.

**Your steps:**
1. Register at https://sbxai.abdm.gov.in in the organisation's name.
2. When the client id and secret arrive, put them in `.env` as `ABDM_CLIENT_ID` and `ABDM_CLIENT_SECRET` yourself (never paste them into chat), and set `ABDM_MODE="sandbox"`.
3. Tell me they are set. I then run the check against the sandbox with a sandbox ABHA number, correct the client where ABDM answers differently, and report what passes. Sharing records with consent (M2, M3) also needs a public web address for ABDM to call back.

---

## 5. A licensed list of Indian medicine names (added in 1.5, optional)

**Why it matters.** Since 1.5 a prescription whose medicine name the system does not recognise is questioned: the prescriber is asked for the active ingredient and whether it is high-alert, and on a ward an unclassified name is handled as high-alert. The system recognises generic names from its own safety rules and from the list the clinic keeps under Pharmacy → Medicine names. It ships with **no** list of Indian brand names, because no openly licensed one was found.

**What was looked at** (23 December 2026):

| Source | Finding |
| --- | --- |
| NRCeS "Common Drug Codes for India" (National Resource Centre for EHR Standards, C-DAC Pune) | The official mapping of Indian brands to ingredients, built on SNOMED CT. Free in India, but only after you register and accept the SNOMED CT Affiliate Licence. **Recommended.** |
| Brand lists on Kaggle and GitHub | Scraped from pharmacy websites; no licence to reuse them. Not used. |
| WHO ATC/DDD index, CDSCO lists, National Formulary of India | Copyright or no reuse licence; ATC needs a paid licence for use in software. Not used. |
| RxNorm (US National Library of Medicine) | Free for its prescribable content, but covers medicines sold in the United States, not Indian brands. Not used. |

**Cost.** None for use within India, a SNOMED member country. *Unverified*: the time the registration takes.

**Implication.** The licence is in your organisation's name and has conditions on redistribution, so the data file must not be committed to this repository or passed on.

**What the package is** (release notes of 31 August 2026, read on 24 December 2026). NRCeS publishes it in two forms. The "Flat Files Package" is seven tab-separated text files (substances, generic medicines, 93,911 branded medicines, 72,284 marketed names, suppliers, forms, routes) and is used under the `License.txt` inside it. The "Terminology Integrated Package" is the SNOMED CT extension and needs the SNOMED CT Affiliate Licence. Sanativa needs only the flat files. The column headings of those files are not published, so the importer finds columns by their headings and shows you its reading before it writes anything.

**Decided by the owner (24 December 2026):** prepare the importer now on made-up files; the owner will accept the licence and obtain the data personally.

**Your steps:**
1. Register at https://www.nrces.in and download the "Common Drug Codes for India (Flat Files Package)". Read and accept its `License.txt` yourself (if the site asks for the SNOMED CT Affiliate Licence as well, that acceptance is also yours).
2. Unzip it on this computer, outside the project folder.
3. Run `npx tsx --env-file=.env scripts/import-cdci.ts <that folder>`. It writes nothing: it prints which column it took for what, the counts and five examples. Send me that output if anything looks wrong.
4. If it looks right, run it again with `--write "CDCI flat files, <release date>"`. The import is written to the audit log. Names your pharmacist entered by hand are never overwritten. Keep the words before the comma the same for every later release ("CDCI flat files, <new date>"): that is how a later run knows it is the same list and takes out names the new release no longer has.

**Built and tested on synthetic files only.** The importer has not seen a real release; the first real run is the dry run in step 3.

**Until then** nothing is blocked: the pharmacist adds names by hand as they come up, each addition is logged, and unknown names stay safe by default.

## 6. A speech model for Telugu (AI4Bharat IndicConformer): needs you, nothing downloaded

**Why.** Whisper, the model in use, got about 9 Telugu words in 10 wrong on test recordings (item 1). AI4Bharat's IndicConformer is trained for Indian languages and is the candidate to try.

**What I checked on 26 December 2026**, without an account, from Hugging Face's public record of each model:

| Model | Licence tag | Access | Size |
| --- | --- | --- | --- |
| `ai4bharat/indic-conformer-600m-multilingual` (22 languages, ONNX files) | MIT | gated: Hugging Face asks you to sign in and agree to share your contact details with the authors before any file, even the description page, can be read | about 2.6 GB |
| `ai4bharat/indicconformer_stt_te_hybrid_ctc_rnnt_large` (Telugu only, NVIDIA NeMo file) | MIT | gated in the same way | about 1.6 GB |

I could not read the model's own description or any further terms, because they are behind that gate. So I have **not** confirmed that MIT is the only condition.

**Why this needs you.** Agreeing to an access condition and sharing contact details is an acceptance in your name. I will not do it, and I will not use your Hugging Face sign-in to do it.

**If you want to try it:**
1. Sign in at https://huggingface.co and open https://huggingface.co/ai4bharat/indic-conformer-600m-multilingual .
2. Read what the page asks you to agree to. If you agree, press the button to get access (approval is automatic).
3. Read the description page for any conditions beyond MIT, and tell me what it says about use.
4. Download the files yourself from the "Files" tab into `Downloads\sanativa-speech\indic-conformer` (about 2.6 GB), or tell me you have access and want me to plan the download with you.

**What I would then build (not built now).** The model does not run under `whisper.cpp`. It needs Python with `onnxruntime` and a small local server that offers the same `/v1/audio/transcriptions` address the app already calls, so nothing in the app changes except `AI_STT_URL`. I would measure it on the same 10 Telugu and 10 Hindi recordings before recommending it. Until then the dictation control keeps its warnings: Hindi must be read before saving; Telugu from Whisper is not usable and should be retyped.

**Cost.** Free. No account of yours is charged. Disk: about 2.6 GB plus Python packages.

## 7. A messaging provider, to send reminders without a person (added in 1.10, optional)

**What works without it.** Since 1.10 the clinic records each patient's agreement to reminders by SMS and by WhatsApp, and the front desk sends a reminder from the clinic's own phone through a link on the schedule, then records it. Nothing here needs an account or costs anything.

**What a provider would add.** Reminders that go out by themselves the day before, with a delivery status, and later reminders for refills and overdue care.

**Why it needs you.** Both channels need a registration in the clinic's name and both charge per message, so I have not registered or paid for anything.

- **SMS in India:** business SMS has to be registered on an operator's DLT platform under TRAI's rules: the clinic as the sender, a sender name, and each message wording. A provider (an SMS gateway company) then sends through that registration.
- **WhatsApp:** the WhatsApp Business Platform from Meta needs a Meta business account that Meta verifies, a phone number kept for it, and each message wording approved; it is usually reached through a provider.

**What to do, when you want it.**

1. Decide which channel matters more for your patients. Most clinics start with one.
2. Pick a provider and read its current price list and terms yourself; prices change and I have not checked any.
3. Register in the clinic's name. Use a wording close to the one in `src/lib/patient-messages.ts` (`reminderText`), which says nothing clinical.
4. Put the provider's keys in the local `.env` file, never in a message to me, and tell me which provider it is. I then build the sending against its test mode, keep the same consent check, and add delivery status.

**Before real patients:** have a lawyer read the words a patient is told before agreeing (`MESSAGE_NOTICE` in the same file). They were written by the developers.

