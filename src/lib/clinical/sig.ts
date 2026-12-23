// A prescription's instruction as fields instead of words: dose, route, how often, at what times, for how long.
// Pure. The medicines round, the printed sheet and the translations all read these fields, so none of them has to
// guess what a sentence meant.
//
// Sources: the frequency codes follow the timing abbreviations of HL7 FHIR R4 Timing (v3 GTSAbbreviation; FHIR is
// published under CC0) and the Latin abbreviations listed in the British National Formulary. The route list is a
// short local list in plain words, not a licensed code system. The default times of day are a starting convention
// only: a prescriber can change them on each prescription, and a ward should set its own round times
// (ISMP, Guidelines for Timely Administration of Scheduled Medications, 2011: each organisation defines them).
import type { Frequency } from "./nursing";

export const ROUTES = {
  ORAL: { label: "by mouth", injected: false },
  SUBLINGUAL: { label: "under the tongue", injected: false },
  IV: { label: "into a vein", injected: true },
  IM: { label: "into a muscle", injected: true },
  SC: { label: "under the skin", injected: true },
  EPIDURAL: { label: "epidural", injected: true },
  INTRATHECAL: { label: "intrathecal", injected: true },
  INHALED: { label: "inhaled", injected: false },
  NEBULISED: { label: "by nebuliser", injected: false },
  TOPICAL: { label: "on the skin", injected: false },
  EYE: { label: "into the eye", injected: false },
  EAR: { label: "into the ear", injected: false },
  NASAL: { label: "into the nose", injected: false },
  RECTAL: { label: "into the rectum", injected: false },
  VAGINAL: { label: "into the vagina", injected: false },
} as const;
export type Route = keyof typeof ROUTES;
export const isInjected = (route: string | null | undefined) => !!route && route in ROUTES && ROUTES[route as Route].injected;

export const DOSE_UNITS = ["mg", "mcg", "g", "mL", "units", "mmol", "mEq", "tablet", "capsule", "drop", "puff", "sachet", "application"] as const;

/** `times`: the default times of day, also how many times a day it is given. No `times`: worked from the last dose. */
export const FREQUENCIES: Record<string, { label: string; everyHours?: number; times?: readonly string[] }> = {
  OD: { label: "once a day", everyHours: 24, times: ["08:00"] },
  NOCTE: { label: "once a day at night", everyHours: 24, times: ["22:00"] },
  BD: { label: "twice a day", everyHours: 12, times: ["08:00", "20:00"] },
  TDS: { label: "three times a day", everyHours: 8, times: ["06:00", "14:00", "22:00"] },
  QID: { label: "four times a day", everyHours: 6, times: ["06:00", "12:00", "18:00", "22:00"] },
  Q4H: { label: "every 4 hours", everyHours: 4, times: ["02:00", "06:00", "10:00", "14:00", "18:00", "22:00"] },
  Q6H: { label: "every 6 hours", everyHours: 6, times: ["00:00", "06:00", "12:00", "18:00"] },
  Q8H: { label: "every 8 hours", everyHours: 8, times: ["06:00", "14:00", "22:00"] },
  ALT: { label: "every other day", everyHours: 48 },
  WEEKLY: { label: "once a week", everyHours: 168 },
  STAT: { label: "a single dose" },
};
export type FrequencyCode = keyof typeof FREQUENCIES;

