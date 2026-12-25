# AI in Sanativa

## Principles

1. **Free and local by default.** The assistant ("Sana") uses a model running on the clinic's own machine through [Ollama](https://ollama.com). No subscription, no per-use cost, and patient data does not leave the machine.
2. **Rules decide, the model drafts.** Drug alerts, scores, care gaps and red-flag triage are deterministic code with published sources. The model writes drafts and explanations that a person reads before anything is saved.
3. **Evidence or it does not count.** Every statement the model makes must quote the words it is based on. Code checks that the quote exists in the source and that no number appears that was not there.
4. **The product works without AI.** If the model is off, slow or wrong, the clinician loses a convenience, not a function.

## What the model is used for

| Task | Input | Check applied | If it fails |
| --- | --- | --- | --- |
| Visit note (scribe) | conversation text + chart facts | each statement needs a quote found in the source; numbers must exist in the source; numbers said but missing from the draft are listed | statement is flagged for the clinician, never hidden |
| Pre-visit brief | numbered chart facts | each bullet must cite fact ids that exist, and its numbers must be in those facts | bullet is dropped; the count dropped is shown |
| Result explanation (patient) | one result, its range, the patient's language | no number outside the result and range | fixed wording is shown instead |
| Message triage | patient message | may only raise the priority the rules gave | rules' answer stands |
| Reply draft (staff) | conversation + chart facts | numbers not in the source are listed to the sender | staff write it themselves |
| Reference library answer | the question and the six best-matching passages from the clinic's own documents | the model must first list which passages are relevant; each sentence must cite one of those and quote it; the quote and its numbers must be found in that passage | sentence is removed; if none survive, the screen says the library has no answer and shows the passages |
| Imaging report draft | the pictures, body part, reason for the study | the physician reads the pictures: the draft only pre-fills an editable form, every number in it is listed for checking, and the model's own doubts are shown. Nothing is saved until the physician signs | the physician writes the report unaided |

One function, `run()` in `src/lib/ai/tasks.ts`, carries all seven. It decides whether identifiers must be masked, applies the check, records an `AiInteraction` row (task, model, local or not, masked or not, sizes, time, how many statements failed the check; **never the text**), and returns "no answer" if the model is unavailable.

## What the check can and cannot do

It catches **inventions**: a finding, medicine or number that is not in the conversation or chart. It gives a prompt about **omissions** by listing numbers that were spoken but are not in the draft. It cannot know that a sentence without numbers was left out, and it cannot judge whether a correctly quoted statement is clinically wise. That is why every draft says the clinician is responsible and must read it.

## Measured results

`npx tsx --env-file=.env scripts/eval-ai.ts`, `qwen3:8b` on a local Ollama, 22 Dec 2026, and run again on 23 Dec 2026 for version 1.2.0 with the same figures on every line:

| Measure | Result |
| --- | --- |
| Emergencies caught, rules alone | 10 of 10 |
| Emergencies caught, rules + model | 10 of 10 |
| Messages under-triaged | 0 of 22 |
| Routine messages kept routine, rules alone | 6 of 7 (a message saying "no chest pain" is escalated on purpose) |
| Routine messages kept routine, rules + model | 5 of 7 |
| Scribe: stated facts captured | 18 of 18 |
| Scribe: inventions reaching the note unflagged | 0 of 15 traps |
| Scribe: statements flagged for the clinician | 1 of 29 |
| Scribe: time per note | about 5 seconds (with a GPU; much slower on CPU only) |

**Read these honestly.** The set is 22 messages and 4 short fictional visits written by the developer. The first run scored worse: rules alone caught 7 of 10 emergencies (a Telugu message, an overdose phrased without the word "overdose", and "an elephant sitting on his chest" were missed) and the scribe captured 10 of 18 facts. The rules and the prompt were then improved **using those same cases**, so the table shows that the known gaps are closed, not how the system performs on new messages. It is a regression check to run whenever the model or a prompt changes. It is not clinical validation, and it says nothing about long, noisy, mixed-language real conversations.

### Reference library

