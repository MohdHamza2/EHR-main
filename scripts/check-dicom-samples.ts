// Read every file in a folder with Sanativa's own DICOM reader and say, file by file, what it made of it:
//   npx tsx scripts/check-dicom-samples.ts <folder of .dcm files>
// Nothing is stored and nothing touches the database. Use it on openly licensed samples, or on a scanner's own
// files, to see before importing which ones the viewer can show and why the others are refused.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { defaultWindow, isDicom, openDicom } from "@/lib/dicom";

const folder = process.argv[2];
if (!folder) { console.error("Give the folder that holds the DICOM files."); process.exit(1); }
let shown = 0, refused = 0;
for (const name of readdirSync(folder).sort()) {
  const path = join(folder, name);
  if (!statSync(path).isFile()) continue;
  const bytes = new Uint8Array(readFileSync(path));
  if (!isDicom(bytes)) { if (/\.dcm$/i.test(name)) { refused++; console.log(`${name}: REFUSED: not a DICOM part-10 file`); } continue; }
  try {
    const file = openDicom(bytes), { meta } = file, pixels = file.frame(0);
    const w = defaultWindow(pixels, meta);
    let min = Infinity, max = -Infinity;
    for (const v of pixels) { if (v < min) min = v; if (v > max) max = v; }
    // every later frame of a clip is read too, as the server does before it files one
    const started = performance.now();
    for (let f = 1; f < meta.frames; f++) { try { file.frame(f); } catch (e) { throw new Error(`frame ${f + 1}: ${(e as Error).message}`); } }
    const clip = meta.frames > 1 ? `, ${meta.frames} frames (${meta.frameTime ? `${Math.round(meta.frameTime * 10) / 10} ms apart` : "no one speed stated"}; the later ones read in ${Math.round(performance.now() - started)} ms)` : "";
    shown++;
    console.log(`${name}: ${meta.modality || "?"} ${meta.columns}x${meta.rows}${meta.colour ? " colour" : ""}${meta.lossy ? " LOSSY" : ""}${clip}, stored values ${min} to ${max}, window centre ${Math.round(w.center)} width ${Math.round(w.width)}, values fingerprint ${createHash("sha256").update(new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength)).digest("hex").slice(0, 12)}`);
  } catch (e) {
    refused++;
    console.log(`${name}: REFUSED: ${(e as Error).message}`);
  }
}
console.log(`${shown} readable, ${refused} refused.`);
