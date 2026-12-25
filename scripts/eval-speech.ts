// Measure the clinic's speech model on recordings whose words are known:
//   AI_STT_URL=http://127.0.0.1:8177/v1 npx tsx --env-file=.env scripts/eval-speech.ts <folder>
// The folder holds reference.tsv (one line per recording: name <tab> the words spoken <tab> optional language code)
// and name.wav for each line. Each recording goes through the same code dictation uses. With a language code it is
// tried twice: once letting the model tell the language, once with the hint. Nothing is stored.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { audioType, transcribe } from "@/lib/ai/speech";
import { charErrorRate, wordErrorRate } from "@/lib/ai/wer";

const folder = process.argv[2];
if (!folder) { console.error("Give the folder that holds reference.tsv and the recordings."); process.exit(1); }
const totals: Record<string, { sum: number; chars: number; n: number }> = {};
let failed = 0;
async function main() {
  for (const line of readFileSync(join(folder, "reference.tsv"), "utf8").split(/\r?\n/).filter((l) => l.trim())) {
    const [name, said, language] = line.split("\t");
    const audio = new Uint8Array(readFileSync(join(folder, `${name}.wav`))), kind = audioType(audio);
    if (!kind) { console.log(`${name}: not a recording`); continue; }
    console.log(`${name}  said:  ${said}`);
    for (const hint of language ? [undefined, language] : [undefined]) {
      const started = Date.now();
      const text = await transcribe(audio, kind, hint).then((r) => r.text, (e: Error) => { console.log(`  ${hint ? "hint " + hint : "no hint"}: FAILED, not scored: ${e.message}`); failed++; return null; });
    if (text === null) continue;
      const wer = wordErrorRate(said, text), cer = charErrorRate(said, text), key = `${language ?? "en"}${hint ? ", language given" : ", language not given"}`;
      const t = (totals[key] ??= { sum: 0, chars: 0, n: 0 });
      t.sum += wer; t.chars += cer; t.n++;
      console.log(`  ${hint ? "hint " + hint : "no hint"}: ${text}\n    word error rate ${(wer * 100).toFixed(0)}%, character error rate ${(cer * 100).toFixed(0)}%, ${((Date.now() - started) / 1000).toFixed(1)} s`);
    }
  }
  for (const [key, t] of Object.entries(totals)) console.log(`MEAN ${key}: words ${((t.sum / t.n) * 100).toFixed(0)}%, characters ${((t.chars / t.n) * 100).toFixed(0)}% over ${t.n} recordings`);
  if (failed) console.log(`${failed} transcription(s) FAILED and are in no mean above.`);
}
main().catch((e) => { console.error(e); process.exit(1); });
