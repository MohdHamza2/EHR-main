// Writes a small synthetic CT-like DICOM study (geometric shapes, not a patient) for trying the DICOM upload and viewer.
//   npx tsx scripts/make-sample-dicom.ts SH0000000001 [slices] [folder]
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { phantomStudy } from "../src/lib/dicom-fixture";

const [mrn, slices = "9", folder = "sample-dicom"] = process.argv.slice(2);
if (!mrn) throw new Error("Give the patient's record number, for example: npx tsx scripts/make-sample-dicom.ts SH0000000001");
mkdirSync(folder, { recursive: true });
phantomStudy(mrn, Number(slices), 256, Date.now() % 1_000_000).forEach((bytes, n) => writeFileSync(path.join(folder, `slice-${String(n + 1).padStart(3, "0")}.dcm`), bytes));
console.log(`Wrote ${slices} synthetic DICOM files for ${mrn} to ${path.resolve(folder)}`);
