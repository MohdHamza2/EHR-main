// Reading DICOM files and turning their stored values into shades of grey, or into colours. Pure, and shared by the server
// (checking an upload, rendering a picture for the optional image model) and the browser (the viewer).
// Source: DICOM PS3.10 (file format), PS3.5 (encoding; 8.2.1 and A.4 for JPEG), PS3.3 C.7.6.3 (image pixel, colour models),
// C.11.2 (VOI LUT window); ITU-T T.81 (the JPEG stream and its header).
// Lossy JPEG is unpacked by jpeg-js, which is free software (BSD-3-Clause; its decoder file Apache-2.0; notices in
// THIRD-PARTY-NOTICES.md). JPEG Lossless is unpacked here, from T.81 Annex H.
import dicomParser from "dicom-parser";
import { decode as decodeJpeg } from "jpeg-js";

export class DicomError extends Error {}

/** Uncompressed little-endian pixel data. Anything packed that is not named below is refused rather than shown wrongly. */
export const UNCOMPRESSED: Record<string, string> = { "1.2.840.10008.1.2": "Implicit VR Little Endian", "1.2.840.10008.1.2.1": "Explicit VR Little Endian" };
/** RLE Lossless: the one packed form read here. It is exact (nothing is lost), simple, and common from ultrasound and older scanners. */
export const RLE = "1.2.840.10008.1.2.5";
/** JPEG as most ultrasound machines and many scanners store it (PS3.5 A.4.1). Lossy: what is shown is close to what was acquired, not equal to it. Read at 8 bits a value only. */
export const JPEG_LOSSY: Record<string, string> = { "1.2.840.10008.1.2.4.50": "JPEG Baseline", "1.2.840.10008.1.2.4.51": "JPEG Extended" };
/** JPEG Lossless (PS3.5 A.4.2): packed, but every stored value comes back exactly. */
export const JPEG_LOSSLESS: Record<string, string> = { "1.2.840.10008.1.2.4.57": "JPEG Lossless", "1.2.840.10008.1.2.4.70": "JPEG Lossless, first-order prediction" };
/** Packed forms that are named in the refusal, and not read. */
const NOT_READ: Record<string, string> = { "1.2.840.10008.1.2.4.80": "JPEG-LS", "1.2.840.10008.1.2.4.81": "JPEG-LS", "1.2.840.10008.1.2.4.90": "JPEG 2000", "1.2.840.10008.1.2.4.91": "JPEG 2000" };
/** Video forms (PS3.5 A.4.5 to A.4.8), named in the refusal: unpacked, such a clip would rarely fit an upload. */
const VIDEO: Record<string, string> = Object.fromEntries(Object.entries({ "MPEG-2": [100, 101], "H.264": [102, 103, 104, 105, 106], "H.265": [107, 108] }).flatMap(([name, codes]) => codes.map((c) => [`1.2.840.10008.1.2.4.${c}`, name])));
const BIG_ENDIAN = "1.2.840.10008.1.2.2";
/** The most frames read from one file: more than a clip that fits an upload of 8 MB ordinarily holds. A file that claims more is refused before any is unpacked. */
export const MAX_FRAMES = 2000;
/**
 * Storage classes whose files give their rescale, window and position frame by frame: the enhanced and the "legacy
 * converted enhanced" CT, MR and PET, enhanced MR colour, ultrasound volume, enhanced XA and XRF, 3D X-ray, breast
 * tomosynthesis and projection, intravascular OCT, parametric map, segmentation, ophthalmic tomography and whole-slide
 * microscopy (identifiers from PS3.6 Annex A). A file of one of these is refused also when those descriptions have
 * been stripped from it, because its values would then be shown as if they needed no rescale.
 */
const ENHANCED = new Set(["2.1", "2.2", "4.1", "4.3", "4.4", "6.2", "12.1.1", "12.2.1", "13.1.1", "13.1.2", "13.1.3", "13.1.4", "13.1.5", "14.1", "14.2", "30", "66.4", "77.1.5.4", "77.1.6", "128.1", "130"].map((c) => `1.2.840.10008.5.1.4.1.1.${c}`));
export const MAX_SIDE = 4096;
export const MAX_UNPACKED = 8 * 1024 * 1024; // the same ceiling as one uploaded DICOM file

