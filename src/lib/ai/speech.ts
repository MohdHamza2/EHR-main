// Dictation: recorded speech to text, through any service that speaks the OpenAI transcription API
// (for example a Whisper model served on the clinic's own machine). Off unless AI_STT_URL is set.
// A recording is a patient's voice and cannot be masked, so it is only sent to a local address unless the clinic has allowed otherwise.
import { env } from "@/lib/env";
import { AiUnavailable, isLocalUrl } from "./gateway";

export const MAX_AUDIO_BYTES = 12 * 1024 * 1024; // about 6 minutes as the 16 kHz WAV the browser sends

/** The recording's real format, from its first bytes. Null for anything that is not audio we accept. */
export function audioType(b: Uint8Array): { mime: string; ext: string } | null {
  const at = (i: number, s: string) => [...s].every((c, n) => b[i + n] === c.charCodeAt(0));
  if (b.length < 16) return null;
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { mime: "audio/webm", ext: "webm" };
  if (at(0, "OggS")) return { mime: "audio/ogg", ext: "ogg" };
  if (at(0, "RIFF") && at(8, "WAVE")) return { mime: "audio/wav", ext: "wav" };
  if (at(4, "ftyp")) return { mime: "audio/mp4", ext: "m4a" };
  if (at(0, "ID3") || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return { mime: "audio/mpeg", ext: "mp3" };
  return null;
}

/** True when a speech model is configured and recordings are allowed to go to it. */
export const speechReady = () => {
  const e = env();
  return !!e.AI_STT_URL && (isLocalUrl(e.AI_STT_URL) || e.AI_ALLOW_PHI_TO_CLOUD);
};

/** `language` is a two-letter hint (for example "te"); without it the model guesses the language from the first seconds. */
export async function transcribe(audio: Uint8Array, kind: { mime: string; ext: string }, language?: string): Promise<{ text: string; model: string }> {
  const e = env();
  if (!speechReady()) throw new AiUnavailable("No speech model is configured, or recordings may not leave the clinic");
  const form = new FormData();
  form.set("file", new Blob([audio as BlobPart], { type: kind.mime }), `dictation.${kind.ext}`);
  form.set("model", e.AI_STT_MODEL);
  form.set("response_format", "json");
  form.set("temperature", "0");
  if (language) form.set("language", language);
  let res: Response;
  try {
    res = await fetch(`${e.AI_STT_URL.replace(/\/$/, "")}/audio/transcriptions`, { method: "POST", body: form, headers: e.AI_API_KEY && !isLocalUrl(e.AI_STT_URL) ? { Authorization: `Bearer ${e.AI_API_KEY}` } : {}, signal: AbortSignal.timeout(e.AI_STT_TIMEOUT_MS) });
  } catch (err) {
    throw new AiUnavailable(`Speech endpoint unreachable: ${(err as Error).message}`);
  }
  if (!res.ok) throw new AiUnavailable(`Speech endpoint returned ${res.status}`);
  const text = String(((await res.json().catch(() => ({}))) as { text?: unknown }).text ?? "").trim();
  if (!text) throw new AiUnavailable("Speech endpoint returned no text");
  return { text: text.slice(0, 30_000), model: e.AI_STT_MODEL };
}
