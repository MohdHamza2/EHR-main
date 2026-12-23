// Ward nursing rules: when a prescribed dose is due, and when urine output is low. Pure functions; no database.
//
// Sources:
//  - Dose frequency words and Latin abbreviations: British National Formulary, "Abbreviations and symbols" (od, bd, tds, qds, nocte, mane, prn, stat).
//  - How late or early a scheduled dose may be: ISMP Acute Care Guidelines for Timely Administration of Scheduled
//    Medications (2011): doses given daily or less often within 2 hours of the scheduled time; doses given more often
//    than daily (but not more often than every 4 hours) within 1 hour.
//  - A prescription that gives no fixed interval (as needed with no interval, or wording this file cannot read) has no
//    schedule, so no dosing rule is applied to it. The only check is a repeat-entry guard: a second "given" within
//    REPEAT_GUARD_HOURS asks for a reason. That is a documentation check against charting one dose twice, not a clinical limit.
//  - Which medicines need an independent second check before they are given: Institute for Safe Medication Practices,
//    "List of High-Alert Medications in Acute Care Settings" (the classes named below are from that list; it is not the
//    whole list, and each clinic must review it), and ISMP's guidance on independent double checks: a second person
//    verifies separately, and the check is used selectively for high-alert medicines.
//  - Low urine output: KDIGO Clinical Practice Guideline for Acute Kidney Injury (2012), section 2.1.2, stage 1:
//    urine volume below 0.5 mL/kg/h for 6 to 12 hours.

export type Frequency = { kind: "scheduled"; everyHours: number } | { kind: "as-needed"; /** the interval the prescriber wrote, as in "every 6 hours as needed" */ minHours?: number } | { kind: "once" };

const WORDS: [RegExp, number][] = [
  [/\b(four times|4 times|qid|qds|6[- ]hourly)\b/, 6],
  [/\b(three times|thrice|3 times|tds|tid|8[- ]hourly)\b/, 8],
  [/\b(twice|two times|2 times|bd|bid|12[- ]hourly)\b/, 12],
  [/\b(alternate days?|every other day)\b/, 48],
  [/\b(once|daily|every day|od|qd|nocte|mane|at night|at bedtime|in the morning|every morning|every night|hs)\b/, 24],
];

/** What the prescription text says about timing, or null when it says nothing a schedule can be built from. */
// Times of day a dose can be tied to. Evening and night count as one: "every evening at bedtime" is a single dose.
const DAY_PARTS = [/\b(morning|mane)\b/, /\b(noon|midday|afternoon)\b/, /\b(evening|night|nocte|bedtime|hs)\b/];
const TIMES = /\b(?:twice|thrice|(?:two|three|four|five|six|\d+)\s*(?:times|x))\b/;
/** "every 6 hours", "q8h", "every 4-6 hours" (the shorter end of a range). */
function statedHours(s: string) {
  const m = /\b(?:every|q)\s*(\d{1,2})(?:\s*(?:-|to)\s*\d{1,2})?\s*(?:h|hr|hrs|hours?|hourly)\b/.exec(s);
  return m && +m[1] >= 1 && +m[1] <= 72 ? +m[1] : undefined;
}

export function frequencyOf(instruction: string | null | undefined): Frequency | null {
  // How long the course runs ("for 1 week", "x 5 days") says nothing about how often
  const s = (instruction ?? "").toLowerCase().replace(/\b(?:for|x)\s*(?:\d+|a|one|two|three|four|five|six|seven|ten)\s*(?:days?|weeks?|months?)\b/g, " ");
  if (!s.trim()) return null;
  if (/\b(prn|as needed|as required|when required|if needed|sos)\b/.test(s)) return { kind: "as-needed", minHours: statedHours(s) }; // never a schedule; a stated interval is the least time between doses
  // A schedule that changes part-way ("stat then daily") or runs by the month is not built here: it is shown as "no timing", never guessed
  if (/\b(then|followed by|months?|monthly|fortnight(ly)?)\b/.test(s)) return null;
  if (/\b(stat|single dose|one dose only|once only)\b/.test(s)) return { kind: "once" };
  // Weekly medicines (methotrexate is the dangerous one): only a plain once a week is a schedule. "Twice weekly" must never read as twice a day.
  if (/\bweek(ly|s)?\b/.test(s)) return (/\b(?:once|every|each|per|a)\s+week\b|\bweekly\b/.test(s) && !TIMES.test(s)) ? { kind: "scheduled", everyHours: 168 } : null;
  const every = statedHours(s);
  if (every) return { kind: "scheduled", everyHours: every };
  for (const [re, hours] of WORDS) {
    if (hours === 24) {
      // "every morning and evening" is twice a day, not once. With "once" as well the text contradicts itself: no schedule is guessed.
      const parts = DAY_PARTS.filter((p) => p.test(s)).length;
      if (parts > 1) return /\bonce\b/.test(s) ? null : { kind: "scheduled", everyHours: 24 / parts };
    }
    if (re.test(s)) return { kind: "scheduled", everyHours: hours };
  }
  return null;
}

