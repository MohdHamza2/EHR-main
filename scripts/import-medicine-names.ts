// Load medicine names into the clinic's list from a file the clinic is licensed to use.
//   npx tsx --env-file=.env scripts/import-medicine-names.ts names.csv "NRCeS Common Drug Codes, March 2026"
// The file is comma-separated with a header line: name,generic,high_alert
//   name        the brand or local name as written on prescriptions, without strength or form
//   generic     its active ingredient(s), joined with " + "
//   high_alert  yes or no (empty means no)
// Existing names are updated. Nothing is downloaded: you supply the file, and you are responsible for its licence.
import { readFileSync } from "node:fs";
import { db } from "@/lib/db";
import { appendAudit } from "@/lib/audit";
import { ingredients } from "@/lib/clinical/medSafety";

/** One CSV line into cells; double quotes may wrap a cell that holds a comma. */
export const cells = (line: string) => (line.match(/("([^"]|"")*"|[^,]*)(,|$)/g) ?? []).slice(0, -1).map((c) => c.replace(/,$/, "").trim().replace(/^"(.*)"$/, "$1").replace(/""/g, '"'));

async function main() {
  const [file, source = "imported file"] = process.argv.slice(2);
  if (!file) throw new Error("Give the path of the CSV file, then a short name for where it came from.");
  const lines = readFileSync(file, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
  const head = cells(lines[0]).map((h) => h.toLowerCase());
  const at = { name: head.indexOf("name"), generic: head.indexOf("generic"), ha: head.indexOf("high_alert") };
  if (at.name < 0 || at.generic < 0) throw new Error('The first line must name the columns: name,generic,high_alert');
  let saved = 0, skipped = 0;
  for (const line of lines.slice(1)) {
    const c = cells(line), keys = ingredients(c[at.name] ?? ""), generic = (c[at.generic] ?? "").toLowerCase().slice(0, 120);
    if (keys.length !== 1 || generic.length < 2 || keys[0].length > 80) { skipped++; continue; }
    const highAlert = /^(y|yes|true|1)$/i.test(c[at.ha] ?? "");
    await db.medicineName.upsert({ where: { name: keys[0] }, create: { name: keys[0], generic, highAlert, source: source.slice(0, 80), addedByName: "server operator (script)" }, update: { generic, highAlert, source: source.slice(0, 80), addedByName: "server operator (script)", addedAt: new Date() } });
    saved++;
  }
  await appendAudit({ type: "update", action: "formulary.import", userName: "server operator (script)", resourceType: "MedicineName", outcome: "success", outcomeDescription: `${saved} names from ${source.slice(0, 80)}; ${skipped} lines skipped` });
  console.log(`${saved} names saved, ${skipped} lines skipped (no single name, or no ingredient).`);
}
if (process.argv[1]?.endsWith("import-medicine-names.ts")) main().catch((e) => { console.error((e as Error).message); process.exitCode = 1; }).finally(() => db.$disconnect());
