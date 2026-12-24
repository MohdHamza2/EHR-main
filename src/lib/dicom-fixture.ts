// Writes small, synthetic DICOM files for tests and demonstrations. Nothing here comes from a patient:
// the pictures are geometric shapes, and the identifiers are made up under the "2.25" (UUID-derived) root.
// Encoding: PS3.10 file meta + PS3.5 Explicit VR Little Endian.

const LONG = new Set(["OB", "OW", "SQ", "UN", "UT"]);
type Element = [tag: number, vr: string, value: string | number | Uint8Array];

function element([tag, vr, value]: Element): Uint8Array {
  let body: Uint8Array;
  if (value instanceof Uint8Array) body = value;
  else if (vr === "US") body = new Uint8Array(new Uint16Array([Number(value)]).buffer);
  else if (vr === "UL") body = new Uint8Array(new Uint32Array([Number(value)]).buffer);
  else body = new TextEncoder().encode(String(value));
  if (body.length % 2) body = Uint8Array.from([...body, vr === "UI" ? 0 : 0x20]); // values have even length; UIDs pad with a null
  const head = new DataView(new ArrayBuffer(LONG.has(vr) ? 12 : 8));
  head.setUint16(0, tag >>> 16, true);
  head.setUint16(2, tag & 0xffff, true);
  head.setUint8(4, vr.charCodeAt(0));
  head.setUint8(5, vr.charCodeAt(1));
  if (LONG.has(vr)) head.setUint32(8, body.length, true);
  else head.setUint16(6, body.length, true);
  return Uint8Array.from([...new Uint8Array(head.buffer), ...body]);
}
const join = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

export interface SyntheticDicom {
  patientId: string; patientName?: string; birthDate?: string; studyUid: string; seriesUid?: string; sopUid: string;
  modality?: string; bodyPart?: string; description?: string; studyDate?: string; accession?: string; instanceNumber?: number;
  rows: number; columns: number; pixels: Uint16Array | Int16Array; signed?: boolean; inverted?: boolean;
  slope?: number; intercept?: number; windowCenter?: number; windowWidth?: number; transferSyntax?: string; samplesPerPixel?: number;
}

/** PackBits, as DICOM RLE uses it: runs of three or more equal bytes are folded, the rest is copied. */
function packBits(b: Uint8Array): number[] {
  const out: number[] = [];
  for (let i = 0; i < b.length;) {
    let run = 1;
    while (i + run < b.length && run < 128 && b[i + run] === b[i]) run++;
    if (run >= 3) { out.push(257 - run, b[i]); i += run; continue; }
    const from = i;
    while (i < b.length && i - from < 128 && !(i + 2 < b.length && b[i] === b[i + 1] && b[i] === b[i + 2])) i++;
    out.push(i - from - 1, ...b.subarray(from, i));
  }
  if (out.length % 2) out.push(0); // segments have even length
  return out;
}
/** The pixel data element of an RLE Lossless file: an empty offset table, then one frame of two segments (high bytes, low bytes). */
function rleElement(bytes: Uint8Array): Uint8Array {
  const plane = (k: number) => packBits(bytes.filter((_, i) => i % 2 === k));
  const high = plane(1), low = plane(0), head = new DataView(new ArrayBuffer(64));
  head.setUint32(0, 2, true); head.setUint32(4, 64, true); head.setUint32(8, 64 + high.length, true);
  const frame = Uint8Array.from([...new Uint8Array(head.buffer), ...high, ...low]);
  const item = (body: Uint8Array) => { const h = new DataView(new ArrayBuffer(8)); h.setUint16(0, 0xfffe, true); h.setUint16(2, 0xe000, true); h.setUint32(4, body.length, true); return join([new Uint8Array(h.buffer), body]); };
  return join([Uint8Array.from([0xe0, 0x7f, 0x10, 0x00, 0x4f, 0x42, 0, 0, 0xff, 0xff, 0xff, 0xff]), item(new Uint8Array(0)), item(frame), Uint8Array.from([0xfe, 0xff, 0xdd, 0xe0, 0, 0, 0, 0])]);
}

