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
  /** The same results, name and reason apart, for the clinicians' list. */
  notFiled: { name: string; reason: string }[];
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
  const lines = text.replace(/[\u000b\u001c]/g, "").trim().split(/\r\n|\r|\n/).map((l) => l.trim()).filter(Boolean);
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
  // Every result in the message is filed under one patient, so a message for several patients would put results in the wrong chart
  if (seg("PID").length > 1) throw new Hl7Error("The message holds results for more than one patient. Send one patient in each message.");
  const ids = (pid[3] ?? "").split("~");
  const mrn = comp(ids.find((r) => r.split(cs)[4] === "MR") ?? ids[0], 1);
  if (!mrn) throw new Hl7Error("The message has no patient identifier (PID-3).");
  const dob = hl7Date((pid[7] ?? "").slice(0, 8));

  const obr = seg("OBR")[0];
  const obrTime = hl7Date(obr?.[7] ?? "");
  const observations: Hl7Observation[] = [], skipped: string[] = [], notFiled: { name: string; reason: string }[] = [];
  const skip = (name: string, reason: string) => { skipped.push(`${name}: ${reason}`); notFiled.push({ name, reason }); };
  if (seg("OBX").length > MAX_OBSERVATIONS) throw new Hl7Error(`The message has more than ${MAX_OBSERVATIONS} results. Split it and import each part.`);
  for (const obx of seg("OBX")) {
    const name = (comp(obx[3], 2) || comp(obx[3], 1) || "unnamed").slice(0, 120);
    const raw = unescape(obx[5] ?? "").trim();
    const status = (obx[11] ?? "").trim();
    if (["X", "D", "W", "I", "N"].includes(status)) { skip(name, `not a final result (status ${status})`); continue; }
    if (!/^-?\d+(?:\.\d+)?$/.test(raw)) { skip(name, `"${raw.length > 240 ? `${raw.slice(0, 240)}… (cut short: read the laboratory's own report)` : raw}" is not a plain number`); continue; }
    observations.push({ code: comp(obx[3], 1), name, system: comp(obx[3], 3), value: Number(raw), unit: comp(obx[6], 1), ...hl7Range(unescape(obx[7] ?? "")), at: hl7Date(obx[14] ?? "") ?? obrTime });
  }
  return {
    controlId: (mshF[9] ?? "").trim().slice(0, 120),
    facility: comp(mshF[3], 1).slice(0, 120),
    patient: { mrn, familyName: comp(pid[5], 1), givenName: comp(pid[5], 2), dateOfBirth: dob && `${(pid[7] ?? "").slice(0, 4)}-${(pid[7] ?? "").slice(4, 6)}-${(pid[7] ?? "").slice(6, 8)}` },
    placerOrder: comp(obr?.[2], 1) || undefined,
    observations,
    skipped,
    notFiled,
  };
}

// ─── Outbound messages (HL7 v2.5.1) ───────────────────────────────────────────
// Built by hand from the published segment definitions: ADT^A01/A02/A03 (chapter 3), OML^O21 (chapter 4), ACK (chapter 2).

const ESCAPES: Record<string, string> = { "\\": "\\E\\", "|": "\\F\\", "^": "\\S\\", "&": "\\T\\", "~": "\\R\\" };
/** Makes free text safe inside a field: separators are escaped and line breaks, which would start a new segment, become spaces. */
export const hl7Escape = (v: string | null | undefined) => (v ?? "").replace(/[\r\n\u000b\u001c]+/g, " ").replace(/[\\|^&~]/g, (c) => ESCAPES[c]).trim();
/** A time in UTC with its offset, so the receiver cannot misread the time zone. */
export const hl7Stamp = (d: Date) => `${d.toISOString().slice(0, 19).replace(/\D/g, "")}+0000`;
const hl7Day = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, "");

export interface Hl7Sender { app: string; facility: string }
export interface Hl7Patient { mrn: string; familyName: string; givenName: string; dateOfBirth: Date; gender: string }

/** Joins fields given by their HL7 position (1-based after the segment name); gaps become empty fields. */
const segment = (name: string, fields: Record<number, string | undefined>) => {
  const out: string[] = [];
  for (const [n, v] of Object.entries(fields)) if (v !== undefined) out[Number(n) - 1] = v;
  return [name, ...Array.from(out, (v) => v ?? "")].join("|");
};
const msh = (s: Hl7Sender, type: string, controlId: string, at: Date) => `MSH|^~\\&|${hl7Escape(s.app)}|${hl7Escape(s.facility)}|||${hl7Stamp(at)}||${type}|${hl7Escape(controlId).slice(0, 20)}|P|2.5.1`;
const pid = (s: Hl7Sender, p: Hl7Patient) => segment("PID", {
  1: "1", 3: `${hl7Escape(p.mrn)}^^^${hl7Escape(s.facility)}^MR`, 5: `${hl7Escape(p.familyName)}^${hl7Escape(p.givenName)}`, 7: hl7Day(p.dateOfBirth),
  8: ({ MALE: "M", FEMALE: "F", OTHER: "O" } as Record<string, string>)[p.gender] ?? "U",
});

export const ADT_EVENTS = { A01: "admission", A02: "transfer", A03: "discharge" } as const;
export interface AdtInput {
  event: keyof typeof ADT_EVENTS; controlId: string; at: Date; sender: Hl7Sender; patient: Hl7Patient;
  visit: { number: string; ward: string; bed: string; priorWard?: string; priorBed?: string; attending: string; reason: string; admittedAt: Date; dischargedAt?: Date | null; disposition?: string | null };
}

/** Admission (A01), transfer (A02) or discharge (A03) notification for a hospital stay. */
export function buildAdt(i: AdtInput): string {
  const v = i.visit, place = (ward: string, bed: string) => `${hl7Escape(ward)}^^${hl7Escape(bed)}`;
  return [
    msh(i.sender, `ADT^${i.event}^ADT_${i.event}`, i.controlId, i.at),
    `EVN|${i.event}|${hl7Stamp(i.at)}`,
    pid(i.sender, i.patient),
    segment("PV1", {
      1: "1", 2: "I", 3: place(v.ward, v.bed), ...(v.priorWard ? { 6: place(v.priorWard, v.priorBed ?? "") } : {}), 7: `^${hl7Escape(v.attending)}`, 19: hl7Escape(v.number),
      ...(v.disposition ? { 36: hl7Escape(v.disposition) } : {}), 44: hl7Stamp(v.admittedAt), ...(v.dischargedAt ? { 45: hl7Stamp(v.dischargedAt) } : {}),
    }),
    segment("PV2", { 3: `^${hl7Escape(v.reason)}` }),
  ].join("\r") + "\r";
}

export interface OrderInput {
  controlId: string; at: Date; sender: Hl7Sender; patient: Hl7Patient;
  order: { id: string; orderedAt: Date; orderedBy: string; urgent: boolean; reason?: string | null; tests: { name: string; loinc?: string }[] };
}

/** Laboratory order (OML^O21). The order's id travels as the placer number (ORC-2, OBR-2), which is what a returning result is matched on. */
export function buildOml(i: OrderInput): string {
  const o = i.order, placer = hl7Escape(o.id);
  return [
    msh(i.sender, "OML^O21^OML_O21", i.controlId, i.at),
    pid(i.sender, i.patient),
    ...o.tests.flatMap((t, n) => [
      segment("ORC", { 1: "NW", 2: placer, 9: hl7Stamp(o.orderedAt), 12: `^${hl7Escape(o.orderedBy)}` }),
      segment("TQ1", { 1: "1", 9: o.urgent ? "S" : "R" }),
      segment("OBR", { 1: String(n + 1), 2: placer, 4: t.loinc ? `${t.loinc}^${hl7Escape(t.name)}^LN` : `^${hl7Escape(t.name)}`, 6: hl7Stamp(o.orderedAt), ...(o.reason ? { 31: `^${hl7Escape(o.reason)}` } : {}) }),
    ]),
  ].join("\r") + "\r";
}

/** The reply to a message we received: AA accepted, AE could not be processed, AR rejected. */
export function buildAck(i: { sender: Hl7Sender; controlId: string; at: Date; inResponseTo: string; code: "AA" | "AE" | "AR"; text?: string }): string {
  return [msh(i.sender, "ACK", i.controlId, i.at), segment("MSA", { 1: i.code, 2: hl7Escape(i.inResponseTo), ...(i.text ? { 3: hl7Escape(i.text).slice(0, 200) } : {}) })].join("\r") + "\r";
}

/** Splits any v2 message into segments and fields, with field 0 the segment name. For reading a control number or checking what we built. */
export function hl7Segments(text: string): string[][] {
  const lines = text.replace(/[\u000b\u001c]/g, "").trim().split(/\r\n|\r|\n/).map((l) => l.trim()).filter(Boolean);
  const fs = lines[0]?.startsWith("MSH") ? lines[0][3] : "|";
  return lines.map((l) => l.split(fs));
}
