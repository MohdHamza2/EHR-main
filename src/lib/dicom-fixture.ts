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
  /** One value for each pixel (8 or 16 bits by the array's type); for a colour image, three bytes for each pixel. */
  rows: number; columns: number; pixels: Uint8Array | Uint16Array | Int16Array; signed?: boolean; inverted?: boolean;
  slope?: number; intercept?: number; windowCenter?: number; windowWidth?: number; transferSyntax?: string; samplesPerPixel?: number;
  /** With samplesPerPixel 3: "RGB" or "YBR_FULL". Left out: MONOCHROME2, or MONOCHROME1 when `inverted`. */
  photometric?: string; planar?: 0 | 1; bitsStored?: number; lossy?: boolean;
  /** A packed frame made elsewhere (see `flatJpeg`), stored as it is. `pixels` then only tells the bit depth. */
  frame?: Uint8Array;
  /** A clip: `pixels` holds this many frames one after another, each of `rows` by `columns`. */
  frames?: number;
  /** Several packed frames made elsewhere, in place of `frame`. */
  packedFrames?: Uint8Array[];
  /** Milliseconds between frames; frames a second for display; a time for each frame ("0\\20\\200"); and the tags the file says its frames are ordered by (0x00181063 is the frame time). */
  frameTime?: number; cineRate?: number; frameTimeVector?: string; orderedBy?: number[];
  /** Written as the storage class in place of Secondary Capture. */
  sopClass?: string;
  /** For a packed clip: write the table that says where each frame starts; break each frame into two fragments. */
  offsetTable?: boolean; splitFrames?: boolean;
  /** Mark the file as an enhanced one, whose values are described frame by frame: an empty sequence of the descriptions shared by all frames, or of those given for each. */
  enhanced?: "shared" | "each";
  /** Written as the number of frames, whatever `frames` says: for files that lie. */
  framesText?: string;
}

/** Bits written most significant first, with the zero byte JPEG puts after each 0xFF, and ones to fill the last byte (ITU-T T.81 F.1.2.3). */
function bitWriter(out: number[]) {
  let acc = 0, n = 0;
  const put = (v: number, len: number) => { for (let b = len - 1; b >= 0; b--) { acc = (acc << 1) | ((v >> b) & 1); if (++n === 8) { out.push(acc); if (acc === 0xff) out.push(0); acc = 0; n = 0; } } };
  /** A difference as JPEG codes it: its size category in `bits` bits, then that many bits of the value (one less for a negative one). */
  const diff = (d: number, bits: number) => { const s = d === 0 ? 0 : 32 - Math.clz32(Math.abs(d)); put(s, bits); if (s > 0 && s < 16) put(d < 0 ? d - 1 : d, s); };
  /** Fills the last byte with ones, then writes a marker: the end of the picture, or a restart marker. */
  const mark = (marker = 0xd9) => { if (n) put((1 << (8 - n)) - 1, 8 - n); out.push(0xff, marker); };
  return { put, diff, mark };
}
const be = (v: number) => [v >> 8, v & 255];
const listed = (n: number, each: (c: number) => number[]) => Array.from({ length: n }, (_, c) => each(c)).flat();

/**
 * A baseline JPEG (ITU-T T.81) in which every 8 by 8 block is one flat value, so a test knows exactly what must come back:
 * the quantiser is 8, which makes a block's value 128 plus its DC coefficient. `blocks` holds, for each block in turn, one
 * value for each component. `marker` adds the segment that tells a decoder how colours are stored; `restart` puts a
 * restart marker after every so many blocks.
 */
export function flatJpeg(blocks: number[][], blocksAcross: number, marker?: "JFIF" | "Adobe, as stored" | "Adobe, YCbCr", restart = 0): Uint8Array {
  const n = blocks[0].length, rows = (blocks.length / blocksAcross) * 8, columns = blocksAcross * 8;
  const out = [0xff, 0xd8,
    ...(marker === "JFIF" ? [0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0] : marker ? [0xff, 0xee, 0, 14, 0x41, 0x64, 0x6f, 0x62, 0x65, 0, 100, 0, 0, 0, 0, marker === "Adobe, YCbCr" ? 1 : 0] : []),
    0xff, 0xdb, 0, 67, 0, ...Array(64).fill(8),
    0xff, 0xc0, 0, 8 + 3 * n, 8, ...be(rows), ...be(columns), n, ...listed(n, (c) => [c + 1, 0x11, 0]),
    0xff, 0xc4, 0, 31, 0x00, 0, 0, 0, 12, ...Array(12).fill(0), ...Array.from({ length: 12 }, (_, i) => i), // DC: twelve size categories, four bits each
    0xff, 0xc4, 0, 20, 0x10, 1, ...Array(15).fill(0), 0, // AC: only "end of block", one bit
    ...(restart ? [0xff, 0xdd, 0, 4, ...be(restart)] : []),
    0xff, 0xda, 0, 6 + 2 * n, n, ...listed(n, (c) => [c + 1, 0x00]), 0, 63, 0];
  const w = bitWriter(out), last = Array(n).fill(0);
  blocks.forEach((block, k) => {
    if (restart && k && k % restart === 0) { w.mark(0xd0 + ((k / restart - 1) % 8)); last.fill(0); } // prediction starts afresh after a restart marker
    block.forEach((v, c) => { w.diff(v - 128 - last[c], 4); last[c] = v - 128; w.put(0, 1); });
  });
  w.mark();
  return Uint8Array.from(out);
}

