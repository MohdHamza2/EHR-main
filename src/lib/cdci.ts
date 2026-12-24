// Reads the "Common Drug Codes for India (Flat Files Package)" published by NRCeS (C-DAC) into the clinic's medicine
// list: each marketed name with the active ingredient(s) it contains.
//
// What is published (release notes, 31 August 2026): seven tab-separated text files, among them "Substance Master",
// "Generic Master" (generic medicines, with a reference to substance and drug form), "Brand Master" (branded
// medicines, with a reference to the generic medicine) and "Product Name Master" (the marketed names).
// What is NOT published is the column headings. So nothing here assumes them: columns are found by the words in the
// heading line, the reading is reported back, and a file whose columns cannot be told apart is refused, not guessed.
// shortcut: checked only against synthetic files written from that description, upgrade when the owner has licensed a real release
import { ingredients } from "@/lib/clinical/medSafety";

export interface CdciReading {
  /** For each file used: which heading was taken for which purpose. Shown to the operator before anything is written. */
  columns: Record<string, Record<string, string>>;
  rows: { name: string; generic: string }[];
  /** Why the package could not be read at all. Empty when it could. */
  problems: string[];
  counts: { brands: number; names: number; noGeneric: number; noName: number; ambiguous: number; tooLong: number };
}

type Table = { head: string[]; rows: string[][] };
const table = (text: string): Table => {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
  return { head: (lines[0] ?? "").split("\t").map((h) => h.trim()), rows: lines.slice(1).map((l) => l.split("\t").map((c) => c.trim())) };
};
const plain = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
/** The first heading that matches one of the patterns, tried in order; never a column already taken. */
const column = (head: string[], taken: number[], ...patterns: RegExp[]) => {
  for (const p of patterns) { const i = head.findIndex((h, k) => !taken.includes(k) && p.test(plain(h))); if (i >= 0) return i; }
  return -1;
};
const CODE = /(code|id|identifier)$/, NAME = /(name|term|description|title)/;

/** Which of the package's files is which, by file name: "Brand Master.txt", "brand_master_20260831.txt" and the like. */
export const cdciFile = (fileName: string) => (["substance", "generic", "brand", "productname"] as const).find((k) => new RegExp(`^${k}master`).test(plain(fileName.replace(/\.[^.]*$/, ""))));

export function readCdci(files: Partial<Record<"substance" | "generic" | "brand" | "productname", string>>): CdciReading {
  const out: CdciReading = { columns: {}, rows: [], problems: [], counts: { brands: 0, names: 0, noGeneric: 0, noName: 0, ambiguous: 0, tooLong: 0 } };
  const need = (k: keyof typeof files, label: string) => { if (!files[k]) out.problems.push(`The package's "${label}" file was not found.`); return files[k] ? table(files[k]!) : undefined; };
  const substance = need("substance", "Substance Master"), generic = need("generic", "Generic Master"), brand = need("brand", "Brand Master");
  const product = files.productname ? table(files.productname) : undefined; // without it the brand's own description is used
  if (!substance || !generic || !brand) return out;

  const pick = (file: string, t: Table, wanted: Record<string, RegExp[]>) => {
    const taken: number[] = [], at: Record<string, number> = {};
    for (const [what, patterns] of Object.entries(wanted)) { at[what] = column(t.head, taken, ...patterns); if (at[what] >= 0) taken.push(at[what]); }
    out.columns[file] = Object.fromEntries(Object.entries(at).map(([what, i]) => [what, i < 0 ? "(not found)" : t.head[i]]));
    return at;
  };
  const s = pick("Substance Master", substance, { code: [/^substance.*(code|id)$/, CODE], name: [/^substance.*name/, NAME, /^substance$/] });
  const g = pick("Generic Master", generic, { code: [/^generic.*(code|id)$/, CODE], substance: [/substance/], name: [/^generic.*(name|term|desc)/, NAME] });
  const b = pick("Brand Master", brand, { code: [/^brand.*(code|id)$/, CODE], generic: [/generic/], product: [/product/], name: [/^brand.*(name|term|desc)/, NAME] });
  const p = product ? pick("Product Name Master", product, { code: [/^product.*(code|id)$/, CODE], name: [/^product.*name/, NAME] }) : undefined;
  for (const [file, at, must] of [["Substance Master", s, ["code", "name"]], ["Generic Master", g, ["code", "substance"]], ["Brand Master", b, ["generic", "name"]]] as const)
    for (const m of must) if ((at as Record<string, number>)[m] < 0) out.problems.push(`${file}: no column could be taken as the ${m}. Its headings are: ${(file === "Substance Master" ? substance : file === "Generic Master" ? generic : brand).head.join(" | ")}`);
  if (out.problems.length) return out;

  const substanceName = new Map(substance.rows.map((r) => [r[s.code], (r[s.name] ?? "").toLowerCase()]));
  // A generic medicine may name its substances on one line or on a line for each
  const refs = (r: string[]) => (r[g.substance] ?? "").split(/[|;,+]/).map((x) => x.trim()).filter(Boolean);
  // When the file refers to substances by their codes, a reference the substance file does not hold is an unknown ingredient, never a name
  const byCode = generic.rows.some((r) => refs(r).some((ref) => substanceName.has(ref)));
  const contains = new Map<string, Set<string>>();
  for (const r of generic.rows) {
    const set = contains.get(r[g.code]) ?? new Set<string>();
    for (const ref of refs(r)) set.add(substanceName.get(ref) ?? (byCode || /^\d+$/.test(ref) ? "" : ref.toLowerCase()));
    contains.set(r[g.code], set);
  }
  const productName = p && p.code >= 0 && p.name >= 0 ? new Map(product!.rows.map((r) => [r[p.code], r[p.name] ?? ""])) : undefined;

  const found = new Map<string, string | null>(); // name -> ingredients, or null once two brands of one name disagree
  const unsafe = new Set<string>(); // names with a brand whose ingredients could not be read
  for (const r of brand.rows) {
    out.counts.brands++;
    const inside = [...(contains.get(r[b.generic]) ?? [])];
    // The marketed name where the package gives one; otherwise the brand's own description. Strength and form are dropped the same way a prescription's are.
    const keys = ingredients((b.product >= 0 && productName?.get(r[b.product])) || r[b.name] || "");
    const named = keys.length === 1 && keys[0].length >= 2 && keys[0].length <= 80;
    const made = inside.sort().join(" + ");
    // A brand whose ingredients are unknown, or too many to hold, also makes its name unsafe to load from any other brand that shares it.
    // A list is never shortened: cut short, it would be checked for allergies and high-alert medicines as if it were whole.
    const unknown = inside.length === 0 || inside.includes(""), long = !unknown && made.length > 120;
    if (unknown || long) { if (unknown) out.counts.noGeneric++; else out.counts.tooLong++; if (named) unsafe.add(keys[0]); continue; }
    if (!named) { out.counts.noName++; continue; }
    const had = found.get(keys[0]);
    if (had === undefined) found.set(keys[0], made);
    else if (had !== null && had !== made) found.set(keys[0], null);
  }
  for (const [name, made] of found) { if (made === null) out.counts.ambiguous++; else if (!unsafe.has(name)) out.rows.push({ name, generic: made }); }
  out.counts.names = out.rows.length;
  return out;
}
