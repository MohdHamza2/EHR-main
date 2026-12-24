// A laboratory report in words: a culture with its organisms and sensitivities, a microscopy report, or any result
// that is not a single number. Pure. The system stores what the laboratory reported and never interprets it: S, I and R
// are the laboratory's own reading against its own breakpoints (CLSI and EUCAST tables are not embedded here).
import { z } from "zod";

export const REPORT_KINDS = { CULTURE: "Culture and sensitivity", MICROSCOPY: "Microscopy", NARRATIVE: "Report in words" } as const;
export type ReportKind = keyof typeof REPORT_KINDS;
export const MAX_REPORT_TEXT = 8000;

/** S, I, R as HL7 v2 table 0078 carries them, plus the two newer categories laboratories send. */
export const SUSCEPTIBILITY = { S: "sensitive", I: "intermediate", R: "resistant", SDD: "sensitive, dose-dependent", NS: "not sensitive" } as const;
export const isSusceptibility = (flag: string) => flag.toUpperCase() in SUSCEPTIBILITY;

export const isolateSchema = z.object({
  organism: z.string().trim().min(2).max(160),
  quantity: z.string().trim().max(80).optional(),
  susceptibilities: z.array(z.object({ antibiotic: z.string().trim().min(2).max(80), result: z.enum(["S", "I", "R", "SDD", "NS"]), mic: z.string().trim().max(40).optional() })).max(60),
});
export type Isolate = z.infer<typeof isolateSchema>;
export const isolatesSchema = z.array(isolateSchema).max(10);

/** What kind of report a test name suggests, when the laboratory sent no organisms to settle it. */
export function kindOf(testName: string, hasIsolates: boolean): ReportKind {
  if (hasIsolates || /\b(culture|c\s*&\s*s|c\/s|sensitivity|susceptibility)\b/i.test(testName)) return "CULTURE";
  if (/\b(gram|microscopy|smear|stain|wet mount|afb|z-?n|koh|malaria(l)? parasite|peripheral (blood )?film)\b/i.test(testName)) return "MICROSCOPY";
  return "NARRATIVE";
}

/**
 * Organisms and sensitivities as a laboratory technician types them, one item to a line:
 *   Escherichia coli | >100,000 CFU/mL
 *   ampicillin R
 *   nitrofurantoin S 16
 * A line ending in S, I, R, SDD or NS (optionally followed by the MIC) is a sensitivity of the organism above it;
 * any other line names an organism, with its quantity after a "|". Returns the problem in words when a line fits neither.
 */
export function parseIsolates(text: string): { isolates: Isolate[] } | { problem: string } {
  const isolates: Isolate[] = [];
  for (const line of text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    const s = /^(.+?)\s+(SDD|NS|S|I|R)(?:\s+(\S.{0,38}))?$/i.exec(line);
    if (s && isolates.length) isolates.at(-1)!.susceptibilities.push({ antibiotic: s[1].replace(/[:=-]\s*$/, "").trim(), result: s[2].toUpperCase() as Isolate["susceptibilities"][number]["result"], mic: s[3]?.trim() || undefined });
    else if (s) return { problem: `"${line}" looks like a sensitivity, but no organism is named above it. Put the organism on its own line first.` };
    else {
      const [organism, quantity] = line.split("|").map((p) => p.trim());
      isolates.push({ organism, quantity: quantity || undefined, susceptibilities: [] });
    }
  }
  const checked = isolatesSchema.safeParse(isolates);
  return checked.success ? { isolates: checked.data } : { problem: "Each organism needs a name of at least two letters, and each sensitivity an antibiotic name. At most 10 organisms and 60 antibiotics each." };
}

/** Isolates as stored (JSON) back into the type, dropping anything that is not one. */
export const isolatesOf = (stored: unknown): Isolate[] => { const r = isolatesSchema.safeParse(stored); return r.success ? r.data : []; };

/** Tests whose result is a report in words. They can be ordered like the numeric tests and are answered with a report. */
export const REPORT_TESTS = [
  "Urine culture and sensitivity", "Blood culture and sensitivity", "Sputum culture and sensitivity", "Wound swab culture and sensitivity", "Stool culture and sensitivity",
  "Urine microscopy", "Gram stain", "Sputum AFB smear", "Malaria parasite smear", "Peripheral blood film",
] as const;
export const findReportTest = (name: string) => REPORT_TESTS.find((t) => t.toLowerCase() === name.trim().toLowerCase());
