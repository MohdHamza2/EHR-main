import { wav16 } from "@/lib/wav";
import { afterEach, describe, expect, it, vi } from "vitest";

const settings = { AI_STT_URL: "http://127.0.0.1:8000/v1", AI_STT_MODEL: "whisper-test", AI_ALLOW_PHI_TO_CLOUD: false, AI_STT_TIMEOUT_MS: 5000, AI_API_KEY: "secret-key" };
vi.mock("@/lib/env", () => ({ env: () => settings }));
import { audioType, speechReady, transcribe } from "./speech";

const webm = Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, ...new Array(20).fill(0)]);
const bytes = (s: string, pad = 16) => Uint8Array.from([...s].map((c) => c.charCodeAt(0)).concat(new Array(pad).fill(0)));
afterEach(() => { vi.unstubAllGlobals(); Object.assign(settings, { AI_STT_URL: "http://127.0.0.1:8000/v1", AI_ALLOW_PHI_TO_CLOUD: false }); });

describe("dictation", () => {
  it("recognises recordings by their bytes and nothing else", () => {
    expect(audioType(webm)?.ext).toBe("webm");
    expect(audioType(bytes("OggS"))?.ext).toBe("ogg");
    expect(audioType(bytes("RIFF\0\0\0\0WAVE"))?.ext).toBe("wav");
    expect(audioType(bytes("\0\0\0\u0020ftypM4A "))?.ext).toBe("m4a");
    expect(audioType(bytes("ID3"))?.ext).toBe("mp3");
    expect(audioType(bytes("<html><script>"))).toBeNull();
    expect(audioType(bytes("%PDF-1.7"))).toBeNull();
  });

  it("sends the recording to a local speech model and returns its text", async () => {
    const fetched = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => Response.json({ text: "  Patient reports three days of cough.  " }));
    vi.stubGlobal("fetch", fetched);
    expect(await transcribe(webm, audioType(webm)!)).toEqual({ text: "Patient reports three days of cough.", model: "whisper-test" });
    const [url, init] = fetched.mock.calls[0];
    expect(url).toBe("http://127.0.0.1:8000/v1/audio/transcriptions");
    const form = init.body as FormData;
    expect([form.get("model"), form.get("response_format"), (form.get("file") as File).name, (form.get("file") as File).size]).toEqual(["whisper-test", "json", "dictation.webm", webm.length]);
    expect(init.headers).toEqual({}); // the cloud key is never sent to a local speech server
    expect(form.has("language")).toBe(false); // no hint: the model tells the language itself
    const wav = wav16(new Float32Array([0, 1, -1, 2, 0.5]), 16000); // what the browser sends: 16 kHz mono, loud samples clipped
    expect([audioType(wav)?.ext, wav.length, new DataView(wav.buffer).getUint32(24, true), ...new Int16Array(wav.buffer, 44)]).toEqual(["wav", 54, 16000, 0, 32767, -32767, 32767, 16384]);
    await transcribe(wav, audioType(wav)!, "te");
    expect((fetched.mock.calls[1][1].body as FormData).get("language")).toBe("te");
  });

  it("never sends a voice recording outside the clinic unless that has been allowed", async () => {
    const fetched = vi.fn(async () => Response.json({ text: "x" }));
    vi.stubGlobal("fetch", fetched);
    settings.AI_STT_URL = "https://api.example.com/v1";
    expect(speechReady()).toBe(false);
    await expect(transcribe(webm, audioType(webm)!)).rejects.toThrow(/may not leave the clinic/);
    expect(fetched).not.toHaveBeenCalled();
    settings.AI_ALLOW_PHI_TO_CLOUD = true;
    expect(speechReady()).toBe(true);
    settings.AI_STT_URL = "";
    expect(speechReady()).toBe(false);
  });

  it("reports the model as unavailable when it fails, is silent or cannot be reached", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 500 })));
    await expect(transcribe(webm, audioType(webm)!)).rejects.toThrow(/returned 500/);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ text: "   " })));
    await expect(transcribe(webm, audioType(webm)!)).rejects.toThrow(/no text/);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("ECONNREFUSED"); }));
    await expect(transcribe(webm, audioType(webm)!)).rejects.toThrow(/unreachable/);
  });
});
