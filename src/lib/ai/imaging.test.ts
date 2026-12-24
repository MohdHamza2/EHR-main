// The image-draft adapter against a stand-in model. No medical image model is installed or used:
// the stand-in is a fake fetch, so this proves the plumbing and the safeguards, not any model's accuracy.
import { afterEach, describe, expect, it, vi } from "vitest";

const settings = { AI_BASE_URL: "http://127.0.0.1:11434/v1", AI_MODEL: "text-model", AI_VISION_MODEL: "stand-in-vision", AI_API_KEY: "", AI_TIMEOUT_MS: 5000, AI_ALLOW_PHI_TO_CLOUD: false };
const logged: { model: string; outcome: string; ungrounded: number }[] = [];
vi.mock("@/lib/env", () => ({ env: () => settings }));
vi.mock("@/lib/db", () => ({ db: { aiInteraction: { create: async ({ data }: { data: (typeof logged)[number] }) => { logged.push(data); return { id: "ai-1" }; } } } }));
import { imagingDraft } from "./tasks";

const who = { userId: "u1", patientId: "p1" }, study = { modality: "X-ray", bodyPart: "Chest" }, picture = "data:image/png;base64,AAAA";
const answer = (content: string) => vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => Response.json({ model: "stand-in-vision", choices: [{ message: { content } }] }));
afterEach(() => { vi.unstubAllGlobals(); logged.length = 0; settings.AI_BASE_URL = "http://127.0.0.1:11434/v1"; });

describe("imaging draft adapter (stand-in model)", () => {
  it("sends the picture to the configured image model and returns a draft with its doubts and unmeasurable numbers called out", async () => {
    const fetched = answer(JSON.stringify({ quality: "Slightly rotated.", findings: ["Clear lung fields.", "A 12 mm nodule in the right upper zone."], impression: "Possible nodule.", uncertain: ["The costophrenic angles are cut off."] }));
    vi.stubGlobal("fetch", fetched);
    const r = await imagingDraft(who, study, [picture]);
    const body = JSON.parse(String(fetched.mock.calls[0][1].body));
    expect([fetched.mock.calls[0][0], body.model, body.messages[1].content[1]]).toEqual(["http://127.0.0.1:11434/v1/chat/completions", "stand-in-vision", { type: "image_url", image_url: { url: picture } }]);
    expect(r?.value.findings).toBe("Clear lung fields.\nA 12 mm nodule in the right upper zone.");
    expect(r?.value.cautions).toEqual(["Image quality: Slightly rotated.", "The model was unsure: The costophrenic angles are cut off.", 'Contains a number the model cannot measure reliably: "A 12 mm nodule in the right upper zone."']);
    expect(logged).toEqual([expect.objectContaining({ model: "stand-in-vision", outcome: "ok", ungrounded: 1 })]);
  });

  it("gives nothing, rather than a guess, when the model answers in the wrong form", async () => {
    vi.stubGlobal("fetch", answer("The chest looks normal to me."));
    expect(await imagingDraft(who, study, [picture])).toBeNull();
    expect(logged[0].outcome).toBe("fallback");
  });

  it("never sends a patient's picture to a service outside the clinic", async () => {
    settings.AI_BASE_URL = "https://api.example.com/v1";
    const fetched = answer("{}");
    vi.stubGlobal("fetch", fetched);
    expect(await imagingDraft(who, study, [picture])).toBeNull();
    expect(fetched).not.toHaveBeenCalled();
  });
});