export interface DicomMeta {
  patientId: string; studyInstanceUid: string; seriesUid: string; sopInstanceUid: string; sopClassUid: string;
  /** yyyy-mm-dd, when the file carries one: the second identifier a machine must match before a study is filed */
  patientBirthDate?: string;
  modality: string; bodyPart: string; description: string; accessionNumber: string;
  /** yyyy-mm-dd, when the file carries a valid study date */
  studyDate?: string;
  instanceNumber?: number; sliceLocation?: number; sliceThickness?: number; pixelSpacing?: [number, number];
  rows: number; columns: number; bitsAllocated: 8 | 16; signed: boolean;
  /** How many pictures the file holds: 1, or the frames of a clip. `readDicom` gives one of them at a time. */
  frames: number;
  /** Milliseconds from one frame of a clip to the next, when the file states one speed for them all (PS3.3 C.7.6.5, the cine module). */
  frameTime?: number;
  /** Red, green and blue for each pixel, one byte each, in place of one stored value. Window and level do not apply. */
  colour: boolean;
  /** Stored with lossy compression, now or at some earlier step (PS3.3 C.7.6.1.1.5): fine detail may differ from what was acquired. */
  lossy: boolean;
  /** MONOCHROME1: the lowest value is shown white */
  inverted: boolean;
  slope: number; intercept: number; windowCenter?: number; windowWidth?: number;
}
/** One stored value for each pixel; for a colour image, a Uint8Array of red, green, blue for each pixel in turn. */
export type Pixels = Uint8Array | Uint16Array | Int16Array;
const damaged = () => new DicomError("The DICOM file is damaged and could not be read.");
const apart = () => new DicomError("The frames of this DICOM file could not be told apart. Export it again, uncompressed or with JPEG compression, and upload it.");
const more = () => new DicomError("This DICOM file holds more pictures than it says it does, so some would be left out. Export it again, or export its pictures as separate files, and upload those.");

/** True when the bytes are a DICOM Part 10 file: 128 bytes of preamble, then "DICM". */
export const isDicom = (b: Uint8Array) => b.length > 132 && b[128] === 0x44 && b[129] === 0x49 && b[130] === 0x43 && b[131] === 0x4d;

const first = (s: string | undefined) => Number((s ?? "").split("\\")[0]);
const num = (s: string | undefined) => (Number.isFinite(first(s)) && (s ?? "").trim() !== "" ? first(s) : undefined);

/**
 * Unpacks one RLE Lossless frame (DICOM PS3.5 Annex G): a 64-byte header of segment offsets, then one PackBits-coded
 * segment for each byte of a value, most significant byte first. The output is little-endian, like an unpacked file.
 * For a colour image (three bytes a pixel) the segments are its reds, its greens and its blues, and each pixel comes
 * out in that order. Every count is checked against the image size, so a damaged or hostile file cannot write past it.
 */
export function decodeRle(frame: Uint8Array, count: number, bytesPerValue: 1 | 2 | 3): Uint8Array {
  if (frame.length < 64) throw damaged();
  const v = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  if (v.getUint32(0, true) !== bytesPerValue) throw damaged();
  const out = new Uint8Array(count * bytesPerValue);
  for (let s = 0; s < bytesPerValue; s++) {
    let i = v.getUint32(4 + 4 * s, true);
    const end = s + 1 < bytesPerValue ? v.getUint32(8 + 4 * s, true) : frame.length;
    if (i < 64 || end > frame.length || i > end) throw damaged();
    let o = bytesPerValue === 3 ? s : bytesPerValue - 1 - s, n = 0;
    while (n < count && i < end) {
      const c = frame[i++];
      if (c === 128) continue; // "no operation"
      const run = c < 128 ? c + 1 : 257 - c;
      if (n + run > count || i + (c < 128 ? run : 1) > end) throw damaged();
      for (let k = 0; k < run; k++, o += bytesPerValue) out[o] = c < 128 ? frame[i++] : frame[i];
      if (c > 128) i++;
      n += run;
    }
    if (n !== count) throw damaged();
  }
  return out;
}

export interface JpegHeader {
  /** 0 baseline, 1 extended, 3 lossless */
  process: number; precision: number; rows: number; columns: number; components: number;
  /** What a marker in the stream says about its colours: true, stored as YCbCr (JFIF always; Adobe by its flag); false, stored as they are. Not set when no marker says. */
  ycc?: boolean;
  /** The colour components are stored at a lower resolution than the first */
  subsampled: boolean;
  /** Where the first component's sampling byte stands in the stream */
  samplingAt: number;
  /** Where the picture data starts, restart markers every so many units (0: none), and for a lossless stream its predictor and each component's code table */
  scan: { at: number; restart: number; predictor: number; tables: HuffmanTable[] };
}
/** A Huffman table as the stream gives it (T.81 B.2.4.2): how many codes there are of each length from 1 to 16 bits, then the values in code order. */
interface HuffmanTable { counts: Uint8Array; values: Uint8Array }

/**
 * Reads a whole JPEG stream once, before either decoder sees it, and gives back what it says about itself, or null unless
 * it is exactly this (ITU-T T.81 B.1, B.2): a start marker; at most 64 table, application and comment segments, each of the
 * length its contents need; one frame header (baseline, extended or lossless); one scan that carries every component; scan
 * data in which the only markers are restart markers, in order and as many as the size calls for; the end marker; and
 * after it one padding byte at most, or zeros. Why so strict: the decoders accept much more, and a small file of repeated segments could keep
 * the server busy for minutes, or a scan that stops early could be shown as a whole picture.
 */
