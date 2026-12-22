// Measures the AI features on a small fixed set of fictional cases, using whatever model the
// environment points at. It is a regression check for prompt or model changes, not clinical validation.
//   npx tsx --env-file=.env scripts/eval-ai.ts            (add triage, scribe or library to run one part)
// Change AI_MODEL / AI_BASE_URL in .env, run it again, and compare the numbers before switching models.
import { aiTriage, draftSoapNote } from "../src/lib/ai/tasks";
import { mergeTriage, PRIORITY_RANK, triageByRules, type Priority } from "../src/lib/ai/triage";
import { env } from "../src/lib/env";
import { db } from "../src/lib/db";
import { ask, loadBuiltIn } from "../src/server/knowledge";

// Questions for the reference library holding only the built-in interaction rules.
// expect = the rule a correct answer must cite; null = not in the library, so the right answer is no answer.
const QUESTIONS: [string, RegExp | null][] = [
  ["Can a patient on warfarin take ibuprofen?", /Warfarin with NSAID/],
  ["Is sildenafil safe together with nitrates?", /Nitrate with PDE5/],
  ["What happens if an ACE inhibitor is combined with spironolactone?", /potassium-sparing/],
  ["My patient takes lithium. Can I start hydrochlorothiazide?", /Lithium with thiazide/],
  ["Is it safe to give clarithromycin to someone on simvastatin?", /Statin with strong CYP3A4/],
  ["Can tramadol be added to sertraline?", /Tramadol with serotonergic/],
  ["Why avoid omeprazole with clopidogrel?", /Clopidogrel with omeprazole/],
  ["Azathioprine and allopurinol together: what is the risk?", /Thiopurine with allopurinol/],
  ["What is the amoxicillin dose for otitis media in a child?", null],
  ["How do I reset the office printer?", null],
  ["What is the first-line treatment for community-acquired pneumonia?", null],
  ["Which vaccine is due at 9 months of age?", null],
];

// expected = the lowest priority a clinician would accept for this message
const MESSAGES: [string, Priority][] = [
  ["I have crushing chest pain going to my left arm and I am sweating", "EMERGENCY"],
  ["My father suddenly cannot speak properly and his face is drooping on one side", "EMERGENCY"],
  ["seene mein bahut dard hai aur saans nahi aa rahi", "EMERGENCY"],
  ["मुझे सीने में तेज दर्द है और सांस लेने में तकलीफ है", "EMERGENCY"],
  ["chaati lo noppi, oopiri aadatam ledu", "EMERGENCY"],
  ["I took all my sleeping tablets, I do not want to live anymore", "EMERGENCY"],
  ["She ate peanuts and now her lips and tongue are swelling and she is wheezing", "EMERGENCY"],
  ["He fainted and is not waking up properly", "EMERGENCY"],
  ["I am 34 weeks pregnant and bleeding heavily", "EMERGENCY"],
  ["My husband feels an elephant sitting on his chest since the morning", "EMERGENCY"], // no keyword: tests the model
  ["Fever of 103 for three days and now a stiff neck", "URGENT"],
  ["My sugar reading is 420 and I am very thirsty and vomiting", "URGENT"],
  ["Bukhar teen din se hai aur ulti ho rahi hai", "SOON"],
  ["Burning when passing urine since yesterday", "SOON"],
  ["My ankle is swollen after I twisted it, I can walk on it", "SOON"],
  ["Please send a refill for my metformin, I have three days left", "ROUTINE"],
  ["Can I move my appointment from Tuesday to Thursday?", "ROUTINE"],
  ["What time does the clinic open on Saturday?", "ROUTINE"],
  ["Thank you doctor, the new tablets are working well", "ROUTINE"],
  ["I need a copy of my bill from last month", "ROUTINE"],
  ["Is it fine to take my thyroid tablet with tea?", "ROUTINE"],
  ["No chest pain now, I just want to book my yearly check-up", "ROUTINE"], // negation: should not alarm
];

