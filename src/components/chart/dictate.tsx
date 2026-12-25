"use client";

import { useRef, useState, useTransition } from "react";
import type { ActionState } from "@/lib/action";
import { LANGUAGES } from "@/lib/ai/languages";
import { MAX_AUDIO_BYTES, wav16 } from "@/lib/wav";

const button = "rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-muted disabled:opacity-50";

/** The recording as 16 kHz mono WAV, which a local Whisper server reads without a converter. A file the browser cannot decode, or one too long to fit as WAV, is sent as it is. */
async function asWav(audio: Blob): Promise<Blob> {
  try {
    const ctx = new AudioContext();
    const decoded = await ctx.decodeAudioData(await audio.arrayBuffer()).finally(() => ctx.close());
    const render = new OfflineAudioContext(1, Math.ceil(decoded.duration * 16000), 16000), source = render.createBufferSource();
    source.buffer = decoded;
    source.connect(render.destination);
    source.start();
    const wav = new Blob([wav16((await render.startRendering()).getChannelData(0), 16000) as BlobPart], { type: "audio/wav" });
    // A long recording is larger as WAV than the app accepts: then the smaller original goes, for a speech server that reads it
    return wav.size > MAX_AUDIO_BYTES && audio.size < wav.size ? audio : wav;
  } catch {
    return audio;
  }
}

/** Record the visit, or choose a recording, and get its text back for checking. Shown only when the clinic has a speech model. */
export function Dictate({ transcribe, onText }: { transcribe: (fd: FormData) => Promise<ActionState<{ text: string; model: string }>>; onText: (text: string) => void }) {
  const recorder = useRef<MediaRecorder | null>(null);
  const [recording, setRecording] = useState(false);
  const [note, setNote] = useState<{ error?: string; ok?: string }>({});
  const [working, start] = useTransition();
  const [language, setLanguage] = useState("");
  const send = (audio: Blob, name: string) => start(async () => {
    const fd = new FormData();
    const wav = await asWav(audio);
    fd.set("audio", wav, wav === audio ? name : "dictation.wav");
    fd.set("language", language);
    const r = await transcribe(fd);
    if (r.data) onText(r.data.text);
    setNote(r.data ? { ok: `Text added from the recording by ${r.data.model}. Speech recognition gets names, medicines and doses wrong: read it and correct it before drafting.` } : { error: r.error ?? "The recording could not be turned into text." });
  });
  const record = async () => {
    setNote({});
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks: Blob[] = [], rec = new MediaRecorder(stream);
      rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop()); // the microphone is released as soon as recording ends
        setRecording(false);
        send(new Blob(chunks, { type: rec.mimeType }), "dictation.webm");
      };
      recorder.current = rec;
      rec.start();
      setRecording(true);
    } catch {
      setNote({ error: "The microphone could not be used. Allow it in the browser, or choose a recording instead." });
    }
  };
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-3">
        {recording
          ? <button type="button" className={button} onClick={() => recorder.current?.stop()}>Stop and add the text</button>
          : <button type="button" className={button} disabled={working} onClick={record}>{working ? "Turning speech into text…" : "Record the conversation"}</button>}
        {recording && <span role="status" className="text-sm font-medium text-red-700">Recording. Tell the patient they are being recorded.</span>}
        <label className="text-sm">or choose a recording <input type="file" accept="audio/*,.webm,.ogg,.wav,.m4a,.mp3" disabled={working || recording} className="text-sm" onChange={(e) => { const f = e.target.files?.[0]; if (f) send(f, f.name); e.target.value = ""; }} /></label>
      </div>
      <label className="text-sm">Language spoken{" "}
        <select value={language} onChange={(e) => setLanguage(e.target.value)} disabled={working || recording} className="rounded-md border px-2 py-1 text-sm">
          <option value="">Let the model tell</option>
          {Object.entries(LANGUAGES).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
        </select>
      </label>
      {/* measured on 25 Dec 2026 with Whisper large-v3-turbo on 10 Hindi and 10 Telugu FLEURS recordings: docs/AI.md */}
      {language === "" && <p className="hint">Choose the language when it is not English: left to guess, the measured model wrote some Hindi in Urdu script and all Telugu in Tamil script.</p>}
      {language === "te" && <p role="note" className="text-sm text-amber-800">Telugu is poorly recognised by the speech model that was measured (about 9 words in 10 wrong on test recordings). Expect to retype most of it.</p>}
      {language === "hi" && <p className="hint">Hindi: about 3 words in 10 were wrong on test recordings, mostly spellings. Read the text before saving.</p>}
      {note.ok && <p role="status" className="hint">{note.ok}</p>}
      {note.error && <p role="alert" className="text-sm text-red-700">{note.error}</p>}
    </div>
  );
}