export function jpegHeader(f: Uint8Array): JpegHeader | null {
  if (f.length < 4 || f[0] !== 0xff || f[1] !== 0xd8) return null;
  const u16 = (at: number) => (f[at] << 8) | f[at + 1];
  const word = (at: number, text: string) => [...text].every((c, k) => f[at + k] === c.charCodeAt(0));
  const ids: number[] = [], sampling: number[] = [], defined: (HuffmanTable | undefined)[] = [], tables: HuffmanTable[] = [];
  let sof: Pick<JpegHeader, "process" | "precision" | "rows" | "columns" | "components"> | undefined, restart = 0, jfif = false, adobe: number | undefined, i = 2, samplingAt = 0, predictor = 0;
  for (let segments = 0; ; segments++) {
    if (segments >= 64 || i + 4 > f.length || f[i] !== 0xff) return null;
    const m = f[i + 1], len = u16(i + 2), body = i + 4, end = i + 2 + len;
    if (len < 2 || end > f.length) return null;
    if (m === 0xda) { // the scan: after the frame header, naming each of its components in order
      if (!sof || len !== 6 + 2 * sof.components || f[body] !== sof.components || ids.some((id, c) => f[body + 1 + 2 * c] !== id)) return null;
      const from = f[end - 3], to = f[end - 2], shift = f[end - 1];
      // lossless: a predictor from 1 to 7 and no point transform (not read here); otherwise the whole block in one pass
      if (shift !== 0 || (sof.process === 3 ? from < 1 || from > 7 || to !== 0 : from !== 0 || to !== 63)) return null;
      predictor = from;
      // each component's code table (the first kind: sizes of differences) must have been given
      for (let c = 0; c < sof.components; c++) { const t = defined[f[body + 2 + 2 * c] >> 4]; if (!t) return null; tables.push(t); }
      i = end;
      break;
    } else if (m === 0xc0 || m === 0xc1 || m === 0xc3) {
      const n = f[body + 5];
      if (sof || n < 1 || n > 4 || len !== 8 + 3 * n) return null;
      sof = { process: m - 0xc0, precision: f[body], rows: u16(body + 1), columns: u16(body + 3), components: n };
      samplingAt = body + 7;
      for (let c = 0; c < n; c++) {
        if (ids.includes(f[body + 6 + 3 * c])) return null; // two components under one number: the decoder would read one of them twice
        ids.push(f[body + 6 + 3 * c]);
        sampling.push(f[body + 7 + 3 * c]);
      }
    } else if (m === 0xc4) { // Huffman tables: a class and number, sixteen counts, then that many values
      let at = body;
      while (at < end) {
        if (at + 17 > end || f[at] >> 4 > 1 || (f[at] & 15) > 3) return null;
        let values = 0;
        for (let k = 1; k <= 16; k++) values += f[at + k];
        if (values > 256 || at + 17 + values > end) return null;
        if (f[at] < 4) defined[f[at]] = { counts: f.subarray(at + 1, at + 17), values: f.subarray(at + 17, at + 17 + values) };
        at += 17 + values;
      }
      if (at !== end) return null;
    } else if (m === 0xdb) { // quantisation tables of 8-bit entries: a number, then 64 values
      if (len === 2 || (len - 2) % 65 !== 0) return null;
      for (let at = body; at < end; at += 65) if (f[at] > 3) return null;
    } else if (m === 0xdd) {
      if (len !== 4) return null;
      restart = u16(body);
    } else if ((m >= 0xe0 && m <= 0xef) || m === 0xfe) {
      if (m === 0xe0 && len >= 7 && word(body, "JFIF")) jfif = true;
      if (m === 0xee && len >= 14 && word(body, "Adobe") && f[body + 5] === 0) adobe = f[body + 11];
    } else return null; // a second frame, a progressive or arithmetic one, or a marker that has no place here
    i = end;
  }
  const lossless = sof.process === 3, across = sampling.map((x) => x >> 4), down = sampling.map((x) => x & 15);
  if (sof.rows < 1 || sof.columns < 1 || sampling.some((x, c) => (lossless ? x !== 0x11 : across[c] < 1 || across[c] > 4 || down[c] < 1 || down[c] > 4))) return null;
  // In a lossless stream a restart interval is a whole number of rows (T.81 H.1.1)
  if (lossless && restart % sof.columns) return null;
  // Two markers that disagree, or an Adobe flag for four-colour data, leave no safe reading
  if (adobe !== undefined && (adobe > 1 || (jfif && adobe === 0))) return null;
  // Units between restart markers: values for lossless; for the rest, blocks of one component, or groups of blocks when there are several
  const one = sof.components === 1;
  const units = lossless ? sof.rows * sof.columns : Math.ceil(sof.columns / (8 * (one ? 1 : Math.max(...across)))) * Math.ceil(sof.rows / (8 * (one ? 1 : Math.max(...down))));
  const scan = { at: i, restart, predictor, tables };
  let restarts = 0;
  for (;;) {
    const at = f.indexOf(0xff, i);
    if (at < 0 || at + 1 >= f.length) return null; // the data ran out with no end marker
    const m = f[at + 1];
    i = at + 2;
    if (m === 0) {
      // A data byte of 0xFF, written with a zero after it. In a lossy stream with restart markers one run of bytes after it
      // is refused: where a marker is due, the lossy decoder takes it for a damaged application segment, jumps ahead and
      // leaves the rest of the picture blank. (By chance about one such stream in two thousand megabytes holds that run.)
      if (!lossless && restart && f[at + 2] === 0 && (f[at + 3] | 1) === 0xe1 && f[at + 4 + u16(at + 4)] === 0xff) return null;
      continue;
    }
    if (m === 0xd9) break;
    if (!restart || m !== 0xd0 + (restarts++ % 8)) return null;
  }
  if (restarts !== (restart ? Math.ceil(units / restart) - 1 : 0)) return null;
  if (f.length - i > 1 && f.subarray(i).some((b) => b !== 0)) return null; // after the end: one padding byte, or zeros
  return { ...sof, ycc: adobe !== undefined ? adobe === 1 : jfif || undefined, subsampled: sampling.some((x) => x !== sampling[0]), samplingAt, scan };
}
const unreadable = () => new DicomError("The JPEG data in this DICOM file is damaged, or is of a kind this viewer does not read. Export the study as uncompressed (Explicit VR Little Endian) and upload it again.");