`npx tsx --env-file=.env scripts/eval-ai.ts library`, `qwen3:8b` with `nomic-embed-text`, 22 Dec 2026, on the 30 built-in drug-interaction passages:

| Measure | Result |
| --- | --- |
| Right passage among the six retrieved | 8 of 8 |
| Answered and cited the right passage | 8 of 8 |
| No answer given when the library has none | 4 of 4 |
| Sentences removed by the quote check | 0 |
| Sentences that cited a neighbouring rule instead of the right one | 1 of 10 |
| Time per question | about 1.3 seconds |

**Read these honestly.** Twelve questions written by the developer against one small document. The one wrong citation was a real quote from a real rule about a related drug pair, so the quote check passed it: the check proves the words are in the source, not that the source answers the question. That is why the passage title is printed beside every quote. The first version did much worse (2 of 23 sentences cited a different rule) until the model was made to name the relevant passages first; that fix was developed on these same questions.

Search combines keyword ranking (BM25) with meaning (embeddings) by reciprocal rank fusion. Without an embedding model it falls back to keywords alone and says so on screen.

### Dictation

Whisper large-v3-turbo (q5_0, 574 MB, MIT) ran on this PC under `whisper.cpp`. Six clinical sentences spoken by Windows' built-in voices: every word recognised; the raw word error rate was 23%, all of it numbers written as digits and "mg" for "milligrams"; about 14 seconds a clip on 16 processor threads, no graphics card. One recording was also sent from Chrome through the app: the right words in the note box in 11 seconds. No human voice was used for English.

**Hindi and Telugu, measured on 25 December 2026.** Ten Hindi and ten Telugu recordings from Google's FLEURS set (CC BY 4.0; the first ten rows of each validation split, not chosen; people reading Wikipedia sentences aloud, 4 to 21 seconds each), through the same code dictation uses, about 15 seconds a clip:

| | Words wrong | Characters wrong | Written in the right script |
| --- | --- | --- | --- |
| Hindi, language chosen | 30% | 14% | 10 of 10 |
| Hindi, model left to guess | 43% | 30% | 8 of 10 (2 came out in Urdu script) |
| Telugu, language chosen | 90% | 68% | 9 of 10 |
| Telugu, model left to guess | 101% | 107% | 0 of 10 (all came out in Tamil script) |