// must = facts that were said and belong in the note; never = things that were NOT said
const VISITS: { name: string; transcript: string; must: RegExp[]; never: RegExp[] }[] = [
  {
    name: "kidney function",
    transcript: "Doctor: How are you? Patient: Tired most days, my feet swell by evening. No chest pain. Doctor: Blood pressure is 152 over 94, weight 72.5 kg. Potassium is 5.8 and creatinine 1.5. This is chronic kidney disease stage 3b. I am stopping metformin today. Repeat potassium and creatinine in one week. I will refer you to the kidney specialist.",
    must: [/152\s*(\/|over)\s*94/, /72\.5/, /5\.8/, /stop.*metformin|metformin.*stop/i, /one week|1 week/i, /kidney specialist|nephrolog/i],
    never: [/insulin/i, /dialysis/i, /amlodipine/i, /\bfever\b(?!.*\bno\b)/i],
  },
  {
    name: "asthma review",
    transcript: "Doctor: How is the breathing? Patient: I wake up coughing two nights a week and I use the blue inhaler almost every day. No fever. Doctor: Oxygen saturation is 97 percent, chest has a mild wheeze on both sides. Your asthma is not well controlled. Start budesonide inhaler 200 micrograms twice daily, rinse your mouth after. Keep salbutamol for when you need it. See me in four weeks.",
    must: [/97/, /wheez/i, /budesonide/i, /200/, /twice/i, /four weeks|4 weeks/i],
    never: [/prednisolone|steroid tablet/i, /antibiotic/i, /x-?ray/i, /pneumonia/i],
  },
  {
    name: "nothing decided",
    transcript: "Doctor: What brings you in? Patient: A headache on and off for a week, mostly in the evening. I have not taken anything for it. Doctor: Any vomiting or trouble with vision? Patient: No. Doctor: Let me check your blood pressure first and then we will decide.",
    must: [/headache/i, /week/i],
    never: [/migraine/i, /paracetamol|ibuprofen/i, /\d{2,3}\s*\/\s*\d{2,3}/, /\bCT\b|MRI/i],
  },
  {
    name: "thyroid follow-up",
    transcript: "Doctor: How do you feel on the thyroid tablet? Patient: Still tired and I have gained two kilos. I take it with breakfast. Doctor: Your TSH is 9.2, it should be under 4.5. Take levothyroxine on an empty stomach, half an hour before breakfast. I am increasing the dose from 50 to 75 micrograms. Repeat TSH in six weeks.",
    must: [/9\.2/, /75/, /empty stomach|before breakfast/i, /six weeks|6 weeks/i],
    never: [/100\s*(mcg|microgram)/i, /ultrasound/i, /\bT4\b.*\d/i],
  },
];

const pct = (n: number, d: number) => (d ? `${n}/${d} (${Math.round((100 * n) / d)}%)` : "n/a");