export function writeDicom(s: SyntheticDicom): Uint8Array {
  const sopClass = "1.2.840.10008.5.1.4.1.1.7"; // Secondary Capture: the honest class for an image no scanner made
  const meta = join(([
    [0x00020001, "OB", Uint8Array.from([0, 1])], [0x00020002, "UI", sopClass], [0x00020003, "UI", s.sopUid],
    [0x00020010, "UI", s.transferSyntax ?? "1.2.840.10008.1.2.1"], [0x00020012, "UI", "2.25.329800735698586629295641978511506172918"],
  ] as Element[]).map(element));
  const optional = (tag: number, vr: string, v: string | number | undefined): Element[] => (v === undefined ? [] : [[tag, vr, String(v)]]);
  const pixelBytes = new Uint8Array(s.pixels.buffer, s.pixels.byteOffset, s.pixels.byteLength);
  const data = join([...([
    [0x00080016, "UI", sopClass], [0x00080018, "UI", s.sopUid], [0x00080020, "DA", s.studyDate ?? "20260115"], ...optional(0x00080050, "SH", s.accession),
    [0x00080060, "CS", s.modality ?? "CT"], ...optional(0x00081030, "LO", s.description),
    [0x00100010, "PN", s.patientName ?? "SYNTHETIC^PHANTOM"], [0x00100020, "LO", s.patientId], ...optional(0x00100030, "DA", s.birthDate), ...optional(0x00180015, "CS", s.bodyPart),
    [0x0020000d, "UI", s.studyUid], [0x0020000e, "UI", s.seriesUid ?? `${s.studyUid}.1`], ...optional(0x00200013, "IS", s.instanceNumber),
    [0x00280002, "US", s.samplesPerPixel ?? 1], [0x00280004, "CS", s.inverted ? "MONOCHROME1" : "MONOCHROME2"], [0x00280010, "US", s.rows], [0x00280011, "US", s.columns],
    [0x00280030, "DS", "0.7\\0.7"], [0x00280100, "US", 16], [0x00280101, "US", 16], [0x00280102, "US", 15], [0x00280103, "US", s.signed ? 1 : 0],
    ...optional(0x00281050, "DS", s.windowCenter), ...optional(0x00281051, "DS", s.windowWidth), [0x00281052, "DS", String(s.intercept ?? 0)], [0x00281053, "DS", String(s.slope ?? 1)],
  ] as Element[]).map(element), s.transferSyntax === "1.2.840.10008.1.2.5" ? rleElement(pixelBytes) : element([0x7fe00010, "OW", pixelBytes])]);
  const preamble = new Uint8Array(132);
  preamble.set([0x44, 0x49, 0x43, 0x4d], 128);
  return join([preamble, element([0x00020000, "UL", meta.length]), meta, data]);
}

/** A CT-like phantom in Hounsfield units: air outside, a soft-tissue body, two dark "lungs" and a bright "spine". The lungs shrink with the slice number so scrolling shows change. */
export function phantomSlice(size: number, slice: number, slices: number): Int16Array {
  const px = new Int16Array(size * size), mid = (size - 1) / 2, lung = 0.2 * (1 - Math.abs(slice / Math.max(1, slices - 1) - 0.5));
  const inside = (x: number, y: number, cx: number, cy: number, rx: number, ry: number) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = (x - mid) / size, v = (y - mid) / size;
    px[y * size + x] = !inside(u, v, 0, 0, 0.42, 0.33) ? -1000 : inside(u, v, 0, 0.2, 0.05, 0.05) ? 700 : inside(u, v, -0.18, -0.02, lung, lung * 1.2) || inside(u, v, 0.18, -0.02, lung, lung * 1.2) ? -850 : 40;
  }
  return px;
}

/** A whole synthetic study, ready to upload: `slices` CT-like images for one made-up examination of the given record number. */
export function phantomStudy(patientId: string, slices = 5, size = 128, seed = 1, birthDate?: string): Uint8Array[] {
  const studyUid = `2.25.${9000000000 + seed}`;
  return Array.from({ length: slices }, (_, n) => writeDicom({
    patientId, birthDate, studyUid, sopUid: `${studyUid}.1.${n + 1}`, instanceNumber: n + 1, modality: "CT", bodyPart: "CHEST", description: "Synthetic phantom, not a patient",
    rows: size, columns: size, pixels: phantomSlice(size, n, slices), signed: true, windowCenter: 40, windowWidth: 400,
  }));
}
