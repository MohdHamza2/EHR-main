// Reading DICOM files and turning their stored values into shades of grey. Pure, and shared by the server
// (checking an upload, rendering a picture for the optional image model) and the browser (the viewer).
// Source: DICOM PS3.10 (file format), PS3.5 (encoding), PS3.3 C.7.6.3 (image pixel), C.11.2 (VOI LUT window).
import dicomParser from "dicom-parser";

export class DicomError extends Error {}

/** Only uncompressed little-endian pixel data is read. Compressed studies (JPEG, JPEG 2000, RLE) are refused rather than shown wrongly. */
export const UNCOMPRESSED: Record<string, string> = { "1.2.840.10008.1.2": "Implicit VR Little Endian", "1.2.840.10008.1.2.1": "Explicit VR Little Endian" };
/** RLE Lossless: the one packed form read here. It is exact (nothing is lost), simple, and common from ultrasound and older scanners. */
export const RLE = "1.2.840.10008.1.2.5";
const BIG_ENDIAN = "1.2.840.10008.1.2.2";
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
  /** MONOCHROME1: the lowest value is shown white */
  inverted: boolean;
  slope: number; intercept: number; windowCenter?: number; windowWidth?: number;
}
export type Pixels = Uint8Array | Uint16Array | Int16Array;

/** True when the bytes are a DICOM Part 10 file: 128 bytes of preamble, then "DICM". */
export const isDicom = (b: Uint8Array) => b.length > 132 && b[128] === 0x44 && b[129] === 0x49 && b[130] === 0x43 && b[131] === 0x4d;

const first = (s: string | undefined) => Number((s ?? "").split("\\")[0]);
const num = (s: string | undefined) => (Number.isFinite(first(s)) && (s ?? "").trim() !== "" ? first(s) : undefined);

/**
 * Unpacks one RLE Lossless frame (DICOM PS3.5 Annex G): a 64-byte header of segment offsets, then one PackBits-coded
 * segment for each byte of a value, most significant byte first. The output is little-endian, like an unpacked file.
 * Every count is checked against the image size, so a damaged or hostile file cannot write past it.
 */
export function decodeRle(frame: Uint8Array, count: number, bytesPerValue: 1 | 2): Uint8Array {
  const damaged = () => new DicomError("The DICOM file is damaged and could not be read.");
  if (frame.length < 64) throw damaged();
  const v = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  if (v.getUint32(0, true) !== bytesPerValue) throw damaged();
  const out = new Uint8Array(count * bytesPerValue);
  for (let s = 0; s < bytesPerValue; s++) {
    let i = v.getUint32(4 + 4 * s, true);
    const end = s + 1 < bytesPerValue ? v.getUint32(8 + 4 * s, true) : frame.length;
    if (i < 64 || end > frame.length || i > end) throw damaged();
    let o = bytesPerValue - 1 - s, n = 0;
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

/** Reads the header and the pixel values. Throws DicomError, with a message a person can act on, for anything it cannot show faithfully. */
export function readDicom(bytes: Uint8Array): { meta: DicomMeta; pixels: Pixels } {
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
  if (!UNCOMPRESSED[syntax] && syntax !== RLE) throw new DicomError("This DICOM file is compressed. Export the study as uncompressed (Explicit VR Little Endian) and upload it again.");
  const rows = d.uint16("x00280010") ?? 0, columns = d.uint16("x00280011") ?? 0, bitsAllocated = d.uint16("x00280100") ?? 0;
  const photometric = text("x00280004");
  if ((d.uint16("x00280002") ?? 1) !== 1 || !/^MONOCHROME[12]$/.test(photometric)) throw new DicomError("Only greyscale DICOM images can be shown. This one is in colour.");
  if (Number(text("x00280008") || 1) > 1) throw new DicomError("This is a multi-frame DICOM file, which this viewer does not read yet. Export the frames as separate files.");
  if (rows < 1 || columns < 1 || rows > MAX_SIDE || columns > MAX_SIDE) throw new DicomError(`The image size is not supported (${columns} × ${rows}).`);
  if (bitsAllocated !== 8 && bitsAllocated !== 16) throw new DicomError(`Images stored with ${bitsAllocated} bits per value are not supported.`);
  const el = d.elements.x7fe00010;
  const length = rows * columns * (bitsAllocated / 8);
  const packed = syntax === RLE;
  // A packed file of a few hundred kilobytes can claim a picture of 32 MB. It may unpack to no more than an uncompressed upload may hold.
  if (packed && length > MAX_UNPACKED) throw new DicomError("This packed DICOM image is too large to unpack here (over 8 MB). Export the study uncompressed, or at a smaller size.");
  if (!el || (packed ? !el.fragments?.length : el.length < length || el.dataOffset + length > bytes.length)) throw new DicomError("The DICOM file has no complete image in it.");
  const uids = { studyInstanceUid: text("x0020000d"), seriesUid: text("x0020000e"), sopInstanceUid: text("x00080018") };
  if (Object.values(uids).some((u) => !/^[0-9.]{3,64}$/.test(u))) throw new DicomError("The DICOM file is missing its study or image identifiers.");
  const signed = d.uint16("x00280103") === 1;
  // Copied, so the values are aligned for a 16-bit view whatever offset they had in the file
  let raw: Uint8Array;
  if (packed) {
    let frame: Uint8Array;
    try { frame = dicomParser.readEncapsulatedPixelDataFromFragments(d, el, 0, el.fragments!.length); } catch { throw new DicomError("The DICOM file is damaged and could not be read."); }
    raw = decodeRle(frame, rows * columns, (bitsAllocated / 8) as 1 | 2);
  } else raw = bytes.slice(el.dataOffset, el.dataOffset + length);
  const pixels = bitsAllocated === 8 ? raw : signed ? new Int16Array(raw.buffer) : new Uint16Array(raw.buffer);
  const isoDay = (v: string) => (/^\d{8}$/.test(v) && !Number.isNaN(Date.parse(`${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6)}`)) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6)}` : undefined);
  const day = text("x00080020"), spacing = text("x00280030").split("\\").map(Number);
  const studyDate = isoDay(day);
  const width = num(d.string("x00281051"));
  return {
    pixels,
    meta: {
      ...uids, sopClassUid: text("x00080016"), patientBirthDate: isoDay(text("x00100030")), patientId: text("x00100020"), modality: text("x00080060").toUpperCase(), bodyPart: text("x00180015"), description: text("x00081030") || text("x0008103e"), accessionNumber: text("x00080050"),
      studyDate, instanceNumber: num(d.string("x00200013")), sliceLocation: num(d.string("x00201041")), sliceThickness: num(d.string("x00180050")),
      pixelSpacing: spacing.length === 2 && spacing.every((n) => n > 0) ? [spacing[0], spacing[1]] : undefined,
      rows, columns, bitsAllocated, signed, inverted: photometric === "MONOCHROME1",
      slope: num(d.string("x00281053")) || 1, intercept: num(d.string("x00281052")) ?? 0,
      ...(width && width >= 1 ? { windowCenter: num(d.string("x00281050")) ?? 0, windowWidth: width } : {}),
    },
  };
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