/** How the round reads a prescription, in words a prescriber or nurse can compare with what was meant. */
export function describeFrequency(f: Frequency | null): string {
  if (!f) return "no timing could be read";
  if (f.kind === "once") return "a single dose";
  if (f.kind === "as-needed") return f.minHours ? `only when needed, at least ${f.minHours} hours apart` : "only when needed";
  const h = f.everyHours;
  const plain = h === 24 ? "once a day" : h === 12 ? "twice a day" : h === 8 ? "three times a day" : h === 6 ? "four times a day" : h === 48 ? "every other day" : h === 168 ? "once a week" : null;
  return plain ? `${plain} (every ${h} hours)` : `every ${h} hours`;
}

// A starter set of ISMP high-alert classes, matched on the words of the prescription (name and instructions together).
// Generic names and the brand names most often written instead of them. A brand that is not here gets no check: the
// list is a floor, not the whole of a ward's policy. Potassium, magnesium and digoxin count only when injected.
const INJECTED = /\b(inj|injection|injectable|infusion|iv|ivi|intravenous|intravenously|concentrate|ampoule|ampoules|amp|vial|drip|bolus)\b/;
const HIGH_ALERT: [RegExp, string, injectedOnly?: boolean][] = [
  [/\b(insulin|glargine|detemir|degludec|aspart|lispro|glulisine|lantus|basalog|toujeo|tresiba|levemir|humalog|novorapid|novomix|mixtard|actrapid|huminsulin|insulatard|apidra|ryzodeg)\b/, "insulin"],
  [/\b(warfarin|acenocoumarol|nicoumalone|acitrom|heparin|enoxaparin|clexane|lovenox|dalteparin|fragmin|fondaparinux|apixaban|eliquis|rivaroxaban|xarelto|dabigatran|pradaxa|edoxaban)\b/, "anticoagulant"],
  [/\b(morphine|fentanyl|oxycodone|hydromorphone|pethidine|meperidine|methadone|buprenorphine|tramadol|codeine|tapentadol|pentazocine)\b/, "opioid"],
  [/\bmethotrexate\b/, "methotrexate"],
  [/\bpotassium (chloride|phosphate)\b|\bkcl\b/, "injected potassium", true],
  [/\bmagnesium sul(ph|f)ate\b|\bmgso4\b/, "injected magnesium", true],
  [/\bdigoxin\b/, "injected digoxin", true],
];
/** The high-alert class of a medicine, or null. Such a dose needs a second person's independent check before it is recorded as given. */
export function highAlert(drug: string, instruction: string | null = ""): string | null {
  const text = `${drug} ${instruction ?? ""}`.toLowerCase().replace(/\bi\.v\./g, "iv");
  return HIGH_ALERT.find(([re, , injectedOnly]) => re.test(text) && (!injectedOnly || INJECTED.test(text)))?.[1] ?? null;
}
/** How long a second check stays usable. A working window for the bedside, not a clinical limit. */
export const CHECK_VALID_MINUTES = 30;

const HOUR = 3600_000;
/** ISMP window either side of the scheduled time. */
export const graceHours = (everyHours: number) => (everyHours >= 24 ? 2 : 1);

export type DoseState = "due" | "overdue" | "not-due" | "as-needed" | "done" | "unscheduled";
export interface DoseStatus { state: DoseState; dueAt?: Date; /** Before this moment a further dose is early and needs a reason. */ earliest?: Date }

