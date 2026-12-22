// Identifier masking for prompts that leave infrastructure we control. Known identifiers of the
// patient are replaced with placeholders before the call and restored in the answer.
// This is defence in depth, not certified de-identification: free text can still contain
// identifying detail (a rare occupation, a relative's name). Local inference remains the default.

export interface Identity {
  names: string[]; // patient's name parts and any other names to hide
  mrn?: string | null;
  dateOfBirth?: Date | null;
  phones?: string[];
  emails?: string[];
  addresses?: string[];
}

type Person = { firstName: string; lastName: string; mrn: string; dateOfBirth: Date; telecoms?: { system: string; value: string }[]; addresses?: { line1: string; line2?: string | null }[] };
/** Everything we know that identifies this patient, for masking before a call to a model that is not ours. */
export const identityOf = (p: Person): Identity => ({
  names: [p.firstName, p.lastName], mrn: p.mrn, dateOfBirth: p.dateOfBirth,
  phones: p.telecoms?.filter((t) => t.system === "PHONE").map((t) => t.value),
  emails: p.telecoms?.filter((t) => t.system === "EMAIL").map((t) => t.value),
  addresses: p.addresses?.flatMap((a) => [a.line1, a.line2 ?? ""]),
});

// \b only understands ASCII letters, so names written in Devanagari, Telugu or Urdu need Unicode-aware edges.
const whole = (s: string) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(s)}(?![\\p{L}\\p{N}])`, "giu");
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function dobForms(d: Date): string[] {
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1, day = d.getUTCDate();
  const p = (n: number) => String(n).padStart(2, "0");
  const month = d.toLocaleString("en-US", { month: "long", timeZone: "UTC" });
  return [`${y}-${p(m)}-${p(day)}`, `${p(day)}/${p(m)}/${y}`, `${p(m)}/${p(day)}/${y}`, `${p(day)}-${p(m)}-${y}`, `${day} ${month} ${y}`, `${month} ${day}, ${y}`, `${day} ${month.slice(0, 3)} ${y}`];
}

export function deidentify(text: string, id: Identity) {
  const restoreMap = new Map<string, string>();
  let out = text;
  let replaced = 0;
  const swap = (pattern: RegExp, token: string, original?: string) => {
    out = out.replace(pattern, (match) => {
      replaced++;
      if (!restoreMap.has(token)) restoreMap.set(token, original ?? match);
      return token;
    });
  };

  const fullName = id.names.filter(Boolean).join(" ");
  for (const a of id.addresses ?? []) if (a.trim().length > 5) swap(new RegExp(esc(a.trim()), "gi"), "[ADDRESS]");
  if (fullName.includes(" ")) swap(whole(fullName), "[PATIENT]", fullName);
  // shortcut: a name part under 3 letters is masked only as part of the full name, or common words ("my", "an") would vanish
  for (const n of id.names) if (n && n.length >= 3) swap(whole(n), "[PATIENT]", fullName || n);
  if (id.mrn) swap(new RegExp(esc(id.mrn), "gi"), "[MRN]", id.mrn);
  if (id.dateOfBirth) for (const f of dobForms(id.dateOfBirth)) swap(new RegExp(esc(f), "gi"), "[DOB]", f);
  for (const e of id.emails ?? []) swap(new RegExp(esc(e), "gi"), "[EMAIL]", e);
  for (const p of id.phones ?? []) swap(new RegExp(esc(p).replace(/\\?[\s-]/g, "[\\s-]?"), "g"), "[PHONE]", p);

  // Pattern-based catch-all for identifiers we were not told about
  swap(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[EMAIL]");
  swap(/\b\d{3}-\d{2}-\d{4}\b/g, "[ID]"); // US SSN
  swap(/\b\d{4}[\s-]\d{4}[\s-]\d{4}\b/g, "[ID]"); // Aadhaar
  swap(/\b\d{2}-\d{4}-\d{4}-\d{4}\b|\b\d{14}\b/g, "[ID]"); // ABHA health account number
  // Phone: groups of 3-5 digits totalling 10-13, so vitals such as "130 80 72" are left alone
  out = out.replace(/(?<![\d.])(?:\+\d{1,3}[\s-]?)?\d{2,5}(?:[\s-]?\d{3,5}){1,3}(?![\d.])/g, (m) => {
    const digits = m.replace(/\D/g, "").length;
    if (digits < 10 || digits > 13) return m;
    replaced++;
    return "[PHONE]";
  });

  const restore = (s: string) => [...restoreMap].reduce((acc, [token, original]) => acc.split(token).join(original), s);
  return { text: out, restore, replaced };
}
