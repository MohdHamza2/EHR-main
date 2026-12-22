// Reads an HL7 version 2 result message (ORU^R01), the format laboratory analysers and lab systems send.
// Pure: text in, plain object out. Field positions follow the HL7 v2.5.1 standard, chapters 2, 3 and 7.

export interface Hl7Observation {
  code: string; // OBX-3.1
  name: string; // OBX-3.2
  system: string; // OBX-3.3, e.g. "LN" for LOINC
  value: number;
  unit: string;
  low?: number;
  high?: number;
  at?: Date;
}

export interface Hl7Result {
  controlId: string; // MSH-10, unique per message
  facility: string; // MSH-4
  patient: { mrn: string; familyName: string; givenName: string; dateOfBirth?: string }; // dateOfBirth as YYYY-MM-DD
  placerOrder?: string; // OBR-2: the order number we issued
  observations: Hl7Observation[];
  /** Results that are not a plain number (text, cultures, ">100"): listed so nothing is dropped silently. */
  skipped: string[];
}

export class Hl7Error extends Error {}

/** YYYYMMDD[HHMM[SS]][+ZZZZ]. Without an offset the time is taken as the server's local time. */
const unitKey = (u: string) => u.toLowerCase().replace(/[\s[\]{}_]/g, "").replace(/[µμ]/g, "u").replace(/²/g, "2").replace(/\*/g, "^").replace(/^x/, "");
/** True when two spellings name the same unit (mg/dL and mg/dl, 10*3/uL and 10^3/uL). Different units are never converted. */
export const sameUnit = (a: string, b: string) => unitKey(a) === unitKey(b);

export const MAX_OBSERVATIONS = 100;

export function hl7Date(s: string): Date | undefined {
  const m = /^(\d{4})(\d{2})(\d{2})(?:(\d{2})(\d{2})(\d{2})?)?(?:\.\d+)?([+-]\d{4})?$/.exec(s.trim());
  if (!m) return undefined;
  const [y, mo, d, h, mi, sec] = [m[1], m[2], m[3], m[4] ?? "0", m[5] ?? "0", m[6] ?? "0"].map(Number);
  const date = m[7]
    ? new Date(Date.UTC(y, mo - 1, d, h, mi, sec) - (Number(m[7].slice(0, 3)) * 60 + Number(m[7][0] + m[7].slice(3))) * 60_000)
    : new Date(y, mo - 1, d, h, mi, sec);
  return Number.isNaN(date.getTime()) || date.getMonth() !== (m[7] ? date.getMonth() : mo - 1) ? undefined : date;
}

/** "3.5-5.1", "3.5 - 5.1", "<5.7", ">=60" */
export function hl7Range(s: string): { low?: number; high?: number } {
  const t = s.trim();
  const pair = /^(-?\d+(?:\.\d+)?)\s*-\s*(-?\d+(?:\.\d+)?)$/.exec(t);
  if (pair) return { low: Number(pair[1]), high: Number(pair[2]) };
  const one = /^([<>])=?\s*(-?\d+(?:\.\d+)?)$/.exec(t);
  return one ? (one[1] === "<" ? { high: Number(one[2]) } : { low: Number(one[2]) }) : {};
}

export function parseOru(text: string): Hl7Result {
  const lines = text.replace(/^[\s\u000b]+|[\s\u001c]+$/g, "").split(/\r\n|\r|\n/).map((l) => l.trim()).filter(Boolean);
  const msh = lines[0] ?? "";
  if (!msh.startsWith("MSH") || msh.length < 8) throw new Hl7Error("This is not an HL7 message: it must start with MSH.");
  const fs = msh[3], [cs, , esc] = [msh[4], msh[5], msh[6]];
  const unescape = (v: string) => (esc ? v.split(`${esc}F${esc}`).join(fs).split(`${esc}S${esc}`).join(cs).split(`${esc}E${esc}`).join(esc) : v);
  const seg = (name: string) => lines.filter((l) => l.startsWith(name + fs)).map((l) => l.split(fs));
  const comp = (field: string | undefined, n: number) => unescape((field ?? "").split(cs)[n - 1] ?? "").trim();

  // After splitting, MSH fields are one position lower than their number because MSH-1 is the separator itself.
  const mshF = msh.split(fs);
  const type = mshF[8] ?? "";
  if (!type.startsWith(`ORU${cs}R01`) && type !== "ORU") throw new Hl7Error(`Only result messages (ORU^R01) can be imported; this one is "${type || "unknown"}".`);
  const pid = seg("PID")[0];
  if (!pid) throw new Hl7Error("The message has no patient (PID) segment.");
  const ids = (pid[3] ?? "").split("~");
  const mrn = comp(ids.find((r) => r.split(cs)[4] === "MR") ?? ids[0], 1);
  if (!mrn) throw new Hl7Error("The message has no patient identifier (PID-3).");
  const dob = hl7Date((pid[7] ?? "").slice(0, 8));

  const obr = seg("OBR")[0];
  const obrTime = hl7Date(obr?.[7] ?? "");
  const observations: Hl7Observation[] = [], skipped: string[] = [];
  if (seg("OBX").length > MAX_OBSERVATIONS) throw new Hl7Error(`The message has more than ${MAX_OBSERVATIONS} results. Split it and import each part.`);
  for (const obx of seg("OBX")) {
    const name = (comp(obx[3], 2) || comp(obx[3], 1) || "unnamed").slice(0, 120);
    const raw = unescape(obx[5] ?? "").trim();
    const status = (obx[11] ?? "").trim();
    if (["X", "D", "W", "I", "N"].includes(status)) { skipped.push(`${name}: not a final result (status ${status})`); continue; }
    if (!/^-?\d+(?:\.\d+)?$/.test(raw)) { skipped.push(`${name}: "${raw.slice(0, 40)}" is not a plain number`); continue; }
    observations.push({ code: comp(obx[3], 1), name, system: comp(obx[3], 3), value: Number(raw), unit: comp(obx[6], 1), ...hl7Range(unescape(obx[7] ?? "")), at: hl7Date(obx[14] ?? "") ?? obrTime });
  }
  return {
    controlId: (mshF[9] ?? "").trim(),
    facility: comp(mshF[3], 1),
    patient: { mrn, familyName: comp(pid[5], 1), givenName: comp(pid[5], 2), dateOfBirth: dob && `${(pid[7] ?? "").slice(0, 4)}-${(pid[7] ?? "").slice(4, 6)}-${(pid[7] ?? "").slice(6, 8)}` },
    placerOrder: comp(obr?.[2], 1) || undefined,
    observations,
    skipped,
  };
}
