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

One function, `run()` in `src/lib/ai/tasks.ts`, carries all five. It decides whether identifiers must be masked, applies the check, records an `AiInteraction` row (task, model, local or not, masked or not, sizes, time, how many statements failed the check; **never the text**), and returns "no answer" if the model is unavailable.

## What the check can and cannot do

It catches **inventions**: a finding, medicine or number that is not in the conversation or chart. It gives a prompt about **omissions** by listing numbers that were spoken but are not in the draft. It cannot know that a sentence without numbers was left out, and it cannot judge whether a correctly quoted statement is clinically wise. That is why every draft says the clinician is responsible and must read it.

## Measured results

`npx tsx --env-file=.env scripts/eval-ai.ts`, `qwen3:8b` on a local Ollama, 22 Dec 2026:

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

## Choosing a model

Anything that speaks the OpenAI chat API works. Set `AI_BASE_URL` and `AI_MODEL` in `.env`, run the evaluation, compare.

| Option | Cost | Notes |
| --- | --- | --- |
| `qwen3:8b` on Ollama (default) | free | Apache-2.0 licence. About 5 GB. Good Hindi; usable with 8 GB of GPU memory or slowly on CPU. This is what was tested. |
| `gemma3` family on Ollama | free | Google's open model; larger sizes are stronger if the hardware allows. |
| **MedGemma** (Google, medical) | free | Trained on medical text, so likely better at clinical language. You must accept Google's Health AI Developer Foundations terms yourself before downloading; nobody can accept them for you. Then `ollama pull` the MedGemma build you choose, set `AI_MODEL` to it, and run the evaluation. Not tested here. |
| A hosted free tier (for example Groq, OpenRouter, Google AI Studio) | free within limits | Faster on weak hardware, but data leaves your network. Sanativa then masks names, dates of birth, phone numbers, emails, addresses and ID numbers before sending and restores them after. Free tiers change and often allow the provider to use your data; read their terms. Set `AI_ALLOW_PHI_TO_CLOUD=true` only if the provider has signed a data-processing agreement with you. |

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