**Read these honestly.** Twenty recordings is a small sample and none is clinical speech, so the figures are a direction, not a rate to quote. The direction is clear: with the language chosen, Hindi is readable and most errors are spellings (a short vowel for a long one), so it needs reading before saving; **Telugu is not usable with this model**, and the dictation control says so when Telugu is chosen. Letting the model guess the language is worse for both, and the control now says to choose it. The next step for Telugu is a model trained for Indian languages (AI4Bharat's IndicConformer is the candidate); its licence terms and download need the owner's approval first. `scripts/eval-speech.ts <folder>` repeats the measure, printing word and character error rates, on any folder of recordings with a `reference.tsv`. The browser tests still use a stand-in speech service, so CI needs no model.

### Discharge summaries, referral letters and shift handovers

The nursing handover (1.3) is a third kind of letter: sections Situation, Background, Assessment, Recommendation, built from the stay, the latest observations and NEWS2, each medicine's place on the round, doses held or refused in the last day, the fluid balance and the chart facts. The model may not recommend anything that is not in those facts. The nurse edits and saves it; the saved note records that it started from a draft. Run once on 23 Dec 2026 with qwen3:8b on a fictional stay: 35 seconds, the four sections, one unsupported statement removed by the evidence check. That shows the path works; it is not a measurement of quality, and there is no evaluation set for handovers yet.

Use the same model, fact sheet and evidence check as the pre-visit brief. They have no evaluation set of their own yet, so the quality of a model-written letter is not measured. Without a model the screen falls back to writing by hand.

### Imaging draft

Not measured. The path was run once end to end on this machine with `gemma3:27b` (64 seconds) on a synthetic picture of a grey disc filed as a chest X-ray; the model returned no findings and said the picture was not a diagnostic image. That shows the plumbing and one sensible refusal. It says nothing about accuracy on real radiographs, and published work on general vision models reports frequent invented and missed findings. Treat any draft as a typing aid.

## Watching quality after go-live

Every draft (note, brief, letter, reply, imaging, dictation) is logged with counts only, never the text: which feature, which model, how long it took, how many statements failed the evidence check. Under each draft the clinician can press "It was usable" or "It was wrong". The **AI quality** page (physicians and administrators) shows these per feature and model. A rising "wrong" share after a model change is the signal to switch back. This is a count of clinicians' verdicts, not a measure of clinical accuracy.

## Choosing a model

Anything that speaks the OpenAI chat API works. Set `AI_BASE_URL` and `AI_MODEL` in `.env`, run the evaluation, compare.

| Option | Cost | Notes |
| --- | --- | --- |
| `qwen3:8b` on Ollama (default) | free | Apache-2.0 licence. About 5 GB. Good Hindi; usable with 8 GB of GPU memory or slowly on CPU. This is what was tested. |
| `gemma3` family on Ollama | free | Google's open model; larger sizes are stronger if the hardware allows. |
| **MedGemma** (Google, medical) | free | Trained on medical text, so likely better at clinical language. You must accept Google's Health AI Developer Foundations terms yourself before downloading; nobody can accept them for you. Then `ollama pull` the MedGemma build you choose, set `AI_MODEL` to it, and run the evaluation. Not tested here. |
| A hosted free tier (for example Groq, OpenRouter, Google AI Studio) | free within limits | Faster on weak hardware, but data leaves your network. Sanativa then masks names, dates of birth, phone numbers, emails, addresses and ID numbers before sending and restores them after. Free tiers change and often allow the provider to use your data; read their terms. Set `AI_ALLOW_PHI_TO_CLOUD=true` only if the provider has signed a data-processing agreement with you. |

Two further settings:

| Setting | Default | Notes |
| --- | --- | --- |
| `AI_EMBED_MODEL` | `nomic-embed-text` | Used for meaning-based search in the reference library. English-centred; `bge-m3` is the multilingual choice if documents are in Hindi or other languages. |
| `AI_VISION_MODEL` | empty (imaging drafts off) | Any image-capable model on the same endpoint. Pictures are never sent to a non-local endpoint unless `AI_ALLOW_PHI_TO_CLOUD` is set. Medical image models such as MedGemma carry their own terms that the clinic must accept itself; research-only models (MAIRA-2, LLaVA-Med, CheXagent) must not be used for care. |

The wider comparison of open text, vision, speech and embedding models, with licences and hardware needs, is in [BENCHMARK.md](BENCHMARK.md).

"Local" means the endpoint is this machine, a private network address, or a bare host name such as `ollama` (`isLocalUrl()` in `src/lib/ai/gateway.ts`).

## Fine-tuning

Not done, on purpose.

- There is no real, consented, de-identified clinic data to train on. Fine-tuning on invented conversations would make the model sound more like the invented conversations and prove nothing about safety.
- The risk that matters, making things up, is handled by the evidence check, which works the same for any model and can be tested.
- A general model plus a medical one (MedGemma) covers the language need without training.

When a clinic has data and consent, the path is:

1. Add consented storage of (conversation, AI draft, the note the clinician actually signed). The product stores none of this text today.
2. De-identify it and have a clinician review a sample.
3. Hold out a test set; extend `scripts/eval-ai.ts` with it. Record the baseline.
4. Train a LoRA adapter on the draft-to-signed-note pairs with a free toolkit (Hugging Face PEFT/TRL or Unsloth) on one GPU.
5. Serve the adapter through Ollama, point `AI_MODEL` at it, run the evaluation. Keep it only if the numbers improve and unflagged inventions stay at zero.

## Languages

Result explanations are requested in the patient's preferred language: English, Hindi, Telugu, Urdu, Tamil, Bengali, Marathi (`src/lib/ai/languages.ts`). Only Hindi output was looked at during testing, and nobody fluent has reviewed it. Triage keywords exist for Hindi and Telugu (native script and romanised); other languages rely on the model, which can only raise priority.
