// Reading the barcode on an implant's pack (its unique device identifier, UDI) in the GS1 format, the one most packs carry.
// Source: GS1 General Specifications. The application identifiers (01) GTIN, (10) batch or lot, (11) production date,
// (17) expiration date, (7003) expiration date and time and (21) serial number; the FNC1 separator, which a scanner sends
// as the GS character (ASCII 29); the GTIN check digit; the characters a lot or serial number may hold; and the rule for
// the century of a two-digit year.
// Pure: it runs in the browser as the scanner types, and again on the server for the device identifier.

export type Udi =
  // partial: some of the barcode could not be read, so "not read" is not "not in it"
  | { ok: true; deviceId: string | null; lot: string | null; serial: string | null; expiresOn: string | null; note: string | null; partial: boolean }
  | { ok: false; error: string };

const GS = "\u001d";
/** How a separator is shown in the box, since the character itself cannot be seen. */
export const GS_SHOWN = "\u241d";
// the length of the data after each fixed-length identifier a pack label may carry
const FIXED: Record<string, number> = { "00": 18, "01": 14, "02": 14, "11": 6, "12": 6, "13": 6, "15": 6, "16": 6, "17": 6, "20": 2, "7003": 10 };
const fixed = (ai: string) => FIXED[ai] ?? (/^3[1-6]\d\d$/.test(ai) ? 6 : /^41[0-7]$/.test(ai) ? 13 : undefined); // measures, and locations
// variable-length ones end at a separator or at the end of the barcode. Only the lot and serial numbers are kept, of 20 characters at most.
const VARIABLE = new Set(["10", "21", "22", "235", "240", "241", "242", "243", "250", "251", "30", "37", "400", "8003", "8004", "8010", "8011", "8012", "8200", ...Array.from({ length: 10 }, (_, i) => String(90 + i))]);
const longest = (ai: string) => (ai === "10" || ai === "21" || ai === "22" ? 20 : 90);
const DATES = ["11", "12", "13", "15", "16", "17"];
const OTHER_KINDS: Record<string, string> = { "+": "an HIBC", "=": "an ICCBBA", "&": "an ICCBBA" };
const COPY = "Copy the details from the sticker.";
/** What a lot or serial number may hold in a GS1 barcode. A scanner on the wrong settings types other characters. */
const CHARACTERS = /^[!"%-?A-Z_a-z]+$/;

/** A GTIN of 14 digits whose last digit is the check digit of the first 13 (weights 3 and 1 from the left). */
export function gtinValid(v: string) {
  if (!/^\d{14}$/.test(v) || /^0+$/.test(v)) return false;
  const sum = [...v.slice(0, 13)].reduce((s, d, i) => s + Number(d) * (i % 2 ? 1 : 3), 0);
  return (10 - (sum % 10)) % 10 === Number(v[13]);
}

/** Does this text begin as a whole barcode does, with a device identifier that checks? Then it is not a lot or a serial number. */
export const looksLikeBarcode = (v: string) => { const m = /^\s*(?:\][A-Za-z]\d)?(?:\(01\)\s*|01)(\d{14})/.exec(v); return !!m && gtinValid(m[1]); };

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

/** Could another part of the barcode be hiding inside this lot or serial number, the last thing in it? Only what can be recognised: the other of the two, or a date. */
function hides(value: string, seen: Set<string>, today: Date) {
  if (["10", "21"].some((ai) => !seen.has(ai) && value.indexOf(ai, 1) > 0 && value.indexOf(ai, 1) < value.length - 2)) return true;
  for (let i = 1; i + 8 <= value.length; i++) if (DATES.includes(value.slice(i, i + 2)) && !seen.has(value.slice(i, i + 2)) && day(value.slice(i + 2, i + 8), today)) return true;
  return false;
}

// unsure: the lot and serial number cannot be trusted. open and doubt: they are given, with a warning. cut: something was not read.
type Parts = { pairs: [string, string][]; unsure: boolean; cut: boolean; open: boolean; doubt: boolean };

