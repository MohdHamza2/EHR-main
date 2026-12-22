// Inbox triage. Red-flag rules run first and are deterministic; a model may raise the
// priority they assign but can never lower it. Over-triage is the intended failure mode:
// "no chest pain" still escalates, because a missed emergency costs more than a quick look.
import { LOCAL_KEYWORDS } from "@/lib/clinicalEngine";

export type Priority = "ROUTINE" | "SOON" | "URGENT" | "EMERGENCY";
export type Category = "GENERAL" | "SYMPTOM" | "REFILL" | "RESULT" | "APPOINTMENT" | "BILLING";
export const PRIORITY_RANK: Record<Priority, number> = { ROUTINE: 0, SOON: 1, URGENT: 2, EMERGENCY: 3 };

/** The priorities a thread may be raised from. Used as a write condition so a raise can never lower a newer, higher triage. */
export const prioritiesBelow = (p: Priority) => (Object.keys(PRIORITY_RANK) as Priority[]).filter((q) => PRIORITY_RANK[q] < PRIORITY_RANK[p]);

const EMERGENCY: [RegExp, string][] = [
  [/chest (pain|pressure|tightness)|pain in (my |the )?chest|(pressure|weight|heaviness|heavy|tight\w*|squeez\w*|sitting) (on|in) (my|his|her|the) chest/, "chest pain"],
  [/can'?t breathe|cannot breathe|difficulty breathing|struggling to breathe|short(ness)? of breath|breathless/, "breathing difficulty"],
  [/face (is )?droop|slurred speech|can'?t speak|weakness (on|in) one side|sudden numbness|one side of (my|the) (body|face)/, "possible stroke"],
  [/suicid|kill myself|end my life|want to die|do(n'?t| not) want to live|self[- ]harm|hurt myself/, "risk of self-harm"],
  [/vomiting blood|coughing (up )?blood|black stools?|bleeding (heavily|a lot)|won'?t stop bleeding|heavy bleeding/, "serious bleeding"],
  [/unconscious|unresponsive|not waking up|won'?t wake|passed out|fainted|collapsed|seizure|convulsion|fits?\b/, "collapse or seizure"],
  [/throat (is )?(swelling|closing)|(lips?|tongue|face) (is |are )?swell|anaphyla/, "possible anaphylaxis"],
  [/overdose|took too many|(took|swallowed|drank) all (my|the|his|her)\b.{0,25}(tablets?|pills?|medicines?)|(swallowed|drank|ate) .{0,20}poison/, "possible overdose"],
  [/(fever|temperature).{0,60}stiff neck|stiff neck.{0,60}(fever|temperature)/, "fever with a stiff neck"],
];
const URGENT: [RegExp, string][] = [
  [/(fever|temperature).{0,25}(10[3-9]|39(\.\d)?|4[01])|high fever/, "high fever"],
  [/severe (pain|headache)|worst headache|unbearable/, "severe pain"],
  [/blood in (my |the )?(urine|stool|pee|poo)/, "blood in urine or stool"],
  [/can'?t keep (anything|food|water|fluids) down|vomiting (all day|for \d+ days)|dehydrat/, "persistent vomiting"],
  [/(sugar|glucose).{0,20}(\b[3-9]\d{2}\b|very (high|low)|\b[1-5]\d\b)/, "blood sugar out of range"],
  [/rash.{0,30}fever|fever.{0,30}rash/, "rash with fever"],
  [/head injury|hit (my|his|her) head/, "head injury"],
  [/confus|disoriented|not making sense/, "new confusion"],
  [/pregnan.{0,40}(bleed|pain)|(bleed|pain).{0,40}pregnan/, "pregnancy concern"],
  [/allergic reaction|reaction to (the |my )?(medicine|tablet|drug|injection)/, "possible drug reaction"],
];
const SOON: [RegExp, string][] = [
  [/ran out|run out|last (tablet|dose|pill)|no (medicine|tablets|pills) left|finished (my )?(medicine|tablets)/, "medicine has run out"],
  [/fever|vomit|diarrh|dizz|swelling|swollen|side effect|getting worse|not improving|pain|burning|cough|rash|headache|bleed|injur/, "symptom reported"],
];
const CATEGORY: [RegExp, Category][] = [
  [/refill|repeat prescription|ran out|run out|renew (my )?(prescription|medicine)|no (medicine|tablets|pills) left/, "REFILL"],
  [/appointment|reschedul|book (a |an )?(visit|slot)|cancel my/, "APPOINTMENT"],
  [/result|report|lab|blood test|scan|x-?ray/, "RESULT"],
  [/bill|payment|invoice|insurance|receipt|refund/, "BILLING"],
];

/** Map Hindi and Telugu symptom words (romanised or native script) to English before matching. */
export function toEnglishSymptoms(text: string): string {
  let out = ` ${text.toLowerCase()} `;
  for (const [local, english] of Object.entries(LOCAL_KEYWORDS).sort((a, b) => b[0].length - a[0].length)) {
    out = out.split(/[a-z]/.test(local) ? new RegExp(`(?<![a-z])${local.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z])`) : local).join(` ${english} `);
  }
  return out.trim();
}

export interface Triage {
  priority: Priority;
  category: Category;
  reason: string;
}

export function triageByRules(message: string): Triage {
  const text = toEnglishSymptoms(message);
  const hit = (rules: [RegExp, string][]) => rules.filter(([re]) => re.test(text)).map(([, why]) => why);
  const e = hit(EMERGENCY), u = hit(URGENT), s = hit(SOON);
  const priority: Priority = e.length ? "EMERGENCY" : u.length ? "URGENT" : s.length ? "SOON" : "ROUTINE";
  const reasons = e.length ? e : u.length ? u : s;
  const category = CATEGORY.find(([re]) => re.test(text))?.[1] ?? (e.length || u.length || s.length ? "SYMPTOM" : "GENERAL");
  return { priority, category: e.length || u.length ? "SYMPTOM" : category, reason: reasons.length ? `Red-flag rule: ${reasons.join(", ")}` : "No red flags detected" };
}

/** A model's opinion can only escalate. */
export function mergeTriage(rules: Triage, ai: Partial<Triage> | null): Triage & { by: "rules" | "ai" } {
  if (ai?.priority && PRIORITY_RANK[ai.priority] > PRIORITY_RANK[rules.priority])
    return { priority: ai.priority, category: rules.category === "GENERAL" && ai.category ? ai.category : rules.category, reason: ai.reason?.slice(0, 300) || "Escalated by AI review", by: "ai" };
  return { ...rules, by: "rules" };
}