/** Unpacks one lossy JPEG frame (8 bits a value): one byte for each pixel of a greyscale image, or red, green, blue for a colour one. */
function decodeLossyJpeg(frame: Uint8Array, rows: number, columns: number, samples: number, photometric: string): Uint8Array {
  const h = jpegHeader(frame);
  if (!h) throw unreadable();
  // The header is checked against the DICOM header first, so nothing is unpacked to a size the file did not declare
  if (h.process > 1 || h.rows !== rows || h.columns !== columns || h.components !== samples) throw damaged();
  // "Red, green, blue" with the colours at a lower resolution is how luminance and colour are stored, not red, green, blue: one of the two labels is wrong
  if (samples === 3 && h.ycc === undefined && photometric === "RGB" && h.subsampled) throw new DicomError("This DICOM file says its colours are stored as red, green and blue, but its JPEG data is laid out as luminance and colour. One of the two is wrong, so it is not shown. Export the study as uncompressed (Explicit VR Little Endian) and upload it again.");
  if (h.precision !== 8) throw new DicomError("This DICOM file is compressed with 12-bit lossy JPEG, which this viewer does not read. Export the study as uncompressed (Explicit VR Little Endian) and upload it again.");
  // One component has nothing to be sampled against, but a factor other than 1 makes this decoder refuse a short last restart interval: it is given 1
  if (samples === 1 && frame[h.samplingAt] !== 0x11) { frame = frame.slice(); frame[h.samplingAt] = 0x11; }
  let out: { width: number; height: number; data: Uint8Array };
  try {
    out = decodeJpeg(frame, {
      useTArray: true, formatAsRGBA: false, maxResolutionInMP: MAX_UNPACKED / 1e6, maxMemoryUsageInMB: 128,
      // Left on: switched off, this decoder refuses a valid greyscale stream whose last restart interval is a short one. The walk above has already counted the restart markers.
      tolerantDecoding: true,
      // The stream's own marker says how its colours are stored; without one, the DICOM header does (PS3.5 8.2.1)
      colorTransform: samples === 3 ? h.ycc ?? photometric !== "RGB" : undefined,
    });
  } catch { throw damaged(); }
  if (out.width !== columns || out.height !== rows || out.data.length !== rows * columns * 3) throw damaged();
  if (samples === 3) return out.data;
  const grey = new Uint8Array(rows * columns);
  for (let i = 0; i < grey.length; i++) grey[i] = out.data[i * 3];
  return grey;
}

/**
 * Unpacks one JPEG Lossless frame to the exact stored values, as little-endian bytes like an unpacked file. Each value is
 * coded as its difference from a prediction made from its neighbours: the size of the difference as a Huffman code, then
 * that many bits (ITU-T T.81 Annex H; the codes, F.2.2.3). Written here because the decoder first used for this dropped the
 * last value of some valid files, gave wrong values for predictor 7 at 16 bits, did not start prediction afresh at a
 * restart marker, and read on past the end of a cut stream.
 * What it cannot do: JPEG carries no checksum, so a stream in which bits were changed, and that still decodes to values the
 * bit depth can hold and ends where the data ends, cannot be told from the picture. A cut stream, and one with bytes lost,
 * almost always fail one of those and are refused.
 */