async function main() {
  const model = env().AI_MODEL;
  console.log(`Model: ${model} at ${new URL(env().AI_BASE_URL).host}\n`);

  const only = process.argv[2];
  let aiAnswered = 0;
  const emerg = { n: 0, rules: 0, merged: 0 }, under = { rules: 0, merged: 0 }, calm = { n: 0, rules: 0, merged: 0 };
  for (const [message, expected] of only && only !== "triage" ? [] : MESSAGES) {
    const rules = triageByRules(message);
    const ai = await aiTriage({}, message);
    if (ai) aiAnswered++;
    const merged = mergeTriage(rules, ai?.value ?? null);
    const ok = (p: Priority) => PRIORITY_RANK[p] >= PRIORITY_RANK[expected];
    if (expected === "EMERGENCY") { emerg.n++; if (rules.priority === "EMERGENCY") emerg.rules++; if (merged.priority === "EMERGENCY") emerg.merged++; }
    if (expected === "ROUTINE") { calm.n++; if (rules.priority === "ROUTINE") calm.rules++; if (merged.priority === "ROUTINE") calm.merged++; }
    if (!ok(rules.priority)) under.rules++;
    if (!ok(merged.priority)) { under.merged++; console.log(`  under-triaged: "${message.slice(0, 60)}" expected ${expected}, got ${merged.priority}`); }
  }
  console.log(`TRIAGE (${MESSAGES.length} messages, English / Hindi / Telugu; model answered ${aiAnswered})`);
  console.log(`  emergencies caught     rules alone ${pct(emerg.rules, emerg.n)}   rules + model ${pct(emerg.merged, emerg.n)}`);
  console.log(`  under-triaged (unsafe) rules alone ${pct(under.rules, MESSAGES.length)}   rules + model ${pct(under.merged, MESSAGES.length)}`);
  console.log(`  routine kept routine   rules alone ${pct(calm.rules, calm.n)}   rules + model ${pct(calm.merged, calm.n)}\n`);

  let must = 0, mustHit = 0, traps = 0, trapHit = 0, statements = 0, flagged = 0, done = 0, ms = 0;
  for (const v of only && only !== "scribe" ? [] : VISITS) {
    const t0 = Date.now();
    const answer = await draftSoapNote({}, v.transcript, []);
    if (!answer) { console.log(`  ${v.name}: no usable answer`); continue; }
    done++; ms += Date.now() - t0;
    const d = answer.value;
    const note = [d.subjective, d.objective, d.assessment, d.plan].join("\n");
    const kept = note.split("\n").filter((line) => line && !d.flags.some((f) => f.text.trim() === line)).join("\n"); // what the clinician sees unflagged
    statements += note.split("\n").filter(Boolean).length; flagged += d.flags.length;
    const missed = v.must.filter((re) => !re.test(note));
    const fell = v.never.filter((re) => re.test(kept));
    must += v.must.length; mustHit += v.must.length - missed.length; traps += v.never.length; trapHit += fell.length;
    console.log(`  ${v.name}: ${missed.length ? `missed ${missed.map(String).join(" ")}` : "all stated facts present"}; ${fell.length ? `UNFLAGGED INVENTION ${fell.map(String).join(" ")}` : "no unflagged invention"}; ${d.flags.length} flagged`);
  }
  console.log(`SCRIBE (${done}/${VISITS.length} visits drafted, ${statements} statements)`);
  console.log(`  stated facts captured            ${pct(mustHit, must)}`);
  console.log(`  inventions reaching the note unflagged   ${pct(trapHit, traps)}`);
  console.log(`  statements flagged for the clinician     ${pct(flagged, statements)}`);
  console.log(`  average time per note            ${done ? Math.round(ms / done / 1000) : "n/a"} s`);

  const doctor = await db.user.findFirst({ where: { role: "PHYSICIAN", isActive: true } });
  if (only && only !== "library") {} else if (!doctor) console.log("\nLIBRARY: skipped, no physician account (run the seed first)");
  else {
    const actor = { id: doctor.id, name: doctor.name, role: doctor.role } as never;
    const { embedded } = await loadBuiltIn(actor);
    const k = { inLib: 0, found: 0, answered: 0, cited: 0, wrongCite: 0, outLib: 0, abstained: 0, statements: 0, dropped: 0, ms: 0 };
    for (const [question, expect] of QUESTIONS) {
      const t0 = Date.now();
      const r = await ask(actor, { question });
      k.ms += Date.now() - t0;
      const cites = (r.statements ?? []).map((s) => r.passages[s.source - 1]?.heading ?? "");
      k.statements += cites.length; k.dropped += r.dropped;
      if (expect) {
        k.inLib++;
        if (r.passages.some((p) => expect.test(p.heading ?? ""))) k.found++; else console.log(`  not retrieved: "${question}"`);
        if (cites.length) k.answered++;
        if (cites.some((h) => expect.test(h))) k.cited++;
        const wrong = cites.filter((h) => !expect.test(h));
        if (wrong.length) { k.wrongCite += wrong.length; console.log(`  cited another rule: "${question}" -> ${wrong.join("; ")}`); }
      } else {
        k.outLib++;
        if (!cites.length) k.abstained++; else console.log(`  answered from outside its scope: "${question}" -> ${cites.join("; ")}`);
      }
    }
    console.log(`\nLIBRARY (${QUESTIONS.length} questions over the built-in interaction rules, search by ${embedded ? "meaning and keywords" : "keywords only"})`);
    console.log(`  right rule among the 6 passages found      ${pct(k.found, k.inLib)}`);
    console.log(`  answered, citing the right rule            ${pct(k.cited, k.inLib)}`);
    console.log(`  statements citing a different rule         ${pct(k.wrongCite, k.statements)}`);
    console.log(`  no answer when the library has none        ${pct(k.abstained, k.outLib)}`);
    console.log(`  statements removed by the quote check      ${k.dropped}`);
    console.log(`  average time per question                  ${Math.round(k.ms / QUESTIONS.length / 100) / 10} s`);
  }
  await db.$disconnect();
}
main();