export interface Sig {
  doseAmount: number;
  doseUnit: string;
  route: string;
  frequency?: string | null; // may be empty only for an as-needed medicine
  scheduledTimes: string[];
  asNeeded: boolean;
  minIntervalHours?: number | null;
  durationDays?: number | null;
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** "8, 20:00 14.30" -> ["08:00", "14:30", "20:00"]; null when any part is not a time of day. */
export function parseTimes(raw: string): string[] | null {
  const parts = raw.split(/[\s,;]+/).filter(Boolean).map((p) => {
    const m = /^(\d{1,2})(?:[:.](\d{2}))?$/.exec(p);
    return m ? `${m[1].padStart(2, "0")}:${m[2] ?? "00"}` : "";
  });
  return parts.every((p) => TIME.test(p)) && new Set(parts).size === parts.length ? parts.sort() : null;
}

/** Checks the fields against each other. Returns the problem in words, or null when the instruction is complete. */
export function sigProblem(s: Sig): string | null {
  if (!(s.doseAmount > 0) || s.doseAmount > 100_000) return "Enter the dose as a number greater than zero.";
  if (!(DOSE_UNITS as readonly string[]).includes(s.doseUnit)) return "Choose the unit of the dose.";
  if (!(s.route in ROUTES)) return "Choose the route.";
  const f = s.frequency ? FREQUENCIES[s.frequency] : undefined;
  if (s.frequency && !f) return "Choose how often from the list.";
  if (!f && !s.asNeeded) return "Choose how often it is given.";
  if (s.asNeeded) {
    if (s.frequency === "STAT") return "A single dose cannot also be 'only when needed'.";
    const gap = s.minIntervalHours ?? f?.everyHours;
    if (!gap || gap < 1 || gap > 168) return "For a medicine given only when needed, enter the least number of hours between two doses.";
    if (s.scheduledTimes.length) return "A medicine given only when needed has no fixed times.";
  } else if (f?.times) {
    if (s.scheduledTimes.length !== f.times.length) return `Enter ${f.times.length} time(s) of day for "${f.label}", for example ${f.times.join(", ")}.`;
    if (!s.scheduledTimes.every((t) => TIME.test(t)) || new Set(s.scheduledTimes).size !== s.scheduledTimes.length) return "Write each time of day as hours and minutes, for example 08:00, and do not repeat a time.";
    const mins = s.scheduledTimes.map((t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3))).sort((a, b) => a - b);
    // Two times minutes apart would let a dose be doubled inside the round's own window
    if (mins.some((m, i) => ((mins[(i + 1) % mins.length] - m + 1440) % 1440 || 1440) < 60)) return "Times of day must be at least an hour apart.";
  } else if (s.scheduledTimes.length) return "This schedule has no fixed times of day.";
  if (s.durationDays != null && (!Number.isInteger(s.durationDays) || s.durationDays < 1 || s.durationDays > 365)) return "Enter the number of days as a whole number from 1 to 365.";
  return null;
}

/** The same instruction in the form the medicines round already understands. */
export function sigFrequency(s: Pick<Sig, "frequency" | "asNeeded" | "minIntervalHours">): Frequency | null {
  const f = s.frequency ? FREQUENCIES[s.frequency] : undefined;
  if (s.asNeeded) return { kind: "as-needed", minHours: s.minIntervalHours ?? f?.everyHours };
  if (!f) return null;
  return f.everyHours ? { kind: "scheduled", everyHours: f.everyHours } : { kind: "once" };
}

const amount = (n: number) => String(Number(n.toFixed(3)));
const list = (items: string[], and: string) => (items.length > 1 ? `${items.slice(0, -1).join(", ")} ${and} ${items.at(-1)}` : items[0] ?? "");

/** The instruction in plain English, built from the fields. This is what is stored, printed and sent with the prescription. */
export function sigText(s: Sig): string {
  const f = s.frequency ? FREQUENCIES[s.frequency] : undefined;
  const often = s.asNeeded
    ? `only when needed, at least ${s.minIntervalHours ?? f?.everyHours} hours apart`
    : `${f!.label}${s.scheduledTimes.length ? ` at ${list(s.scheduledTimes, "and")}` : ""}`;
  return `${amount(s.doseAmount)} ${s.doseUnit} ${ROUTES[s.route as Route].label} ${often}${s.durationDays ? ` for ${s.durationDays} day${s.durationDays === 1 ? "" : "s"}` : ""}`;
}

// ─── The same instruction in Hindi and Telugu ─────────────────────────────────
// Built from the fields with fixed phrases, never by translating free text, so a number, a time or a "not" cannot be
// lost in translation. The phrases were written for this project and have NOT been reviewed by a clinician who is a
// native speaker; the English line is always printed with them. Units stay in Latin letters, as on medicine packs.
export const SHEET_LANGUAGES = { hi: "हिन्दी", te: "తెలుగు" } as const;
export type SheetLanguage = keyof typeof SHEET_LANGUAGES;