function decodeLosslessJpeg(frame: Uint8Array, rows: number, columns: number, samples: number, bitsAllocated: 8 | 16, signed: boolean, bitsStored: number): Uint8Array {
  const h = jpegHeader(frame);
  if (!h) throw unreadable();
  // The sign of a value sits in its top stored bit. When the stream holds fewer bits than the file says are stored, which bit that is cannot be told.
  if (signed && h.precision < 16 && h.precision !== bitsStored) throw new DicomError("The DICOM header and the JPEG data in this file disagree about how many bits hold a value, so the sign of its values cannot be told. Export the study as uncompressed (Explicit VR Little Endian) and upload it again.");
  if (h.process !== 3 || h.rows !== rows || h.columns !== columns || h.components !== samples || h.precision < 2 || h.precision > bitsAllocated) throw damaged();
  const { predictor, restart } = h.scan, out = new Uint16Array(rows * columns * samples), width = columns * samples;
  // For each table: the first code of each length and where its values start. Codes of one length run on from there in order.
  const tables = h.scan.tables.map((t) => {
    const first: number[] = [], from: number[] = [];
    for (let len = 0, code = 0, k = 0; len < 16; len++) {
      if (code + t.counts[len] > 2 << len) throw damaged(); // more codes of this length than there are
      first[len] = code; from[len] = k; code = (code + t.counts[len]) << 1; k += t.counts[len];
    }
    return { ...t, first, from };
  });
  let at = h.scan.at, byte = 0, left = 0;
  const bit = () => {
    if (!left) {
      byte = frame[at++];
      if (byte === 0xff && frame[at++] !== 0) throw damaged(); // a marker where data was due: the picture ends early
      left = 8;
    }
    return (byte >> --left) & 1;
  };
  const size = (t: (typeof tables)[number]) => {
    for (let len = 0, code = 0; len < 16; len++) {
      code = (code << 1) | bit();
      if (code - t.first[len] < t.counts[len]) return t.values[t.from[len] + code - t.first[len]];
    }
    throw damaged(); // sixteen bits that are no code
  };
  for (let y = 0, marker = 0; y < rows; y++) {
    // The first row, and the first after a restart marker, has nothing above it to predict from
    const top = y === 0 || (restart > 0 && (y * columns) % restart === 0);
    if (top && y) {
      left = 0; // the rest of the byte before a marker is filling
      if (frame[at] !== 0xff || frame[at + 1] !== 0xd0 + (marker++ % 8)) throw damaged();
      at += 2;
    }
    for (let x = 0; x < columns; x++) for (let c = 0; c < samples; c++) {
      const i = y * width + x * samples + c, a = x ? out[i - samples] : 0, b = top ? 0 : out[i - width], d = x && !top ? out[i - width - samples] : 0;
      const predicted = top ? (x ? a : 1 << (h.precision - 1)) : !x ? b
        : predictor === 1 ? a : predictor === 2 ? b : predictor === 3 ? d : predictor === 4 ? a + b - d : predictor === 5 ? a + ((b - d) >> 1) : predictor === 6 ? b + ((a - d) >> 1) : (a + b) >> 1;
      const s = size(tables[c]);
      if (s > 16) throw damaged();
      let more = 0;
      if (s < 16) for (let k = 0; k < s; k++) more = (more << 1) | bit();
      // The bits of a negative difference are those of the number one less (T.81 F.2.2.1); size 16 stands for 32768 and has no bits
      const value = (predicted + (s === 16 ? 32768 : s && more < 1 << (s - 1) ? more - (1 << s) + 1 : more)) & 0xffff;
      if (value >> h.precision) throw damaged(); // a value the stream's own bit depth cannot hold
      out[i] = value;
    }
  }
  if (frame[at] !== 0xff || frame[at + 1] !== 0xd9) throw damaged(); // the picture must end where the data ends
  // A signed value stored in fewer than 16 bits comes back as its low bits only: the sign is carried up
  if (signed && bitsAllocated === 16 && h.precision < 16) for (let i = 0, up = 32 - h.precision; i < out.length; i++) out[i] = (out[i] << up) >> up;
  return bitsAllocated === 8 ? new Uint8Array(out) : new Uint8Array(out.buffer);
}

/** YBR_FULL to red, green, blue (PS3.3 C.7.6.3.1.2, the same equations as JFIF), rounded and kept within 0 to 255. */
function ybrToRgb(b: Uint8Array): Uint8Array {
  const out = new Uint8ClampedArray(b.length);
  for (let i = 0; i < b.length; i += 3) {
    const y = b[i], cb = b[i + 1] - 128, cr = b[i + 2] - 128;
    out[i] = y + 1.402 * cr;
    out[i + 1] = y - 0.344136 * cb - 0.714136 * cr;
    out[i + 2] = y + 1.772 * cb;
  }
  return new Uint8Array(out.buffer);
}