/**
 * Where a prescription stands on the round.
 * `lastHandled` is the latest record of any kind (given, held or refused): it closes that dose slot.
 * `lastGiven` is the latest dose actually given: the early-dose guard counts only from that.
 */
// shortcut: a fixed 1-hour repeat-entry guard where the prescription gives no interval, upgrade when prescriptions carry a structured minimum interval
export const REPEAT_GUARD_HOURS = 1;
const after = (d: Date | undefined, hours: number) => d && new Date(d.getTime() + hours * HOUR);

export function doseStatus(f: Frequency | null, lastHandled: Date | undefined, lastGiven: Date | undefined, now = new Date()): DoseStatus {
  if (!f) return { state: "unscheduled", earliest: after(lastGiven, REPEAT_GUARD_HOURS) };
  if (f.kind === "as-needed") return { state: "as-needed", earliest: after(lastGiven, f.minHours ?? REPEAT_GUARD_HOURS) };
  if (f.kind === "once") return lastGiven ? { state: "done" } : { state: lastHandled ? "not-due" : "due" };
  const span = f.everyHours * HOUR, grace = graceHours(f.everyHours) * HOUR;
  const earliest = lastGiven && new Date(lastGiven.getTime() + span - grace);
  if (!lastHandled) return { state: "due", earliest }; // first dose of the stay: due, never called overdue, because the prescriber may have meant the next usual time
  const dueAt = new Date(lastHandled.getTime() + span);
  const state = now.getTime() > dueAt.getTime() + grace ? "overdue" : now.getTime() >= dueAt.getTime() - grace ? "due" : "not-due";
  return { state, dueAt, earliest };
}

/** True when giving now would be earlier than the schedule allows after the last dose given. */
export const tooEarly = (s: DoseStatus, now = new Date()) => !!s.earliest && now.getTime() < s.earliest.getTime();

// ─── Fluid balance ────────────────────────────────────────────────────────────
export const FLUID_IN = { ORAL: "Oral", IV: "Intravenous", TUBE: "Feeding tube" } as const;
export const FLUID_OUT = { URINE: "Urine", VOMIT: "Vomit", DRAIN: "Drain", STOOL: "Loose stool", OTHER_OUT: "Other loss" } as const;
export const FLUID_ROUTES = { ...FLUID_IN, ...FLUID_OUT } as const;
export type FluidRoute = keyof typeof FLUID_ROUTES;
export const isIntake = (route: string) => route in FLUID_IN;

export interface FluidRow { route: string; volumeMl: number; at: Date }

/** Intake, output and balance over the hours before `now`. */
export function fluidBalance(rows: FluidRow[], now = new Date(), hours = 24) {
  const since = now.getTime() - hours * HOUR;
  let intake = 0, output = 0;
  for (const r of rows) {
    if (r.at.getTime() <= since || r.at.getTime() > now.getTime()) continue;
    if (isIntake(r.route)) intake += r.volumeMl;
    else output += r.volumeMl;
  }
  return { intake, output, balance: intake - output, hours };
}

export const URINE_WINDOW_HOURS = 6;
export const URINE_LOW_ML_KG_H = 0.5;

/**
 * Urine output over the last 6 hours against the KDIGO stage 1 limit.
 * Returns null when it cannot be judged: no weight, or urine has not been measured for a full 6 hours
 * (an empty chart means "not charted", not "no urine").
 */
export function urineOutput(rows: FluidRow[], weightKg: number | undefined, now = new Date()): { mlPerKgHour: number; low: boolean } | null {
  if (!weightKg || weightKg < 2 || weightKg > 400) return null;
  const urine = rows.filter((r) => r.route === "URINE" && r.at.getTime() <= now.getTime());
  const since = now.getTime() - URINE_WINDOW_HOURS * HOUR;
  if (!urine.some((r) => r.at.getTime() <= since)) return null; // charting started less than 6 hours ago
  const total = urine.filter((r) => r.at.getTime() > since).reduce((n, r) => n + r.volumeMl, 0);
  const mlPerKgHour = Math.round((total / weightKg / URINE_WINDOW_HOURS) * 100) / 100;
  return { mlPerKgHour, low: mlPerKgHour < URINE_LOW_ML_KG_H };
}