const UNIT_WORDS: Record<SheetLanguage, Record<string, string>> = {
  hi: { tablet: "गोली", capsule: "कैप्सूल", drop: "बूँद", puff: "पफ़", sachet: "पाउच", application: "बार लगाएँ" },
  te: { tablet: "మాత్ర", capsule: "క్యాప్సూల్", drop: "చుక్క", puff: "పఫ్", sachet: "సాచెట్", application: "సారి రాయాలి" },
};
const ROUTE_WORDS: Record<SheetLanguage, Record<Route, string>> = {
  hi: { ORAL: "मुँह से", SUBLINGUAL: "जीभ के नीचे", IV: "नस में (इंजेक्शन)", IM: "मांसपेशी में (इंजेक्शन)", SC: "त्वचा के नीचे (इंजेक्शन)", EPIDURAL: "एपिड्यूरल", INTRATHECAL: "इंट्राथीकल", INHALED: "साँस के साथ", NEBULISED: "नेब्युलाइज़र से", TOPICAL: "त्वचा पर", EYE: "आँख में", EAR: "कान में", NASAL: "नाक में", RECTAL: "मलद्वार में", VAGINAL: "योनि में" },
  te: { ORAL: "నోటి ద్వారా", SUBLINGUAL: "నాలుక కింద", IV: "నరంలోకి (ఇంజెక్షన్)", IM: "కండరంలోకి (ఇంజెక్షన్)", SC: "చర్మం కింద (ఇంజెక్షన్)", EPIDURAL: "ఎపిడ్యూరల్", INTRATHECAL: "ఇంట్రాథీకల్", INHALED: "శ్వాస ద్వారా", NEBULISED: "నెబ్యులైజర్ ద్వారా", TOPICAL: "చర్మంపై", EYE: "కంటిలో", EAR: "చెవిలో", NASAL: "ముక్కులో", RECTAL: "మలద్వారంలో", VAGINAL: "యోనిలో" },
};
const OFTEN_WORDS: Record<SheetLanguage, Record<string, string>> = {
  hi: { OD: "दिन में एक बार", NOCTE: "रोज़ रात को एक बार", BD: "दिन में दो बार", TDS: "दिन में तीन बार", QID: "दिन में चार बार", Q4H: "हर 4 घंटे पर", Q6H: "हर 6 घंटे पर", Q8H: "हर 8 घंटे पर", ALT: "एक दिन छोड़कर", WEEKLY: "हफ़्ते में एक बार", STAT: "केवल एक बार" },
  te: { OD: "రోజుకు ఒకసారి", NOCTE: "ప్రతి రాత్రి ఒకసారి", BD: "రోజుకు రెండుసార్లు", TDS: "రోజుకు మూడుసార్లు", QID: "రోజుకు నాలుగుసార్లు", Q4H: "ప్రతి 4 గంటలకు", Q6H: "ప్రతి 6 గంటలకు", Q8H: "ప్రతి 8 గంటలకు", ALT: "రోజు విడిచి రోజు", WEEKLY: "వారానికి ఒకసారి", STAT: "ఒక్కసారి మాత్రమే" },
};

/** The instruction in Hindi or Telugu from fixed phrases. Always print `sigText` beside it. */
export function sigTextIn(s: Sig, lang: SheetLanguage): string {
  const f = s.frequency ? FREQUENCIES[s.frequency] : undefined;
  const dose = `${amount(s.doseAmount)} ${UNIT_WORDS[lang][s.doseUnit] ?? s.doseUnit}`;
  const gap = s.minIntervalHours ?? f?.everyHours;
  const times = s.scheduledTimes.join(", ");
  if (lang === "hi") {
    const often = s.asNeeded ? `केवल ज़रूरत पड़ने पर, दो खुराक के बीच कम से कम ${gap} घंटे` : `${OFTEN_WORDS.hi[s.frequency!]}${times ? ` (समय: ${times})` : ""}`;
    return `${dose}, ${ROUTE_WORDS.hi[s.route as Route]}, ${often}${s.durationDays ? `, ${s.durationDays} दिन तक` : ""}`;
  }
  const often = s.asNeeded ? `అవసరమైనప్పుడు మాత్రమే, రెండు మోతాదుల మధ్య కనీసం ${gap} గంటలు` : `${OFTEN_WORDS.te[s.frequency!]}${times ? ` (సమయం: ${times})` : ""}`;
  return `${dose}, ${ROUTE_WORDS.te[s.route as Route]}, ${often}${s.durationDays ? `, ${s.durationDays} రోజులు` : ""}`;
}

/** The structured fields of a stored prescription, or null when it was written in words only. */
export function sigOf(m: { doseAmount: number | null; doseUnit: string | null; route: string | null; frequency: string | null; scheduledTimes: string[]; asNeeded: boolean; minIntervalHours: number | null; durationDays: number | null }): Sig | null {
  if (m.doseAmount == null || !m.doseUnit || !m.route || (!m.frequency && !m.asNeeded)) return null;
  return { doseAmount: m.doseAmount, doseUnit: m.doseUnit, route: m.route, frequency: m.frequency, scheduledTimes: m.scheduledTimes, asNeeded: m.asNeeded, minIntervalHours: m.minIntervalHours, durationDays: m.durationDays };
}