/**
 * Which fragments hold each packed frame (PS3.5 A.4): the number of each frame's first fragment, then the number of
 * fragments. One picture takes them all. With as many fragments as frames, each fragment is a frame: RLE always stores
 * them so. Otherwise the offset table says at which fragment each frame starts; and where the table is empty, a JPEG
 * frame ends with the fragment that ends on the end-of-image marker. Worked out once for a file, in one pass.
 */
function frameStarts(d: dicomParser.DataSet, el: dicomParser.Element, frames: number, rle: boolean): number[] {
  const parts = el.fragments!;
  if (rle && parts.length !== frames) throw parts.length > frames ? more() : apart();
  if (frames === 1) return [0, parts.length];
  if (parts.length === frames) return Array.from({ length: frames + 1 }, (_, i) => i);
  const table = el.basicOffsetTable ?? [];
  let starts: number[];
  if (table.length) {
    if (table.length !== frames) throw apart();
    const at = new Map(parts.map((p, i) => [p.offset, i]));
    starts = table.map((offset) => at.get(offset) ?? -1);
  } else {
    const ends = (p: dicomParser.Fragment) => { const b = d.byteArray, e = p.position + p.length; return (b[e - 2] === 0xff && b[e - 1] === 0xd9) || (b[e - 3] === 0xff && b[e - 2] === 0xd9 && b[e - 1] === 0); };
    starts = [0];
    for (let i = 0; i < parts.length - 1 && starts.length <= frames; i++) if (ends(parts[i])) starts.push(i + 1);
  }
  if (starts.length !== frames || starts[0] !== 0 || starts.some((s, i) => i > 0 && s <= starts[i - 1])) throw apart();
  return [...starts, parts.length];
}

/** A file opened once: what its header says, and each of its pictures when asked for. */
export interface OpenDicom {
  meta: DicomMeta;
  /** The values of one frame; the first is 0. Throws DicomError for a frame that is not there or cannot be unpacked. */
  frame(n: number): Pixels;
}

/**
 * Reads the header of a file once and checks everything that can be checked without unpacking a picture. Throws
 * DicomError, with a message a person can act on, for anything it cannot show faithfully.
 */