/** The parts of a GS1 barcode as [identifier, data] pairs, or why it cannot be read. */
function parts(s: string, today: Date): Parts | string {
  const pairs: [string, string][] = [];
  if (s.startsWith("(")) { // as printed beside the barcode: (01)0950…(17)271231(10)LOT
    const re = /\((\d{2,4})\)\s*([^(]*)/g;
    let m: RegExpExecArray | null, end = 0;
    while ((m = re.exec(s)) && m.index === end) { pairs.push([m[1], m[2].trim()]); end = re.lastIndex; }
    return end === s.length && pairs.length && pairs.every(([, data]) => data) ? { pairs, unsure: false, cut: false, open: false, doubt: false } : `This does not read as a barcode. ${COPY}`;
  }
  // a scanner either passes the separators on or drops them all: one between two parts shows that it passes them
  const separated = s.includes(GS), seen = new Set<string>();
  let at = 0, cut = false, last: string | null = null; // last: a lot or serial number that ran to the very end of the barcode
  while (at < s.length) {
    if (s[at] === GS) { at++; continue; }
    const ai = [2, 3, 4].map((n) => s.slice(at, at + n)).find((a) => fixed(a) !== undefined || VARIABLE.has(a));
    if (!ai) { // a part this reader does not know: with separators it is passed over, without them nothing after it can be told apart
      const next = s.indexOf(GS, at);
      cut = true;
      if (next < 0) break;
      at = next + 1;
      continue;
    }
    at += ai.length;
    seen.add(ai);
    const length = fixed(ai);
    if (length !== undefined) {
      const data = s.slice(at, at + length);
      if (data.length < length || !/^\d+$/.test(data)) return "The barcode is cut short, or has a letter where a digit belongs. Scan it again.";
      pairs.push([ai, data]);
      at += length;
    } else {
      const stop = s.indexOf(GS, at), data = s.slice(at, stop < 0 ? s.length : stop);
      if (!data || data.length > longest(ai)) return `The scanner did not send the separators inside this barcode, so its parts cannot be told apart. ${COPY}`;
      if (stop < 0) {
        if (ai === "10" || ai === "21") last = data;
        else if (!separated) cut = true; // another part read to the end with no separator: a lot or serial number may be lost inside it
      }
      pairs.push([ai, data]);
      at += data.length;
    }
  }
  if (!pairs.length) return `This does not read as a GS1 barcode, the kind whose numbers start (01). ${COPY}`;
  // nothing marks where the last part ends. With no separator at all, what may hide inside it is not guessed at; with separators, it is only pointed out.
  const hidden = last !== null && hides(last, seen, today);
  return { pairs, cut, unsure: hidden && !separated, open: last !== null && !separated, doubt: hidden && separated };
}

/** What the barcode on a pack says: the device identifier, the lot, the serial number and the expiry date. Anything it does not carry is null. */
export function parseUdi(text: string, today = new Date()): Udi {
  // a separator arrives as the character itself, as the sign the box shows for it, or as the ↔ some scanners type for it
  // one at the very start or end says nothing about those between the parts
  const s = text.trim().replace(/[\u241d\u2194]|<GS>/gi, GS).replace(/^\][A-Za-z]\d/, "").replace(/^[\u001d\s]+|[\u001d\s]+$/g, "");
  if (!s) return { ok: false, error: "Scan or paste the barcode first." };
  if (s[0] in OTHER_KINDS) return { ok: false, error: `This is ${OTHER_KINDS[s[0]]} barcode. This reader knows only the GS1 kind, whose numbers start (01). ${COPY}` };
  const read = parts(s, today);
  if (typeof read === "string") return { ok: false, error: read };
  const all = (ai: string) => [...new Set(read.pairs.filter(([a]) => a === ai).map(([, d]) => d))];
  const dates = [...new Set([...all("17"), ...all("7003").map((d) => d.slice(0, 6))])]; // an expiry may be given with its time
  for (const [n, what] of [[all("01").length, "device identifiers"], [all("10").length, "lots"], [all("21").length, "serial numbers"], [dates.length, "expiry dates"]] as const) if (n > 1) return { ok: false, error: `This holds two different ${what}. Scan one barcode at a time.` };
  const [deviceId = null] = all("01"), [date] = dates;
  if (deviceId && !gtinValid(deviceId)) return { ok: false, error: "The device identifier in this barcode has a wrong digit. Scan it again." };
  const expiresOn = date ? day(date, today) : null;
  if (date && !expiresOn) return { ok: false, error: "The expiry date in this barcode is not a day in the calendar. Scan it again." };
  const [lot = null] = read.unsure ? [] : all("10"), [serial = null] = read.unsure ? [] : all("21");
  if ([lot, serial].some((v) => v && !CHARACTERS.test(v))) return { ok: false, error: `The lot or serial number has a character a barcode cannot hold, such as a space. If it was scanned, the scanner's settings do not suit this computer. ${COPY}` };
  if (!deviceId && !lot && !serial && !expiresOn && !read.unsure) return { ok: false, error: `This barcode carries no device identifier, lot, serial number or expiry date. ${COPY}` };
  const note = [
    read.unsure ? "No separator came with this barcode, and the lot or serial number may have another part run together with it: type those two from the sticker."
      : read.open ? "No separator came with this barcode, as when the lot is its last part: check that it ends where the sticker's does."
      : read.doubt ? "Check that the lot and serial number end where the sticker's do: another part may be joined to the last one." : null,
    read.cut ? "Part of the barcode was not understood and was left out." : null,
    !date && all("15").length ? "It gives a best-before date, not an expiry date: copy the expiry from the sticker if it has one." : null,
  ].filter(Boolean).join(" ") || null;
  return { ok: true, deviceId, lot, serial, expiresOn, note, partial: read.unsure || read.cut };
}

/** In words, what was read and what was not. */
export function udiWords(u: Extract<Udi, { ok: true }>) {
  const got = [u.deviceId && `device identifier ${u.deviceId}`, u.lot && `lot ${u.lot}`, u.serial && `serial number ${u.serial}`, u.expiresOn && `expiry ${u.expiresOn}`].filter(Boolean);
  const missing = [!u.deviceId && "device identifier", !u.lot && "lot", !u.serial && "serial number", !u.expiresOn && "expiry date"].filter(Boolean);
  return `Read from the barcode: ${got.join(", ") || "nothing"}.${missing.length ? ` ${u.partial ? "Not read" : "Not in it"}: ${missing.join(", ")}.` : ""}${u.note ? ` ${u.note}` : ""}`;
}
