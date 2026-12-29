// Reading the barcode on an implant's pack (its unique device identifier, UDI) in the GS1 format, the one most packs carry.
// Source: GS1 General Specifications. The application identifiers (01) GTIN, (10) batch or lot, (11) production date,
// (17) expiration date and (21) serial number; the FNC1 separator, which a scanner sends as the GS character (ASCII 29);
// the GTIN check digit; and the rule for the century of a two-digit year.
// Pure: it runs in the browser as the scanner types, and again on the server for the device identifier.

export type Udi =
  | { ok: true; deviceId: string | null; lot: string | null; serial: string | null; expiresOn: string | null; note: string | null }
  | { ok: false; error: string };

const GS = "\u001d";
/** How a separator is shown in the box, since the character itself cannot be seen. */
export const GS_SHOWN = "\u241d";
// the length of the data after each fixed-length identifier a pack label may carry
const FIXED: Record<string, number> = { "00": 18, "01": 14, "02": 14, "11": 6, "12": 6, "13": 6, "15": 6, "16": 6, "17": 6, "20": 2 };
// variable-length ones end at a separator or at the end of the barcode: the longest each may be
const VARIABLE: Record<string, number> = { "10": 20, "21": 20, "22": 20, "240": 30, "241": 30, "30": 8, "37": 8, ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [String(90 + i), 90])) };
const OTHER_KINDS: Record<string, string> = { "+": "HIBC", "=": "ICCBBA", "&": "ICCBBA" };

/** A GTIN of 14 digits whose last digit is the check digit of the first 13 (weights 3 and 1 from the left). */
export function gtinValid(v: string) {
  if (!/^\d{14}$/.test(v)) return false;
  const sum = [...v.slice(0, 13)].reduce((s, d, i) => s + Number(d) * (i % 2 ? 1 : 3), 0);
  return (10 - (sum % 10)) % 10 === Number(v[13]);
}

/** YYMMDD as a day. The century is the one that puts the year within 50 years of today; a day of 00 means the last day of the month. */
function day(v: string, today: Date) {
  if (!/^\d{6}$/.test(v)) return null;
  const [yy, mm, dd] = [0, 2, 4].map((i) => Number(v.slice(i, i + 2)));
  const now = today.getFullYear(), gap = yy - (now % 100);
  const year = Math.floor(now / 100) * 100 + yy + (gap >= 51 ? -100 : gap <= -50 ? 100 : 0);
  const last = new Date(Date.UTC(year, mm, 0)).getUTCDate(); // day 0 of the next month
  if (mm < 1 || mm > 12 || dd > last) return null;
  return `${year}-${String(mm).padStart(2, "0")}-${String(dd || last).padStart(2, "0")}`;
}

/** With no separator received, could another part of the barcode be hiding at the end of this lot or serial number? */
const hides = (value: string, seen: Set<string>) =>
  (["10", "21"].some((ai) => !seen.has(ai) && value.indexOf(ai, 1) > 0 && value.indexOf(ai, 1) < value.length - 2)) ||
  (["11", "17"].some((ai) => !seen.has(ai) && new RegExp(`.${ai}\\d{6}$`).test(value)));

/** The parts of a GS1 barcode as [identifier, data] pairs, or why it cannot be read. */
function parts(s: string): { pairs: [string, string][]; unsure: boolean; cut: boolean } | string {
  const pairs: [string, string][] = [];
  if (s.startsWith("(")) { // as printed beside the barcode: (01)0950…(17)271231(10)LOT
    const re = /\((\d{2,4})\)\s*([^(]*)/g;
    let m: RegExpExecArray | null, end = 0;
    while ((m = re.exec(s)) && m.index === end) { pairs.push([m[1], m[2].trim()]); end = re.lastIndex; }
    return end === s.length && pairs.length ? { pairs, unsure: false, cut: false } : "This does not read as a barcode. Copy the details from the sticker.";
  }
  const separated = s.includes(GS), seen = new Set<string>();
  let at = 0, unsure = false;
  while (at < s.length) {
    if (s[at] === GS) { at++; continue; }
    const ai = [2, 3].map((n) => s.slice(at, at + n)).find((a) => a in FIXED || a in VARIABLE);
    if (!ai) return pairs.length ? { pairs, unsure, cut: true } : "This does not read as a GS1 barcode. Copy the details from the sticker.";
    at += ai.length;
    if (ai in FIXED) {
      const data = s.slice(at, at + FIXED[ai]);
      if (data.length < FIXED[ai] || !/^\d+$/.test(data)) return "The barcode was cut short. Scan it again.";
      pairs.push([ai, data]);
      at += FIXED[ai];
    } else {
      const stop = s.indexOf(GS, at), data = s.slice(at, stop < 0 ? s.length : stop);
      if (!data || data.length > VARIABLE[ai]) return "The scanner did not send the separators inside this barcode, so its parts cannot be told apart. Copy the details from the sticker.";
      // read to the very end with no separator anywhere: the lot and the serial number may be run together
      if (stop < 0 && !separated && hides(data, seen)) unsure = true;
      pairs.push([ai, data]);
      at += data.length;
    }
    seen.add(ai);
  }
  return { pairs, unsure, cut: false };
}

/** What the barcode on a pack says: the device identifier, the lot, the serial number and the expiry date. Anything it does not carry is null. */
export function parseUdi(text: string, today = new Date()): Udi {
  const s = text.trim().replaceAll(GS_SHOWN, GS).replace(/<GS>/gi, GS).replace(/^\](C1|d2|Q3|e0)/, "").trim();
  if (!s) return { ok: false, error: "Scan or paste the barcode first." };
  if (s[0] in OTHER_KINDS) return { ok: false, error: `This is a ${OTHER_KINDS[s[0]]} barcode. This reader knows only the GS1 kind: copy the details from the sticker.` };
  const read = parts(s);
  if (typeof read === "string") return { ok: false, error: read };
  const of = (ai: "01" | "10" | "17" | "21") => read.pairs.find(([a]) => a === ai)?.[1] ?? null;
  const deviceId = of("01"), date = of("17");
  if (deviceId && !gtinValid(deviceId)) return { ok: false, error: "The device identifier in this barcode does not check. Scan it again." };
  const expiresOn = date ? day(date, today) : null;
  if (date && !expiresOn) return { ok: false, error: "The expiry date in this barcode is not a day in the calendar. Scan it again." };
  const lot = read.unsure ? null : of("10"), serial = read.unsure ? null : of("21");
  if (!deviceId && !lot && !serial && !expiresOn && !read.unsure) return { ok: false, error: "This barcode carries no device identifier, lot, serial number or expiry date. Copy the details from the sticker." };
  const note = read.unsure ? "The scanner sent no separator, so the lot and the serial number may be run together: type those two from the sticker."
    : read.cut ? "Part of the barcode was not understood and was left out." : null;
  return { ok: true, deviceId, lot, serial, expiresOn, note };
}

/** In words, what was read and what the barcode did not carry. */
export function udiWords(u: Extract<Udi, { ok: true }>) {
  const got = [u.deviceId && `device identifier ${u.deviceId}`, u.lot && `lot ${u.lot}`, u.serial && `serial number ${u.serial}`, u.expiresOn && `expiry ${u.expiresOn}`].filter(Boolean);
  const missing = [!u.deviceId && "device identifier", !u.lot && "lot", !u.serial && "serial number", !u.expiresOn && "expiry date"].filter(Boolean);
  return `Read from the barcode: ${got.join(", ") || "nothing"}.${missing.length ? ` Not in it: ${missing.join(", ")}.` : ""}${u.note ? ` ${u.note}` : ""}`;
}
