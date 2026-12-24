// Load marketed medicine names from the NRCeS "Common Drug Codes for India (Flat Files Package)" into the clinic's list.
//   npx tsx --env-file=.env scripts/import-cdci.ts <folder holding the package's text files>            shows its reading, writes nothing
//   npx tsx --env-file=.env scripts/import-cdci.ts <folder> --write "CDCI flat files, 31 Aug 2026"      writes, and is audited
// Nothing is downloaded: the organisation obtains the package itself, under its own licence (License.txt in the package),
// and keeps it outside this repository. Run it without --write first and check the columns it reports.
// A name the pharmacist entered by hand is never overwritten. High-alert is not set here: the safety rules decide it
// from the ingredient and the route each time, exactly as for a name typed by hand.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { db } from "@/lib/db";
import { appendAudit } from "@/lib/audit";
import { cdciFile, readCdci } from "@/lib/cdci";
import { loadMedicineNames } from "@/server/formulary";

async function main() {
  const [folder, ...rest] = process.argv.slice(2);
  if (!folder) throw new Error("Give the folder that holds the package's text files.");
  const write = rest.includes("--write"), source = (rest.find((a) => a !== "--write") ?? "Common Drug Codes for India (flat files)").slice(0, 80);
  const files = Object.fromEntries(readdirSync(folder).flatMap((f) => { const k = cdciFile(f); return k ? [[k, readFileSync(join(folder, f), "utf8")]] : []; }));
  const r = readCdci(files);
  for (const [file, cols] of Object.entries(r.columns)) console.log(`${file}: ${Object.entries(cols).map(([what, head]) => `${what} = "${head}"`).join(", ")}`);
  if (r.problems.length) throw new Error(`Not imported.\n${r.problems.join("\n")}`);
  console.log(`${r.counts.brands} branded medicines read: ${r.counts.names} names with their ingredients; left out: ${r.counts.noGeneric} with no ingredient found, ${r.counts.noName} with no usable name, ${r.counts.tooLong} with more ingredients than fit, ${r.counts.ambiguous} names used for different medicines.`);
  console.log(`Examples: ${r.rows.slice(0, 5).map((x) => `${x.name} = ${x.generic}`).join("; ")}`);
  if (!write) { console.log("Nothing was written. If the columns and examples above are right, run it again with --write."); return; }

  const { added, updated, kept, removed } = await loadMedicineNames(db, r.rows, source);
  await appendAudit({ type: "update", action: "formulary.import", userName: "server operator (script)", resourceType: "MedicineName", outcome: "success", outcomeDescription: `${source}: ${added} names added, ${updated} updated, ${kept} entered by the clinic left as they were` });
  console.log(`${added} names added, ${updated} updated, ${removed} no longer in the list taken out, ${kept} entered by the clinic left as they were.`);
}
main().catch((e) => { console.error((e as Error).message); process.exitCode = 1; }).finally(() => db.$disconnect());
