# Decisions that need the owner

Everything else in the project proceeds without you. These need a person: a download you approve, terms you accept, or a registration in your name. Nothing here has been downloaded, accepted or registered on your behalf.

Researched on 23 December 2026 from the publishers' own pages. Sizes and versions change: read the linked page before acting. Items marked *unverified* came from third-party sources or could not be confirmed on an official page.

---

## 1. Speech-to-text model (for dictation)

**What it is for.** The dictation button on the notes screen already works with any speech service that speaks the common `/v1/audio/transcriptions` format. No speech model is installed, so today it is tested only against a stand-in.

**Recommendation.** Whisper `large-v3-turbo`, quantised (`ggml-large-v3-turbo-q5_0.bin`, about 547 MB), run with `whisper.cpp`. Both are free, MIT licensed, run on an ordinary PC without a graphics card, and need no account. Fallback for a slow PC: Whisper `small` (about 466 MB).

| Option | Licence | Download | Indian languages | Note |
| --- | --- | --- | --- | --- |
| Whisper large-v3-turbo (q5_0) | MIT | ~547 MB | Hindi usable; Telugu weak (*unverified* figures) | Best on a PC with no graphics card |
| Whisper large-v3 | MIT | ~2.9 GB | Same | Slow without a graphics card |
| Whisper small | MIT | ~466 MB | Lower accuracy | For weak PCs |
| AI4Bharat IndicConformer | MIT, but needs a Hugging Face login and agreeing to share contact details | 600M-parameter model | 22 Indian languages incl. Hindi and Telugu; no English | Consider later if Telugu matters; speed without a graphics card not stated |

**Cost.** Free. **Privacy.** Audio stays on the machine.

**Your steps** (about 15 minutes):
1. Download the Windows build of whisper.cpp from https://github.com/ggml-org/whisper.cpp/releases
2. Download `ggml-large-v3-turbo-q5_0.bin` from https://huggingface.co/ggerganov/whisper.cpp (no account needed).
3. Start it: `whisper-server -m ggml-large-v3-turbo-q5_0.bin -l auto --inference-path /v1/audio/transcriptions` (add `--convert`, which needs ffmpeg, to accept the browser's audio format).
4. Tell me it is running. I then set `AI_STT_URL`, measure it on recorded test sentences in English and Hindi, and report the error rate before anyone relies on it.

**Not confirmed:** whether whisper.cpp's server matches the format exactly; if it does not, the alternative is `speaches` (MIT, needs Docker), which does.

---

## 2. Licensed sample scans (to try the viewer on real anatomy)

**What it is for.** The DICOM viewer has only ever shown synthetic test images. Real, openly licensed scans would show whether it displays an X-ray, a CT series and an MRI series correctly.

**Recommendation.** Two sources, both free and with no agreement to sign:

| Source | Licence | Size | What |
| --- | --- | --- | --- |
| TCIA "Pseudo-PHI-DICOM-Data", **de-identified** set | CC BY 4.0 (credit the source) | 635 MB whole; one X-ray, one CT and one MR series is well under 500 MB | Real scans with identities removed |
| pydicom test files | MIT | A few MB | Small CT, MR and compressed samples |

- https://www.cancerimagingarchive.net/collection/pseudo-phi-dicom-data/ (use the de-identified set, not the "evaluation" set, which contains made-up patient details on purpose)
- https://github.com/pydicom/pydicom-data

**Cost.** Free. **Implication.** CC BY means the source must be credited wherever the images are shown or shared; they stay on this machine as test data and are never committed to the repository.

**Your step.** Reply "approve sample scans" and I will state each file's name, source and size, download only those, and test. Avoid `dicomlibrary.com` samples: no licence is stated.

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

**Your steps:**
1. Register at https://sbxai.abdm.gov.in in the organisation's name.
2. When the client id and secret arrive, put them in `.env` as `ABDM_CLIENT_ID` and `ABDM_CLIENT_SECRET` yourself (never paste them into chat).
3. Tell me they are set. I then build M1 against the sandbox and report what passes.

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
4. If it looks right, run it again with `--write "CDCI flat files, <release date>"`. The import is written to the audit log. Names your pharmacist entered by hand are never overwritten.

**Built and tested on synthetic files only.** The importer has not seen a real release; the first real run is the dry run in step 3.

**Until then** nothing is blocked: the pharmacist adds names by hand as they come up, each addition is logged, and unknown names stay safe by default.