/**
 * JPEG Lossless (ITU-T T.81 Annex H): each value is coded as its difference from a prediction. With predictor 1 that is the
 * value to its left; 2, the one above; 3, the one above and to the left; 4 to 7, a mix of the three (table H.1). The first
 * row predicts from the left and the first value of a row from above, whatever the predictor. With `restartEachRow`, a
 * restart marker stands before every row but the first and prediction starts afresh there.
 */
export function losslessJpeg(values: ArrayLike<number>, rows: number, columns: number, n: number, precision: number, restartEachRow = false, predictor = 1): Uint8Array {
  const out = [0xff, 0xd8,
    0xff, 0xc3, 0, 8 + 3 * n, precision, ...be(rows), ...be(columns), n, ...listed(n, (c) => [c + 1, 0x11, 0]),
    0xff, 0xc4, 0, 36, 0x00, 0, 0, 0, 0, 17, ...Array(11).fill(0), ...Array.from({ length: 17 }, (_, i) => i), // seventeen size categories, five bits each
    ...(restartEachRow ? [0xff, 0xdd, 0, 4, ...be(columns)] : []),
    0xff, 0xda, 0, 6 + 2 * n, n, ...listed(n, (c) => [c + 1, 0x00]), predictor, 0, 0];
  const w = bitWriter(out), mask = (1 << precision) - 1, at = (i: number) => values[i] & mask;
  for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) for (let c = 0; c < n; c++) {
    if (restartEachRow && y && !x && !c) w.mark(0xd0 + ((y - 1) % 8));
    const i = (y * columns + x) * n + c, top = y === 0 || restartEachRow;
    const a = x ? at(i - n) : 0, b = top ? 0 : at(i - columns * n), corner = x && !top ? at(i - columns * n - n) : 0;
    const predicted = top ? (x ? a : 1 << (precision - 1)) : !x ? b : [a, b, corner, a + b - corner, a + ((b - corner) >> 1), b + ((a - corner) >> 1), (a + b) >> 1][predictor - 1];
    const d = (at(i) - predicted) & 0xffff; // differences are taken modulo 65536
    w.diff(d > 32768 ? d - 65536 : d, 5);
  }
  w.mark();
  return Uint8Array.from(out);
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
/** One RLE Lossless frame: a segment for each byte of a value, in the order given (16 bits: high bytes, low bytes; colour: reds, greens, blues). */
function rleFrame(bytes: Uint8Array, order: number[]): Uint8Array {
  const planes = order.map((k) => packBits(bytes.filter((_, i) => i % order.length === k))), head = new DataView(new ArrayBuffer(64));
  head.setUint32(0, order.length, true);
  let at = 64;
  for (const [s, p] of planes.entries()) { head.setUint32(4 + 4 * s, at, true); at += p.length; }
  return Uint8Array.from([...new Uint8Array(head.buffer), ...planes.flat()]);
}
/**
 * The pixel data element of a packed file (PS3.5 A.4): the offset table (empty unless `table`), then each frame as one
 * fragment of even length, or as two when `split`.
 */
function encapsulated(frames: Uint8Array[], table = false, split = false): Uint8Array {
  const item = (body: Uint8Array) => { const h = new DataView(new ArrayBuffer(8)); h.setUint16(0, 0xfffe, true); h.setUint16(2, 0xe000, true); h.setUint32(4, body.length, true); return join([new Uint8Array(h.buffer), body]); };
  const even = (b: Uint8Array) => (b.length % 2 ? Uint8Array.from([...b, 0]) : b);
  const offsets: number[] = [], items: Uint8Array[] = [];
  let at = 0;
  for (const f of frames) {
    offsets.push(at);
    const cut = split ? (f.length >> 2) * 2 : 0; // an even place to break the frame
    for (const piece of cut ? [f.subarray(0, cut), even(f.subarray(cut))] : [even(f)]) { const written = item(piece); items.push(written); at += written.length; }
  }
  return join([Uint8Array.from([0xe0, 0x7f, 0x10, 0x00, 0x4f, 0x42, 0, 0, 0xff, 0xff, 0xff, 0xff]), item(table ? new Uint8Array(new Uint32Array(offsets).buffer) : new Uint8Array(0)), ...items, Uint8Array.from([0xfe, 0xff, 0xdd, 0xe0, 0, 0, 0, 0])]);
}

