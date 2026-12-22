# Benchmark: other platforms and open models

Research done on 22 December 2026 by AI research assistants reading public web pages, mostly through search summaries. Treat every row as a pointer to check, not as a verified fact. "Not verified" means we could not confirm it, not that it is absent. Where Sanativa stands against each gap is tracked in [STATUS.md](STATUS.md).

## 1. What other platforms offer

| Capability | Who has it | Source |
| --- | --- | --- |
| Ambient notes and dictation | Epic (AI Charting, Feb 2026); Oracle Health (ambient and dictation); athenahealth (several scribes); eClinicalWorks (Sunoh); Eka Care and HealthPlix (Indian languages, vendor claims) | [Epic](https://www.healthcaredive.com/news/Epics-AI-Charting-goes-live/879727/), [Sunoh](https://www.eclinicalworks.com/sunoh-ai-medical-scribe-technology-for-clinical-documentation/), [Eka](https://eka.care/s/for-doctors/ai-enhanced-emr) |
| Decision support, drug safety | Eka (interaction alerts); HealthPlix; OpenEMR (rules, reminders) | [OpenEMR](https://www.open-emr.org/wiki/index.php/OpenEMR_Features) |
| Early warning models | Epic (Sepsis Model, Deterioration Index) | [validation study](https://pmc.ncbi.nlm.nih.gov/articles/PMC11544488) |
| Imaging | Bahmni (DCM4CHEE archive, modality worklist) | [Bahmni](https://bahmni.atlassian.net/wiki/spaces/BAH/pages/1474232338/Setting+up+sync+between+Bahmni+and+DCM4CHEE) |
| Knowledge assistant with citations | Health systems add OpenEvidence to Epic (third party); athenahealth "Sage" answers chart questions | [OpenEvidence](https://www.healthcareitnews.com/news/northwestern-medicine-integrates-openevidence-epic) |
| Patient portal | Epic MyChart; athenahealth; OpenEMR | [Epic](https://www.epic.com/epic/post/epic-ai-charting-rolls-out-alongside-an-expanding-set-of-built-in-ai-capabilities/) |
| Interoperability | OpenEMR (FHIR); Bahmni (FHIR R4, ABDM per its docs, HL7 orders to imaging); Eka and Practo (ABDM, vendor claims) | [Bahmni](https://bahmni.atlassian.net/wiki/x/AQBTvQ) |
| Lab, pharmacy, beds, billing | Bahmni (lab, beds, billing through Odoo); OpenEMR (billing, dispensary); Practo Ray (billing, inventory) | [Bahmni](https://bahmni.atlassian.net/wiki/spaces/BAH/pages/2392073) |
| Security | OpenEMR (TOTP, U2F); Epic (break-the-glass with reason and password); patient-visible access logs in Oracle's portal and some MyChart sites | [OpenEMR MFA](https://www.open-emr.org/wiki/index.php/Multi-factor_Authentication), [Oracle](https://docs.oracle.com/en/industries/health/health-patient-portal/hppug/view-access-logs.html) |
| Price (third-party figures) | Epic through a host hospital: thousands of dollars up front plus hundreds per provider per month. Sunoh: about $149 per user per month. Indian solo-clinic EMRs: roughly ₹1,000 to ₹2,000 per month | [Epic cost](https://www.blaze.tech/blog/epic-ehr-cost-for-small-practice), [India](https://www.docindia.org/guides/clinic-management-software-cost-india/) |

### ABDM / ABHA, for an integrator

- Milestone 1: create, verify and link ABHA; Scan and Share. Milestone 2: provide records with consent as FHIR bundles. Milestone 3: request records.
- Needs a sandbox client id and secret, facility (HFR) and clinician (HPR) registration, a CERT-In empanelled security audit, a sandbox exit demo to the National Health Authority, then production keys ([unofficial guide](https://www.getastra.com/blog/compliance/abdm-compliance-checklist/)).
- **The clinic owner must register and pass the audit. Code alone cannot complete this.**

### Where incumbents are weak (differentiation)

1. **Cost.** Incumbent AI is usually priced per user per month. A local free model has no bill.
2. **Alert fatigue.** Drug-interaction alerts are overridden 55 to 98% of the time ([scoping review](https://experts.arizona.edu/en/publications/overriding-drug-drug-interaction-alerts-in-clinical-decision-supp/)). Fewer, tiered, explained alerts matter more than more alerts.
3. **Opaque prediction.** Epic's sepsis model scored AUC 0.63 in an external validation against a claimed 0.76 to 0.83, missing 67% of cases ([2021](https://pmc.ncbi.nlm.nih.gov/articles/PMC8218233)). The open NEWS2 score did slightly better than Epic's Deterioration Index in US inpatients (0.831 against 0.808, [2024](https://pmc.ncbi.nlm.nih.gov/articles/PMC11544488)). Epic says newer versions perform better. This does not validate NEWS2 for outpatient clinics.
4. **Omissions in AI notes.** Studies report omission as the most common AI-scribe error ([JMIR 2025](https://www.jmir.org/2025/1/e64993)). Quoting sources limits invention, not omission, so both need a check.
5. **Indian languages.** Speech recognition fails on code-mixed clinical speech ([audit](https://arxiv.org/abs/2512.10967)).

A patient-visible access log is **not unique** to Sanativa: Oracle's portal and some MyChart sites have one.

## 2. Open models that can run on one PC

Assumes one consumer GPU with 8 to 16 GB of memory and Ollama. Memory figures are estimates. Nothing here was downloaded or run by the researcher.

| Role | Candidates | Licence and conditions | Evidence and limits |
| --- | --- | --- | --- |
| Medical text | `medgemma2:e4b` (6.6 GB) | Google HAI-DEF terms; **using it means accepting them** | MedQA 82 to 84 (author and one independent audit). The audit found greedy decoding broke its thinking mode, so test before using temperature 0 |
| | `gemma4:e4b`, `gemma4:12b`, `qwen3.5:9b` | Apache-2.0 | Broad language coverage; no medical score found |
| Images | `medgemma2:e4b` | HAI-DEF | Chest X-ray classification macro F1 86; no CT or MRI results |
| | `medgemma1.5:4b` (3.3 GB) | HAI-DEF | CT macro F1 27, MRI accuracy 65: weak |
| | `qwen3-vl:8b`, general Gemma models | Apache-2.0 / Gemma terms | No medical evidence. One study found a general vision model detected none of the pneumothorax cases |
| | MAIRA-2, LLaVA-Med, CheXagent | research only | **Ruled out**: their authors forbid clinical use |
| Speech | Whisper large-v3 / turbo through `speaches` | MIT | 47% word error on Indian-English and 72% on Hindi doctor-patient audio in one study; can invent unspoken text |
| | Indic-Transcribe, Parrotlet-a, IndicConformer | gated, various | Indian languages; need a small wrapper to serve |
| Embeddings | `bge-m3` (1.2 GB), `qwen3-embedding:0.6b` | MIT / Apache-2.0 | Multilingual |
| | `nomic-embed-text` (274 MB) | Apache-2.0 | English only |

### What the authors say these models must not do

- MedGemma: outputs must not directly inform diagnosis or treatment without independent verification; the prohibited-use policy includes automated healthcare decisions.
- Whisper: not for high-risk decision contexts.
- A 2026 study of six vision models found 62 to 82% of generated chest X-ray reports contained invented findings.
- **Every image finding and every transcript needs a clinician's sign-off.** Sanativa enforces this in code: see [AI.md](AI.md).

### Not verified

Native radiology report drafting in any listed EHR; MFA in athenahealth, eClinicalWorks and the Indian products; official pricing of Indian vendors; current official ABDM steps and DPDP Rules dates; Hindi and Telugu quality of any of the models; real memory use and speed.
