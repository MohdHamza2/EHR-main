# Sanativa Health EHR

An electronic health record for small clinics, built around one idea: **the AI may draft, but it must show its evidence, and safety decisions are made by published rules, not by a model.** It runs entirely on your own machine with a free local model, so there is no AI bill and patient data does not leave the building.

> **Status: working software, not a certified product.** Everything described below runs and is tested, on fictional demo data. It has not been validated in a clinic, is not a registered medical device, and has not been through a compliance audit. Read [docs/SECURITY.md](docs/SECURITY.md) before putting real patient data in it.

## What it does

**For the clinician**

- **Today** worklist: patients whose vitals suggest deterioration (NEWS2), abnormal results nobody has acknowledged (critical first), today's appointments, urgent patient messages.
- **Chart** with scores calculated from the record: NEWS2, qSOFA, BMI with Asia-Pacific cut-offs, eGFR (CKD-EPI 2021) and CKD stage.
- **Care that is due**: 12 preventive and chronic-disease checks (for example HbA1c in diabetes, statin in diabetes aged 40 to 75), each naming its guideline.
- **Prescribing safety**: every order is checked against the patient's medicines, allergies (including cross-reactivity), problems, pregnancy, age and kidney function. Serious alerts block the order until the prescriber records a reason, which is audited.
- **AI scribe**: paste a visit conversation and get a SOAP note plus a plain-language summary for the patient. Each statement must quote the words that support it; anything that cannot be found in the conversation or chart is flagged, and numbers that were said but left out are listed.
- **Pre-visit brief**: a short summary where every bullet cites the chart facts it came from. Bullets that cannot be verified are removed.
- **Inbox** of patient messages, triaged by red-flag rules in English, Hindi and Telugu, with an optional AI-drafted reply for review.
- **Terminology search**: ICD-10 and medicine names from the US National Library of Medicine's free service.
- **FHIR R4 export** of a patient's record.

**For the patient**

- Their medicines, results, conditions, allergies, vaccines and visit summaries in plain words.
- **"What does this mean?"** on any result, answered in the patient's own language (English, Hindi, Telugu, Urdu, Tamil, Bengali, Marathi) and checked so it uses only the numbers in the result. Works without AI too.
- Messages to the care team. A message that describes a possible emergency immediately shows **"Call 112 now"**.
- Appointment requests, refill requests.
- **Who has seen my record**: every staff access, in plain language.
- **Download my record** in FHIR format.

**For the clinic**

- Five staff roles and a patient role with least-privilege permissions. Administrators manage accounts but cannot read clinical data.
- Audit log of every access to patient data. If the audit record cannot be written, the action is refused.
- Account lockout, sign-in rate limit, 15-minute idle sign-out, one-time temporary passwords, sessions that end the moment a password changes or an account is deactivated.

## Run it

Needs Node.js 22 or later, PostgreSQL, and (for the AI features) [Ollama](https://ollama.com).

```bash
npm install
cp .env.example .env          # then fill in DATABASE_URL, NEXTAUTH_SECRET, SEED_PASSWORD
npm run db:migrate
npm run db:seed               # six fictional patients and six demo accounts
ollama pull qwen3:8b          # optional: the free local model, about 5 GB
npm run dev
```

Open http://localhost:3000 and sign in as `dr.rao@sanativa.health`, `nurse.priya@sanativa.health`, `frontdesk@sanativa.health`, `admin@sanativa.health` or the patient `asha.verma@example.com`, with the `SEED_PASSWORD` you chose.

Without Ollama everything still works; the AI buttons say the assistant is unavailable and the result explanation falls back to fixed wording.

To run everything in containers, see `docker-compose.yml`.

## How it was checked

| Check | Result on 22 Dec 2026 |
| --- | --- |
| `npm audit` | 0 known vulnerabilities |
| Lint and type-check | clean |
| Unit tests (`npm test`) | 91 passing: scores, drug safety, care gaps, triage, evidence check, de-identification, permissions, lockout |
| Production build | succeeds, also with no `.env` present |
| `scripts/smoke.mjs` | 37 access checks across all six roles pass against the running production build |
| Browser, by hand | sign-in, chart, blocked prescription (warfarin + ibuprofen), AI brief, AI scribe, signed note appearing in the portal, Hindi result explanation, emergency message in romanised Hindi, access log, account creation and forced password change |
| `scripts/eval-ai.ts` with qwen3:8b | see [docs/AI.md](docs/AI.md) |
| Independent security review | 11 findings, all addressed or documented in [docs/SECURITY.md](docs/SECURITY.md) |

Not checked: the Docker image has not been run (no Docker daemon on the development machine); the GitHub Actions workflow runs on every pull request, so read its latest result there; no load testing; no screen-reader testing; no clinician has reviewed the clinical rules.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the code is organised
- [docs/SECURITY.md](docs/SECURITY.md): what protects patient data, and the known limits
- [docs/AI.md](docs/AI.md): models, the evidence check, measured results, upgrading the model, fine-tuning
- [docs/ROADMAP.md](docs/ROADMAP.md): what is deliberately not built yet
- [CHANGELOG.md](CHANGELOG.md): what changed from the original project and why

## Stack

Next.js 16 (App Router), React 19, TypeScript, PostgreSQL with Prisma 5, next-auth 4, zod 4, Tailwind CSS, Vitest. AI through any OpenAI-compatible endpoint; default Ollama with `qwen3:8b`.