export function writeDicom(s: SyntheticDicom): Uint8Array {
  const sopClass = s.sopClass ?? "1.2.840.10008.5.1.4.1.1.7"; // Secondary Capture: the honest class for an image no scanner made
  const meta = join(([
    [0x00020001, "OB", Uint8Array.from([0, 1])], [0x00020002, "UI", sopClass], [0x00020003, "UI", s.sopUid],
    [0x00020010, "UI", s.transferSyntax ?? "1.2.840.10008.1.2.1"], [0x00020012, "UI", "2.25.329800735698586629295641978511506172918"],
  ] as Element[]).map(element));
  const optional = (tag: number, vr: string, v: string | number | undefined): Element[] => (v === undefined ? [] : [[tag, vr, String(v)]]);
  const pixelBytes = new Uint8Array(s.pixels.buffer, s.pixels.byteOffset, s.pixels.byteLength);
  const syntax = s.transferSyntax ?? "", samples = s.samplesPerPixel ?? 1, bits = s.pixels.BYTES_PER_ELEMENT * 8, stored = s.bitsStored ?? bits;
  const count = s.frames ?? 1, each = s.pixels.length / count, width = s.pixels.BYTES_PER_ELEMENT;
  const pack = (px: SyntheticDicom["pixels"]) => (syntax === "1.2.840.10008.1.2.5" ? rleFrame(new Uint8Array(px.buffer, px.byteOffset, px.byteLength), samples === 3 ? [0, 1, 2] : width === 2 ? [1, 0] : [0]) : losslessJpeg(px, s.rows, s.columns, samples, stored));
  const packed = s.packedFrames ?? (s.frame ? [s.frame] : /^1\.2\.840\.10008\.1\.2\.(5|4\.57|4\.70)$/.test(syntax) ? Array.from({ length: count }, (_, k) => pack(s.pixels.subarray(k * each, (k + 1) * each))) : undefined);
  const data = join([...([
    [0x00080016, "UI", sopClass], [0x00080018, "UI", s.sopUid], [0x00080020, "DA", s.studyDate ?? "20260115"], ...optional(0x00080050, "SH", s.accession),
    [0x00080060, "CS", s.modality ?? "CT"], ...optional(0x00081030, "LO", s.description), ...optional(0x00180040, "IS", s.cineRate), ...optional(0x00181063, "DS", s.frameTime), ...optional(0x00181065, "DS", s.frameTimeVector),
    [0x00100010, "PN", s.patientName ?? "SYNTHETIC^PHANTOM"], [0x00100020, "LO", s.patientId], ...optional(0x00100030, "DA", s.birthDate), ...optional(0x00180015, "CS", s.bodyPart),
    [0x0020000d, "UI", s.studyUid], [0x0020000e, "UI", s.seriesUid ?? `${s.studyUid}.1`], ...optional(0x00200013, "IS", s.instanceNumber),
    [0x00280002, "US", samples], [0x00280004, "CS", s.photometric ?? (s.inverted ? "MONOCHROME1" : "MONOCHROME2")], ...(s.planar === undefined ? [] : [[0x00280006, "US", s.planar] as Element]), ...optional(0x00280008, "IS", s.framesText ?? s.frames), ...(s.orderedBy ? [[0x00280009, "AT", new Uint8Array(new Uint16Array(s.orderedBy.flatMap((t) => [t >>> 16, t & 0xffff])).buffer)] as Element] : []), [0x00280010, "US", s.rows], [0x00280011, "US", s.columns],
    [0x00280030, "DS", "0.7\\0.7"], [0x00280100, "US", bits], [0x00280101, "US", stored], [0x00280102, "US", stored - 1], [0x00280103, "US", s.signed ? 1 : 0],
    ...optional(0x00281050, "DS", s.windowCenter), ...optional(0x00281051, "DS", s.windowWidth), [0x00281052, "DS", String(s.intercept ?? 0)], [0x00281053, "DS", String(s.slope ?? 1)],
    ...optional(0x00282110, "CS", s.lossy ? "01" : undefined), ...(s.enhanced ? [[s.enhanced === "shared" ? 0x52009229 : 0x52009230, "SQ", new Uint8Array(0)] as Element] : []),
  ] as Element[]).map(element), packed ? encapsulated(packed, s.offsetTable, s.splitFrames) : element([0x7fe00010, "OW", pixelBytes])]);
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