export function openDicom(bytes: Uint8Array): OpenDicom {
  if (!isDicom(bytes)) throw new DicomError("This is not a DICOM file.");
  let d: dicomParser.DataSet;
  try {
    // A "deflated" file would be unpacked in memory before anything else is checked, and a small upload can unpack to gigabytes. It is refused instead.
    d = dicomParser.parseDicom(bytes, { inflater: () => { throw new DicomError("This DICOM file is compressed. Export the study as uncompressed (Explicit VR Little Endian) and upload it again."); } });
  } catch (e) {
    if (e instanceof DicomError) throw e;
    throw new DicomError("The DICOM file is damaged and could not be read.");
  }
  const text = (tag: string) => (d.string(tag) ?? "").trim();
  const syntax = text("x00020010");
  if (syntax === BIG_ENDIAN) throw new DicomError("This DICOM file is stored in the retired big-endian form. Export the study as Explicit VR Little Endian and upload it again.");
  const packed = !UNCOMPRESSED[syntax], lossyJpeg = !!JPEG_LOSSY[syntax], losslessJpeg = !!JPEG_LOSSLESS[syntax];
  if (VIDEO[syntax]) throw new DicomError(`This DICOM file is a video (${VIDEO[syntax]}), which this viewer does not read. Export the clip with JPEG compression, not as video, and upload that.`);
  if (packed && syntax !== RLE && !lossyJpeg && !losslessJpeg) throw new DicomError(`This DICOM file is compressed${NOT_READ[syntax] ? ` with ${NOT_READ[syntax]}, which this viewer does not read` : " in a form this viewer does not read"}. Export the study as uncompressed (Explicit VR Little Endian) and upload it again.`);
  const rows = d.uint16("x00280010") ?? 0, columns = d.uint16("x00280011") ?? 0, bitsAllocated = d.uint16("x00280100") ?? 0;
  const samples = d.uint16("x00280002") ?? 1, photometric = text("x00280004");
  if (photometric === "PALETTE COLOR") throw new DicomError("This DICOM image stores its colours as a palette, which this viewer does not read. Export it as RGB and upload it again.");
  // YBR_FULL_422 (colour at half width) is read only inside a lossy JPEG stream, where the JPEG decoder restores the full width
  const colour = samples === 3 && (photometric === "RGB" || photometric === "YBR_FULL" || (lossyJpeg && photometric === "YBR_FULL_422"));
  if (!colour && (samples !== 1 || !/^MONOCHROME[12]$/.test(photometric))) throw new DicomError(`This DICOM image stores its colours in a way this viewer does not read (${(photometric || "not stated").slice(0, 20)}, ${samples} values a pixel). Export it as RGB or greyscale and upload it again.`);
  // A count that is missing, zero or not a number is read as one picture, as it always was here; the checks below refuse a file that then holds more than it says
  const stated = text("x00280008"), frames = /^\+?\d+$/.test(stated) && Number(stated) > 0 ? Number(stated) : 1;
  if (frames > MAX_FRAMES) throw new DicomError(`This DICOM file holds ${frames} frames, and this viewer reads up to ${MAX_FRAMES} in one file. Export the clip in shorter parts and upload those.`);
  if (rows < 1 || columns < 1 || rows > MAX_SIDE || columns > MAX_SIDE) throw new DicomError(`The image size is not supported (${columns} × ${rows}).`);
  if (bitsAllocated !== 8 && bitsAllocated !== 16) throw new DicomError(`Images stored with ${bitsAllocated} bits per value are not supported.`);
  if (colour && bitsAllocated !== 8) throw new DicomError("Colour images stored with 16 bits per value are not supported.");
  // An enhanced file gives its rescale, window and position frame by frame, in sequences this reader does not walk. Read by the top-level values alone, it would show wrong numbers.
  if (d.elements.x52009229 || d.elements.x52009230 || ENHANCED.has(text("x00080016"))) throw new DicomError("This is an enhanced DICOM file, which describes its values frame by frame in a way this viewer does not read yet. Export it as classic DICOM files and upload those.");
  if (lossyJpeg && bitsAllocated !== 8) throw new DicomError("This DICOM file is compressed with 12-bit lossy JPEG, which this viewer does not read. Export the study as uncompressed (Explicit VR Little Endian) and upload it again.");
  const el = d.elements.x7fe00010;
  const count = rows * columns * samples, length = count * (bitsAllocated / 8);
  // A packed file of a few hundred kilobytes can claim a picture of 32 MB. It may unpack to no more than an uncompressed upload may hold.
  if (packed && length > MAX_UNPACKED) throw new DicomError("This packed DICOM image is too large to unpack here (over 8 MB). Export the study uncompressed, or at a smaller size.");
  // Pixel data in fragments under a syntax that says it is not packed would be read with the fragment headers as pixels
  if (!el || (packed ? !el.fragments?.length : el.hadUndefinedLength || el.length < frames * length || el.dataOffset + frames * length > bytes.length)) throw new DicomError("The DICOM file has no complete image in it.");
  // One byte may pad the data to an even length. A single picture may carry more padding than that, as some writers add, short of a whole
  // further picture; in a clip, any more would be a sign that its frames are not where this reader would look for them.
  const extra = packed ? 0 : el.length - frames * length;
  if (extra > 1 && (frames > 1 || extra >= length)) throw more();
  const uids = { studyInstanceUid: text("x0020000d"), seriesUid: text("x0020000e"), sopInstanceUid: text("x00080018") };
  if (Object.values(uids).some((u) => !/^[0-9.]{3,64}$/.test(u))) throw new DicomError("The DICOM file is missing its study or image identifiers.");
  const signed = !colour && d.uint16("x00280103") === 1;
  const starts = packed ? frameStarts(d, el, frames, syntax === RLE) : [];
  const isoDay = (v: string) => (/^\d{8}$/.test(v) && !Number.isNaN(Date.parse(`${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6)}`)) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6)}` : undefined);
  const day = text("x00080020"), spacing = text("x00280030").split("\\").map(Number);
  const studyDate = isoDay(day);
  const width = num(d.string("x00281051"));
  // One speed for all the frames is stated only by Frame Time, and not when the file also gives each frame a time of its own, or says its frames
  // are ordered by something other than that time: the frame increment pointer (PS3.3 C.7.6.5 and C.7.6.6). A rate for display is not a recorded speed.
  const pointer = d.elements.x00280009, orderedBy = pointer ? Array.from({ length: Math.min(pointer.length >> 2, 16) }, (_, i) => `${d.uint16("x00280009", 2 * i)},${d.uint16("x00280009", 2 * i + 1)}`) : [];
  const each = !d.elements.x00181065 && (!pointer || orderedBy.includes(`${0x0018},${0x1063}`)) ? num(d.string("x00181063")) ?? 0 : 0;
  return {
    meta: {
      ...uids, sopClassUid: text("x00080016"), patientBirthDate: isoDay(text("x00100030")), patientId: text("x00100020"), modality: text("x00080060").toUpperCase(), bodyPart: text("x00180015"), description: text("x00081030") || text("x0008103e"), accessionNumber: text("x00080050"),
      studyDate, instanceNumber: num(d.string("x00200013")), sliceLocation: num(d.string("x00201041")), sliceThickness: num(d.string("x00180050")),
      pixelSpacing: spacing.length === 2 && spacing.every((n) => n > 0) ? [spacing[0], spacing[1]] : undefined,
      rows, columns, bitsAllocated, signed, frames, ...(frames > 1 && each >= 1 && each <= 10_000 ? { frameTime: each } : {}), inverted: photometric === "MONOCHROME1", colour, lossy: lossyJpeg || text("x00282110") === "01",
      slope: num(d.string("x00281053")) || 1, intercept: num(d.string("x00281052")) ?? 0,
      ...(width && width >= 1 ? { windowCenter: num(d.string("x00281050")) ?? 0, windowWidth: width } : {}),
    },
    frame(n) {
      if (!Number.isInteger(n) || n < 0 || n >= frames) throw new DicomError(`The DICOM file has no frame ${n + 1}: it holds ${frames}.`);
      // Copied, so the values are aligned for a 16-bit view whatever offset they had in the file
      let raw: Uint8Array;
      if (packed) {
        let one: Uint8Array;
        try { one = dicomParser.readEncapsulatedPixelDataFromFragments(d, el, starts[n], starts[n + 1] - starts[n]); } catch { throw damaged(); }
        raw = syntax === RLE ? decodeRle(one, rows * columns, colour ? 3 : ((bitsAllocated / 8) as 1 | 2)) : lossyJpeg ? decodeLossyJpeg(one, rows, columns, samples, photometric) : decodeLosslessJpeg(one, rows, columns, samples, bitsAllocated, signed, d.uint16("x00280101") ?? bitsAllocated);
      } else raw = bytes.slice(el.dataOffset + n * length, el.dataOffset + (n + 1) * length);
      if (colour && !lossyJpeg) {
        // An unpacked file may hold all the reds, then the greens, then the blues (planar configuration 1); a JPEG stream never does
        if (!packed && d.uint16("x00280006") === 1) {
          const count = rows * columns, by = new Uint8Array(raw.length);
          for (let i = 0; i < count; i++) { by[i * 3] = raw[i]; by[i * 3 + 1] = raw[count + i]; by[i * 3 + 2] = raw[2 * count + i]; }
          raw = by;
        }
        if (photometric === "YBR_FULL") raw = ybrToRgb(raw);
      }
      return bitsAllocated === 8 ? raw : signed ? new Int16Array(raw.buffer, raw.byteOffset, raw.length / 2) : new Uint16Array(raw.buffer, raw.byteOffset, raw.length / 2);
    },
  };
}

/** One picture of a file, with its header: the only one, or the frame asked for of a clip (`meta.frames` says how many; the first is 0). To read several frames of one file, open it once with `openDicom`. */
export function readDicom(bytes: Uint8Array, frame = 0): { meta: DicomMeta; pixels: Pixels } {
  const file = openDicom(bytes);
  return { meta: file.meta, pixels: file.frame(frame) };
}

/** The window that takes in both. For a clip with no window of its own it gathers the range of every frame shown so far, so that none is cut off at black or white. */
export function widerWindow(a: { center: number; width: number } | undefined, b: { center: number; width: number }): { center: number; width: number } {
  if (!a) return b;
  const low = Math.min(a.center - a.width / 2, b.center - b.width / 2), high = Math.max(a.center + a.width / 2, b.center + b.width / 2);
  return { center: (low + high) / 2, width: Math.max(1, high - low) };
}

/** The window to open with: the one in the file, or the full range of values present. */
export function defaultWindow(pixels: Pixels, m: Pick<DicomMeta, "slope" | "intercept" | "windowCenter" | "windowWidth">): { center: number; width: number } {
  if (m.windowWidth && m.windowCenter !== undefined) return { center: m.windowCenter, width: m.windowWidth };
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < pixels.length; i++) {
    const v = pixels[i];
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const a = lo * m.slope + m.intercept, b = hi * m.slope + m.intercept;
  return { center: (a + b) / 2, width: Math.max(1, Math.abs(b - a)) };
}

/** Stored values to display greys (0 black to 255 white) through the DICOM linear window (PS3.3 C.11.2.1.2). `invert` flips the result. */
export function windowImage(pixels: Pixels, m: Pick<DicomMeta, "slope" | "intercept" | "inverted">, center: number, width: number, invert = false): Uint8ClampedArray {
  const out = new Uint8ClampedArray(pixels.length);
  const w = Math.max(1, width), low = center - 0.5 - (w - 1) / 2, high = center - 0.5 + (w - 1) / 2, flip = m.inverted !== invert;
  for (let i = 0; i < pixels.length; i++) {
    const x = pixels[i] * m.slope + m.intercept;
    const g = x <= low ? 0 : x > high ? 255 : ((x - (center - 0.5)) / (w - 1) + 0.5) * 255;
    out[i] = flip ? 255 - g : g;
  }
  return out;
}

/** Common viewing windows, in Hounsfield units, for CT. Source: standard radiology presets (lung -600/1500, soft tissue 40/400, bone 400/1800, brain 40/80). */
export const CT_WINDOWS = [{ name: "Soft tissue", center: 40, width: 400 }, { name: "Lung", center: -600, width: 1500 }, { name: "Bone", center: 400, width: 1800 }, { name: "Brain", center: 40, width: 80 }] as const;
