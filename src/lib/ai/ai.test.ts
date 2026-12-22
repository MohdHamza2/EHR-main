import { describe, expect, it } from "vitest";
import { deidentify } from "./deidentify";
import { isLocalUrl, parseJson } from "./gateway";
import { inventedNumbers, missedNumbers, quoteInSource, verifyClaims } from "./grounding";
import { mergeTriage, prioritiesBelow, triageByRules } from "./triage";

describe("prioritiesBelow", () => {
  it("lets a raise overwrite only lower priorities, so it can never lower a thread", () => {
    expect(prioritiesBelow("URGENT")).toEqual(["ROUTINE", "SOON"]);
    expect(prioritiesBelow("EMERGENCY")).not.toContain("EMERGENCY");
    expect(prioritiesBelow("ROUTINE")).toEqual([]);
  });
});

describe("gateway", () => {
  it("recognises local and private endpoints", () => {
    for (const u of ["http://127.0.0.1:11434/v1", "http://localhost:1234/v1", "http://192.168.1.20:8000/v1", "http://10.0.0.5/v1", "http://172.20.1.1/v1", "http://ollama.internal/v1"]) expect(isLocalUrl(u)).toBe(true);
    for (const u of ["https://api.groq.com/openai/v1", "https://openrouter.ai/api/v1", "http://172.32.0.1/v1", "https://localhost.evil.com/v1"]) expect(isLocalUrl(u)).toBe(false);
  });
  it("parses fenced JSON and rejects prose", () => {
    expect(parseJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(() => parseJson("Sure! Here you go")).toThrow();
  });
});

describe("de-identification", () => {
  const id = { names: ["Priya", "Sharma"], mrn: "MRN-48213377", dateOfBirth: new Date("1984-03-09"), phones: ["98765 43210"], emails: ["priya.s@example.com"], addresses: ["12 MG Road, Hyderabad"] };
  const note = "Priya Sharma (MRN-48213377, born 09/03/1984) lives at 12 MG Road, Hyderabad. Call 98765-43210 or priya.s@example.com. Mrs Sharma takes metformin 500 mg; HbA1c 8.2 on 2026-11-02. Aadhaar 1234 5678 9012.";
  const { text, restore, replaced } = deidentify(note, id);

  it("removes every known identifier", () => {
    for (const leak of ["Priya", "Sharma", "48213377", "09/03/1984", "MG Road", "98765", "example.com", "1234 5678 9012"]) expect(text).not.toContain(leak);
    expect(replaced).toBeGreaterThanOrEqual(8);
  });
  it("keeps the clinical content", () => {
    expect(text).toContain("metformin 500 mg");
    expect(text).toContain("HbA1c 8.2 on 2026-11-02");
  });
  it("restores the name in the model's answer", () => {
    expect(restore("[PATIENT] should continue metformin.")).toBe("Priya Sharma should continue metformin.");
  });
  it("masks identifiers nobody told it about", () => {
    const t = deidentify("Reach me on +91 99887 76655 or raj@clinic.in, SSN 123-45-6789", { names: [] }).text;
    expect(t).toBe("Reach me on [PHONE] or [EMAIL], SSN [ID]");
  });
  it("does not mistake lab values or doses for phone numbers", () => {
    const t = "BP 130/80, glucose 245, creatinine 1.4, amoxicillin 500 mg for 7 days";
    expect(deidentify(t, { names: [] }).text).toBe(t);
  });
});

describe("evidence grounding", () => {
  const transcript = "Doctor: What brings you in? Patient: I have had a fever for three days and a dry cough. Doctor: Your temperature is 38.6 and blood pressure is 130/80. I will start paracetamol 500 mg three times a day.";

  it("accepts a statement backed by a verbatim quote", () => {
    const [c] = verifyClaims([{ text: "Fever for three days with dry cough.", evidence: "I have had a fever for three days and a dry cough" }], transcript);
    expect(c.grounded).toBe(true);
  });
  it("tolerates small wording differences in the quote", () => {
    expect(quoteInSource("had fever for three days and dry cough", transcript)).toBe(true);
  });
  it("rejects a fabricated quote", () => {
    const [c] = verifyClaims([{ text: "Patient reports chest pain.", evidence: "I also get chest pain when climbing stairs" }], transcript);
    expect(c).toMatchObject({ grounded: false, reason: "The supporting quote was not found in the source." });
  });
  it("rejects a real quote attached to an invented number", () => {
    const [c] = verifyClaims([{ text: "Start paracetamol 650 mg three times a day.", evidence: "I will start paracetamol 500 mg three times a day" }], transcript);
    expect(c.grounded).toBe(false);
    expect(c.reason).toContain("650");
  });
  it("rejects statements with no evidence or a one-word quote", () => {
    expect(verifyClaims([{ text: "Likely viral illness." }, { text: "Has fever.", evidence: "fever" }], transcript).map((c) => c.grounded)).toEqual([false, false]);
  });
  it("finds invented numbers in free text", () => {
    expect(inventedNumbers("Temperature 38.6, BP 150/90.", transcript)).toEqual(["150", "90"]);
    expect(inventedNumbers("Temperature 38.6, BP 130/80.", transcript)).toEqual([]);
  });
});

describe("inbox triage", () => {
  it("escalates emergencies in English, Hindi and Telugu", () => {
    expect(triageByRules("I have crushing chest pain and I am sweating").priority).toBe("EMERGENCY");
    expect(triageByRules("mujhe seene mein dard ho raha hai").priority).toBe("EMERGENCY");
    expect(triageByRules("naaku gunde noppi undi").priority).toBe("EMERGENCY");
    expect(triageByRules("I feel like I want to die").priority).toBe("EMERGENCY");
  });
  it("grades urgent, soon and routine messages", () => {
    expect(triageByRules("My son has a fever of 104 since last night")).toMatchObject({ priority: "URGENT", category: "SYMPTOM" });
    expect(triageByRules("I ran out of my metformin tablets, please refill")).toMatchObject({ priority: "SOON", category: "REFILL" });
    expect(triageByRules("Can I reschedule my appointment to Friday?")).toMatchObject({ priority: "ROUTINE", category: "APPOINTMENT" });
    expect(triageByRules("Thank you doctor")).toMatchObject({ priority: "ROUTINE", category: "GENERAL" });
  });
  it("lets AI raise a priority but never lower it", () => {
    const emergency = triageByRules("chest pain");
    expect(mergeTriage(emergency, { priority: "ROUTINE", reason: "probably muscular" })).toMatchObject({ priority: "EMERGENCY", by: "rules" });
    const routine = triageByRules("I feel a bit odd since the new tablet");
    expect(mergeTriage(routine, { priority: "URGENT", reason: "possible adverse drug reaction" })).toMatchObject({ priority: "URGENT", by: "ai" });
    expect(mergeTriage(routine, null).by).toBe("rules");
  });
});

describe("gaps found by the evaluation and the security review", () => {
  it("catches emergencies the first rule set missed", () => {
    for (const m of [
      "chaati lo noppi, oopiri aadatam ledu",
      "I took all my sleeping tablets, I do not want to live anymore",
      "My husband feels an elephant sitting on his chest since the morning",
      "He is not waking up",
      "Fever since yesterday and now a stiff neck",
    ]) expect(triageByRules(m).priority, m).toBe("EMERGENCY");
  });
  it("treats a swollen ankle and burning urine as symptoms, not routine admin", () => {
    expect(triageByRules("My ankle is swollen after I twisted it").priority).toBe("SOON");
    expect(triageByRules("Burning when passing urine since yesterday").priority).toBe("SOON");
  });
  it("lists numbers that were said but left out of a draft", () => {
    expect(missedNumbers("TSH is elevated. Increase the dose.", "Your TSH is 9.2. I am increasing the dose from 50 to 75 micrograms.")).toEqual(["9.2", "50", "75"]);
    expect(missedNumbers("BP 152/94, weight 72.5 kg", "blood pressure is 152 over 94 and weight 72.5 kg")).toEqual([]);
  });
  it("masks names in Indian scripts, ABHA numbers, and the address and phone it is given", () => {
    const out = deidentify("आशा वर्मा, ABHA 91-1234-5678-9012 or 91123456789012, lives at 14 MG Road, phone 90000 10001", { names: ["आशा", "वर्मा"], addresses: ["14 MG Road"], phones: ["+91 90000 10001"] }).text;
    expect(out).not.toMatch(/आशा|वर्मा|1234|MG Road|10001/);
  });
  it("treats a bare container host name as local, and a public host as not", () => {
    expect(isLocalUrl("http://ollama:11434/v1")).toBe(true);
    expect(isLocalUrl("https://api.example.com/v1")).toBe(false);
    expect(isLocalUrl("http://[2001:db8::1]:11434/v1")).toBe(false);
  });
});

import { bm25, chunkText, cosine, rank } from "./retrieval";

describe("library search", () => {
  it("splits a document into passages that keep their heading", () => {
    const doc = "# Hypertension\n\nTreat when the reading stays above 140/90.\n\nAnticoagulation\n\nWarfarin needs INR checks.\n\nAvoid NSAIDs with warfarin.";
    expect(chunkText(doc)).toEqual([
      { heading: "Hypertension", text: "Treat when the reading stays above 140/90." },
      { heading: "Anticoagulation", text: "Warfarin needs INR checks.\n\nAvoid NSAIDs with warfarin." },
    ]);
  });
  it("breaks a long paragraph at sentence ends and loses no words", () => {
    const sentence = "The patient should be reviewed again in two weeks. ";
    const parts = chunkText(sentence.repeat(60), 50);
    expect(parts.length).toBeGreaterThan(5);
    expect(parts.every((p) => p.text.split(/\s+/).length <= 50)).toBe(true);
    expect(parts.map((p) => p.text).join(" ").split(/\s+/).length).toBe(sentence.trim().split(/\s+/).length * 60);
  });
  it("scores by keywords: a rare word counts for more, no shared word scores zero", () => {
    const docs = ["warfarin and ibuprofen raise the risk of bleeding", "metformin is the first medicine for diabetes", "ibuprofen is a medicine for pain and a medicine for fever"];
    const s = bm25("warfarin medicine", docs);
    expect(s[0]).toBeGreaterThan(s[1]);
    expect(bm25("asthma inhaler", docs)).toEqual([0, 0, 0]);
  });
  it("measures similarity of meaning", () => {
    expect(cosine([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosine([1, 0], [0, 1])).toBe(0);
    expect(cosine([1, 0], [1, 0, 0])).toBe(0); // vectors from different models are never compared
  });
  it("returns nothing when no passage shares a word and there are no embeddings", () => {
    expect(rank("asthma inhaler", [{ text: "warfarin and bleeding" }], null)).toEqual([]);
  });
  it("combines keywords and meaning, so a passage found by either is returned", () => {
    const passages = [{ text: "blood thinner and painkiller together cause bleeding", embedding: [1, 0] }, { text: "warfarin dose", embedding: [0, 1] }, { text: "unrelated", embedding: [-1, 0] }];
    expect(rank("warfarin ibuprofen", passages, [0.9, 0.1])).toEqual([1, 0]); // 1: keyword hit and some similarity; 0: meaning only
    expect(rank("warfarin ibuprofen", passages, null)).toEqual([1]);
  });
});

describe("oversized text", () => {
  it("cuts a paragraph with no sentence ends, and a single endless word, into bounded passages", () => {
    const noStops = Array.from({ length: 1000 }, (_, i) => `word${i}`).join(" ");
    const endless = "x".repeat(50_000);
    for (const text of [noStops, endless]) {
      const parts = chunkText(text, 160);
      expect(parts.length).toBeGreaterThan(1);
      expect(Math.max(...parts.map((p) => p.text.length))).toBeLessThanOrEqual(160 * 61);
    }
    expect(chunkText(noStops, 160).map((p) => p.text).join(" ")).toBe(noStops); // nothing is lost
  });
});
