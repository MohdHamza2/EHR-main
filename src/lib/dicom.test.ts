import { inflateSync } from "node:zlib";
import dicomParser from "dicom-parser";
import { describe, expect, it, vi } from "vitest";
import { CT_WINDOWS, defaultWindow, DicomError, isDicom, decodeRle, jpegHeader, openDicom, readDicom, RLE, widerWindow, windowImage } from "./dicom";
import { flatJpeg, losslessJpeg, phantomSlice, phantomStudy, writeDicom } from "./dicom-fixture";
import { imageType } from "./image";
import { greyPng } from "./png";

const base = { patientId: "SH0000000001", studyUid: "2.25.100", sopUid: "2.25.100.1.1", rows: 2, columns: 3 };
/** The packed frame of a synthetic file: it is the last item before the 8-byte closing delimiter, and its 4-byte length sits before it. */
const readFrame = (file: Uint8Array) => {
  const tag = [0xfe, 0xff, 0x00, 0xe0];
  let at = -1;
  for (let i = file.length - 12; i > 0; i--) if (tag.every((b, k) => file[i + k] === b)) { at = i; break; }
  const length = new DataView(file.buffer, file.byteOffset).getUint32(at + 4, true);
  let frame = file.slice(at + 8, at + 8 + length);
  if (frame[frame.length - 1] === 0 && frame[frame.length - 3] === 0xff && frame[frame.length - 2] === 0xd9) frame = frame.slice(0, -1); // the padding byte of an odd-length stream
  return frame;
};
/** Where a two-byte marker first stands in a stream, and the stream with bytes put in, or taken out, at a place. */
const markerAt = (f: Uint8Array, m: number) => f.findIndex((b, i) => b === 0xff && f[i + 1] === m);
const splice = (f: Uint8Array, at: number, remove: number, add: number[] = []) => Uint8Array.from([...f.slice(0, at), ...add, ...f.slice(at + remove)]);

describe("reading a DICOM file", () => {
  it("reads the identifiers, geometry and values of an uncompressed image", () => {
    const file = writeDicom({ ...base, pixels: new Int16Array([-1000, -500, 0, 40, 400, 3000]), signed: true, modality: "ct", bodyPart: "CHEST", studyDate: "20260115", accession: "ACC7", instanceNumber: 4, windowCenter: 40, windowWidth: 400, description: "Phantom" });
    expect(isDicom(file)).toBe(true);
    const { meta, pixels } = readDicom(file);
    expect(meta).toMatchObject({ patientId: "SH0000000001", studyInstanceUid: "2.25.100", seriesUid: "2.25.100.1", sopInstanceUid: "2.25.100.1.1", modality: "CT", bodyPart: "CHEST", description: "Phantom", accessionNumber: "ACC7", studyDate: "2026-01-15", instanceNumber: 4, rows: 2, columns: 3, bitsAllocated: 16, signed: true, inverted: false, slope: 1, intercept: 0, windowCenter: 40, windowWidth: 400, pixelSpacing: [0.7, 0.7] });
    expect(pixels).toBeInstanceOf(Int16Array);
    expect([...pixels]).toEqual([-1000, -500, 0, 40, 400, 3000]);
  });

  it("reads unsigned values and the rescale that turns them into Hounsfield units", () => {
    const { meta, pixels } = readDicom(writeDicom({ ...base, pixels: new Uint16Array([0, 1024, 1064, 4000, 0, 0]), intercept: -1024 }));
    expect(pixels).toBeInstanceOf(Uint16Array);
    expect([meta.signed, meta.intercept, meta.windowWidth]).toEqual([false, -1024, undefined]);
    expect(defaultWindow(pixels, meta)).toEqual({ center: (-1024 + 2976) / 2, width: 4000 });
  });

  it("unpacks an RLE Lossless file to exactly the values of the unpacked one", () => {
    // long runs, single values, a run of two and negative values, so both kinds of packed run and both bytes are used
    const px = Int16Array.from({ length: 40 * 30 }, (_, i) => (i < 500 ? -1000 : i % 7 === 0 ? i : i % 7 === 1 ? i - 1 : 300 + (i % 5)));
    const plain = readDicom(writeDicom({ ...base, rows: 30, columns: 40, signed: true, pixels: px }));
    const packedFile = writeDicom({ ...base, rows: 30, columns: 40, signed: true, pixels: px, transferSyntax: RLE });
    const packed = readDicom(packedFile);
    expect(packedFile.length).toBeLessThan(writeDicom({ ...base, rows: 30, columns: 40, signed: true, pixels: px }).length); // it really was packed
    expect(Array.from(packed.pixels)).toEqual(Array.from(px));
    expect(packed.meta).toEqual(plain.meta);
  });

  it("refuses a damaged RLE frame instead of reading or writing past the image", () => {
    const frame = (segments: number, first: number, ...body: number[]) => { const b = new Uint8Array(64 + body.length); new DataView(b.buffer).setUint32(0, segments, true); new DataView(b.buffer).setUint32(4, first, true); b.set(body, 64); return b; };
    expect(Array.from(decodeRle(frame(1, 64, 0xfd, 7, 1, 8, 9), 6, 1))).toEqual([7, 7, 7, 7, 8, 9]); // a run of four, then two copied
    expect(() => decodeRle(frame(1, 64, 0xfd, 7), 3, 1)).toThrow(DicomError); // the run is longer than the image
    expect(() => decodeRle(frame(1, 64, 0xfd, 7), 9, 1)).toThrow(DicomError); // the data ends before the image is full
    expect(() => decodeRle(frame(1, 64, 5, 1, 2), 6, 1)).toThrow(DicomError); // says six bytes follow, two do
    expect(() => decodeRle(frame(1, 9999, 0), 1, 1)).toThrow(DicomError); // a segment that starts outside the frame
    expect(() => decodeRle(frame(2, 64, 0, 1), 1, 1)).toThrow(DicomError); // two segments where one is expected
    expect(() => decodeRle(new Uint8Array(10), 1, 1)).toThrow(DicomError);
    // 16-bit values, written by hand from the standard and not by this project's own packer: the high bytes come first, then the low bytes
    const two = new Uint8Array(64 + 6), v = new DataView(two.buffer);
    v.setUint32(0, 2, true); v.setUint32(4, 64, true); v.setUint32(8, 67, true);
    two.set([1, 0x01, 0x03, /* low bytes */ 1, 0x02, 0x04], 64);
    expect(Array.from(new Uint16Array(decodeRle(two, 2, 2).buffer))).toEqual([0x0102, 0x0304]);
  });

  it("refuses what it cannot show faithfully, and says why", () => {
    const px = new Uint16Array(6);
    expect(() => readDicom(new Uint8Array(400))).toThrow("not a DICOM file");
    expect(() => readDicom(writeDicom({ ...base, pixels: px, transferSyntax: "1.2.840.10008.1.2.4.90" }))).toThrow(/compressed with JPEG 2000/);
    expect(() => readDicom(writeDicom({ ...base, pixels: px, transferSyntax: "1.2.840.10008.1.2.4.80" }))).toThrow(/compressed with JPEG-LS/);
    expect(() => readDicom(writeDicom({ ...base, pixels: px, transferSyntax: "1.2.840.10008.1.2.4.201" }))).toThrow(/compressed in a form this viewer does not read/);
    expect(() => readDicom(writeDicom({ ...base, pixels: px, samplesPerPixel: 3 }))).toThrow(/colours in a way this viewer does not read \(MONOCHROME2, 3 values a pixel\)/);
    expect(() => readDicom(writeDicom({ ...base, pixels: new Uint8Array(6), photometric: "PALETTE COLOR" }))).toThrow(/palette/);
    expect(() => readDicom(writeDicom({ ...base, pixels: new Uint8Array(18), samplesPerPixel: 3, photometric: "YBR_FULL_422" }))).toThrow(/colours in a way/);
    expect(() => readDicom(writeDicom({ ...base, pixels: new Uint16Array(18), samplesPerPixel: 3, photometric: "RGB" }))).toThrow(/16 bits per value/);
    // a "deflated" file is refused before anything is unpacked: a small upload could otherwise expand to gigabytes
    expect(() => readDicom(writeDicom({ ...base, pixels: px, transferSyntax: "1.2.840.10008.1.2.1.99" }))).toThrow(/compressed/);
    expect(() => readDicom(writeDicom({ ...base, rows: 9, pixels: px }))).toThrow(/no complete image/);
    expect(() => readDicom(writeDicom({ ...base, sopUid: "not-a-uid", pixels: px }))).toThrow(DicomError);
    expect(() => readDicom(writeDicom({ ...base, pixels: px }).slice(0, 200))).toThrow(DicomError);
    expect(imageType(writeDicom({ ...base, pixels: px }))).toBeNull(); // a DICOM file is never mistaken for a picture
  });
});

describe("colour", () => {
  // red, green, blue, white, black, a mid grey: 3 across, 2 down
  const rgb = Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 90, 90, 90]);
  const colour = { ...base, samplesPerPixel: 3, photometric: "RGB" };

  it("unpacks colour RLE to exactly the colours of the unpacked file", () => {
    // runs and single values in each of the three colours, so a segment put in the wrong place would show
    const px = Uint8Array.from({ length: 30 * 40 * 3 }, (_, i) => (i < 900 ? [200, 10, 60][i % 3] : (i * 53 + (i % 3) * 91) % 256));
    const big = { ...colour, rows: 30, columns: 40, pixels: px };
    const packed = readDicom(writeDicom({ ...big, transferSyntax: RLE }));
    expect(Array.from(packed.pixels)).toEqual(Array.from(px));
    expect(packed.meta).toEqual(readDicom(writeDicom({ ...big, planar: 0 })).meta);
    expect(readDicom(writeDicom({ ...big, photometric: "YBR_FULL", transferSyntax: RLE })).pixels).toEqual(readDicom(writeDicom({ ...big, photometric: "YBR_FULL", planar: 0 })).pixels);
    // a greyscale frame's header (one or two segments) does not pass for a colour one, nor the other way round
    const grey = readFrame(writeDicom({ ...base, rows: 30, columns: 40, pixels: new Uint16Array(1200), transferSyntax: RLE }));
    expect(() => decodeRle(grey, 1200, 3)).toThrow(DicomError);
    expect(() => decodeRle(readFrame(writeDicom({ ...big, transferSyntax: RLE })), 1200, 2)).toThrow(DicomError);
  });

  it("reads red, green and blue for each pixel, and says the image is colour and exact", () => {
    const { meta, pixels } = readDicom(writeDicom({ ...colour, pixels: rgb, planar: 0 }));
    expect([meta.colour, meta.lossy, meta.signed, meta.bitsAllocated]).toEqual([true, false, false, 8]);
    expect(pixels).toBeInstanceOf(Uint8Array);
    expect([...pixels]).toEqual([...rgb]);
    expect(readDicom(writeDicom({ ...base, pixels: new Uint16Array(6) })).meta).toMatchObject({ colour: false, lossy: false });
  });

  it("puts the channels back in turn when the file holds all the reds, then the greens, then the blues", () => {
    const planes = Uint8Array.from([0, 1, 2].flatMap((c) => [0, 1, 2, 3, 4, 5].map((i) => rgb[i * 3 + c])));
    expect([...readDicom(writeDicom({ ...colour, pixels: planes, planar: 1 })).pixels]).toEqual([...rgb]);
    expect([...readDicom(writeDicom({ ...colour, pixels: planes, planar: 0 })).pixels]).toEqual([...planes]); // and only then
  });

  it("turns YBR_FULL into red, green, blue by the DICOM equations", () => {
    // the same six colours as luminance and two colour differences (PS3.3 C.7.6.3.1.2), rounded
    const ybr = Uint8Array.from([76, 85, 255, 150, 44, 21, 29, 255, 107, 255, 128, 128, 0, 128, 128, 90, 128, 128]);
    const back = [...readDicom(writeDicom({ ...colour, photometric: "YBR_FULL", pixels: ybr })).pixels];
    expect(back.length).toBe(18);
    back.forEach((v, i) => expect(Math.abs(v - rgb[i])).toBeLessThanOrEqual(2));
    expect(back.slice(9)).toEqual([255, 255, 255, 0, 0, 0, 90, 90, 90]); // greys are exact: no colour difference to round
  });

  it("marks an image that was lossy at an earlier step, even when it is stored unpacked now", () => {
    expect(readDicom(writeDicom({ ...colour, pixels: rgb, lossy: true })).meta.lossy).toBe(true);
    expect(readDicom(writeDicom({ ...base, pixels: new Uint16Array(6), lossy: true })).meta.lossy).toBe(true);
  });

  it("writes a colour picture as a truecolour PNG", () => {
    const png = greyPng(rgb, 3, 2, 3);
    expect(imageType(png)).toBe("image/png");
    expect(png[25]).toBe(2); // colour type: truecolour
    const rows = inflateSync(png.subarray(png.indexOf("IDAT") + 4, png.indexOf("IEND") - 8));
    expect([...rows]).toEqual([0, ...rgb.subarray(0, 9), 0, ...rgb.subarray(9)]);
    expect(() => greyPng(rgb, 3, 2)).toThrow(/size/);
  });
});

describe("JPEG Lossless", () => {
  const lossless = "1.2.840.10008.1.2.4.70";
  // long flat runs, steps, single values, the two ends of the range and sign changes
  const values = (n: number, lo: number, hi: number) => Array.from({ length: n }, (_, i) => (i < 40 ? lo : i % 11 === 0 ? hi : i % 7 === 0 ? lo : Math.round(lo + ((hi - lo) * ((i * 37) % 101)) / 100)));

  it("gives back exactly the stored values: 16-bit signed, 16-bit unsigned and 8-bit", () => {
    const shape = { ...base, rows: 12, columns: 20, transferSyntax: lossless };
    for (const px of [Int16Array.from(values(240, -32768, 32767)), Uint16Array.from(values(240, 0, 65535)), Uint8Array.from(values(240, 0, 255))]) {
      const plain = readDicom(writeDicom({ ...shape, transferSyntax: undefined, pixels: px, signed: px instanceof Int16Array }));
      const packed = readDicom(writeDicom({ ...shape, pixels: px, signed: px instanceof Int16Array }));
      expect(packed.pixels).toBeInstanceOf(px.constructor);
      expect([...packed.pixels]).toEqual([...px]);
      expect({ ...packed.meta }).toEqual({ ...plain.meta });
      expect(packed.meta.lossy).toBe(false);
    }
    expect([...readDicom(writeDicom({ ...shape, transferSyntax: "1.2.840.10008.1.2.4.57", pixels: Uint8Array.from(values(240, 0, 255)) })).pixels]).toEqual(values(240, 0, 255));
  });

  it("carries the sign up when a signed value is stored in 12 bits", () => {
    const px = Int16Array.from(values(240, -2048, 2047));
    const { pixels } = readDicom(writeDicom({ ...base, rows: 12, columns: 20, transferSyntax: lossless, pixels: px, signed: true, bitsStored: 12 }));
    expect([...pixels]).toEqual([...px]);
    // unsigned: the same 12 bits stay as they are
    const un = Uint16Array.from(values(240, 0, 4095));
    expect([...readDicom(writeDicom({ ...base, rows: 12, columns: 20, transferSyntax: lossless, pixels: un, bitsStored: 12 })).pixels]).toEqual([...un]);
  });

  it("gives back a colour image exactly", () => {
    const rgb = Uint8Array.from(values(5 * 4 * 3, 0, 255));
    const { meta, pixels } = readDicom(writeDicom({ ...base, rows: 4, columns: 5, transferSyntax: lossless, pixels: rgb, samplesPerPixel: 3, photometric: "RGB" }));
    expect([meta.colour, meta.lossy]).toEqual([true, false]);
    expect([...pixels]).toEqual([...rgb]);
  });

  it("refuses a stream that is cut short, damaged, or not the size its header says", () => {
    const px = Int16Array.from(values(240, -1000, 3000));
    const good = writeDicom({ ...base, rows: 12, columns: 20, transferSyntax: lossless, pixels: px, signed: true });
    expect([...readFrame(good).slice(-2)]).toEqual([0xff, 0xd9]); // the helper finds the whole stream
    // the file says 13 rows, the stream 12
    expect(() => readDicom(writeDicom({ ...base, rows: 13, columns: 20, transferSyntax: lossless, pixels: new Int16Array(260), signed: true, frame: readFrame(good) }))).toThrow(/damaged/);
    // a lossless stream in a file that says it is lossy JPEG, and the other way round
    expect(() => readDicom(writeDicom({ ...base, rows: 12, columns: 20, transferSyntax: "1.2.840.10008.1.2.4.50", pixels: new Uint8Array(240), frame: readFrame(good) }))).toThrow(/damaged/);
    expect(() => readDicom(writeDicom({ ...base, rows: 8, columns: 8, transferSyntax: lossless, pixels: new Uint8Array(64), frame: flatJpeg([[7]], 1) }))).toThrow(/damaged/);
    // more bits a value than the file has room for
    expect(() => readDicom(writeDicom({ ...base, rows: 12, columns: 20, transferSyntax: lossless, pixels: new Uint8Array(240), frame: readFrame(good) }))).toThrow(/damaged/);
    // not a JPEG stream at all
    expect(() => readDicom(writeDicom({ ...base, rows: 12, columns: 20, transferSyntax: lossless, pixels: px, signed: true, frame: new Uint8Array(300) }))).toThrow(/damaged/);
    // cut in the middle of the picture, cut just before the end, and with a piece lost from the middle
    const whole = readFrame(good), cut = (frame: Uint8Array) => () => readDicom(writeDicom({ ...base, rows: 12, columns: 20, transferSyntax: lossless, pixels: px, signed: true, frame }));
    expect([...cut(whole)().pixels]).toEqual([...px]);
    expect(cut(whole.slice(0, 120))).toThrow(/damaged/);
    expect(cut(whole.slice(0, whole.length - 4))).toThrow(/damaged/);
    expect(cut(Uint8Array.from([...whole.slice(0, 150), ...whole.slice(170)]))).toThrow(/damaged/);
    // bytes the picture did not need, left before the end marker: the decoder finishes every row and stops short of the end
    expect(cut(splice(whole, whole.length - 2, 0, [1, 2, 3, 4, 5, 6]))).toThrow(/damaged/);
    // the same stream relabelled as a lossy process, which this decoder would unpack all the same
    const sof = markerAt(whole, 0xc3), sos = markerAt(whole, 0xda);
    expect(cut(splice(whole, sof + 1, 1, [0xc1]))).toThrow(/damaged/);
    // a point transform, which is not read here, and a restart interval that does not fit the picture
    expect(cut(splice(whole, sos + 9, 1, [1]))).toThrow(/of a kind this viewer does not read/);
    expect(cut(splice(whole, sos, 0, [0xff, 0xdd, 0, 4, 0, 20]))).toThrow(/of a kind this viewer does not read/);
    expect(cut(splice(whole, sof + 11, 1, [0x22]))).toThrow(/of a kind this viewer does not read/); // values at two resolutions
    expect(cut(splice(whole, sos + 6, 1, [0x10]))).toThrow(/of a kind this viewer does not read/); // a code table that was never given
    expect(cut(splice(whole, sos + 7, 1, [0]))).toThrow(/of a kind this viewer does not read/); // no predictor
    // relabelled as a baseline stream throughout: it passes as one, and only the check of the process refuses it here
    expect(jpegHeader(splice(splice(whole, sof + 1, 1, [0xc0]), sos + 7, 2, [0, 63]))).toMatchObject({ process: 0 });
    expect(cut(splice(splice(whole, sof + 1, 1, [0xc0]), sos + 7, 2, [0, 63]))).toThrow(/damaged/);
    // values the stream's own bit depth cannot hold: 12-bit values in a stream that says 8
    const twelve = losslessJpeg(Uint16Array.from(values(240, 0, 4095)), 12, 20, 1, 12); twelve[markerAt(twelve, 0xc3) + 4] = 8;
    expect(() => readDicom(writeDicom({ ...base, rows: 12, columns: 20, transferSyntax: lossless, pixels: new Uint8Array(240), frame: twelve }))).toThrow(/damaged/);
  });

  const shape = { ...base, rows: 12, columns: 20, transferSyntax: lossless };
  // A stream written out by hand, so that its codes are of three lengths: "0" for size 1, "10" for size 0, "110" for size 2.
  // 9C EF is then 1 0 | 0 1 | 110 01 | 110 11 + filling: differences 0, +1, -2, +3 from 128.
  const byHand = (rows: number, data: number[], restart = 0, table = [1, 1, 1, 1, 0, 2]) => Uint8Array.from([0xff, 0xd8,
    0xff, 0xc3, 0, 11, 8, 0, rows, 0, 4, 1, 1, 0x11, 0,
    0xff, 0xc4, 0, 22, 0, ...table.slice(0, 3), ...Array(13).fill(0), ...table.slice(3),
    ...(restart ? [0xff, 0xdd, 0, 4, 0, restart] : []),
    0xff, 0xda, 0, 8, 1, 1, 0, 1, 0, 0, ...data, 0xff, 0xd9]);
  const small = (rows: number, frame: Uint8Array) => () => [...readDicom(writeDicom({ ...base, rows, columns: 4, transferSyntax: lossless, pixels: new Uint8Array(rows * 4), frame })).pixels];

  it("reads codes of different lengths, and a restart interval of more than one row", () => {
    expect(small(1, byHand(1, [0x9c, 0xef]))()).toEqual([128, 129, 127, 130]);
    // three rows, a restart marker after two: the second row is predicted from the first, the third starts afresh
    expect(small(3, byHand(3, [0x9c, 0xee, 0x73, 0xbf, 0xff, 0xd0, 0x9c, 0xef], 8))()).toEqual([128, 129, 127, 130, 128, 129, 127, 130, 128, 129, 127, 130]);
  });

  it("refuses bits that are no code, a table that cannot be one, and a restart marker that is not where it is due", () => {
    const one = losslessJpeg([5], 1, 1, 1, 8), data = markerAt(one, 0xda) + 10;
    expect(() => readDicom(writeDicom({ ...base, rows: 1, columns: 1, transferSyntax: lossless, pixels: new Uint8Array(1), frame: Uint8Array.from([...one.slice(0, data), 0xf8, 0, 0xff, 0xd9]) }))).toThrow(/damaged and could not be read/);
    // three codes of one bit, where there can be two
    expect(small(1, byHand(1, [0x0f], 0, [3, 0, 0, 0, 0, 1]))).toThrow(/damaged and could not be read/);
    // one spare byte before the restart marker, and no second row after it: the marker must not be read as the row
    const spare = byHand(2, [0x0f, 0x00, 0xff, 0xd0], 4, [1, 1, 1, 0, 1, 2]);
    expect(jpegHeader(spare)).not.toBeNull();
    expect(small(2, spare)).toThrow(/damaged and could not be read/);
  });

  it("does not guess a sign when the file and the stream disagree about the bits stored", () => {
    const px = Int16Array.from(values(240, -2048, 2047)), frame = losslessJpeg(px, 12, 20, 1, 12);
    expect([...readDicom(writeDicom({ ...shape, pixels: px, signed: true, bitsStored: 12, frame })).pixels]).toEqual([...px]);
    expect(() => readDicom(writeDicom({ ...shape, pixels: px, signed: true, bitsStored: 16, frame }))).toThrow(/disagree about how many bits hold a value/);
    // unsigned values have no sign to place, and a full 16-bit stream in a file that stores 12 is read as it is
    const un = Uint16Array.from(values(240, 0, 4095));
    expect([...readDicom(writeDicom({ ...shape, pixels: un, bitsStored: 16, frame: losslessJpeg(un, 12, 20, 1, 12) })).pixels]).toEqual([...un]);
    expect([...readDicom(writeDicom({ ...shape, pixels: px, signed: true, bitsStored: 12, frame: losslessJpeg(px, 12, 20, 1, 16) })).pixels]).toEqual([...px]);
  });

  it("reads ordinary values whose bytes happen to look like the run refused in lossy streams", () => {
    const px = Uint16Array.from([4081, 4082, 36850, 36850, 36850, ...Array(9).fill(36847), ...Array(5).fill(8160)]), frame = losslessJpeg(px, 1, 19, 1, 16);
    const scan = frame.slice(markerAt(frame, 0xda) + 10);
    expect([...scan.slice(1, 5)]).toEqual([0xff, 0, 0, 0xe0]); // the run is there
    expect([...readDicom(writeDicom({ ...base, rows: 1, columns: 19, transferSyntax: lossless, pixels: px, frame })).pixels]).toEqual([...px]);
  });

  it("reads a picture that ends exactly on a byte, down to its last value", () => {
    // the decoder first used for this dropped the last value of such a stream
    for (const [rows, columns] of [[2, 4], [1, 8], [8, 8], [3, 5], [16, 16]]) for (const v of [128, 0, 77]) {
      const flat = new Uint8Array(rows * columns).fill(v);
      expect([...readDicom(writeDicom({ ...base, rows, columns, transferSyntax: lossless, pixels: flat })).pixels]).toEqual([...flat]);
    }
  });

  it("reads each of the seven predictors, at 8, 12 and 16 bits, in greyscale and colour", () => {
    for (let predictor = 1; predictor <= 7; predictor++) {
      for (const [px, precision, signed] of [[Uint8Array.from(values(240, 0, 255)), 8, false], [Int16Array.from(values(240, -2048, 2047)), 12, true], [Uint16Array.from(values(240, 0, 65535)), 16, false], [Int16Array.from(values(240, -32768, 32767)), 16, true]] as const) {
        const frame = losslessJpeg(px, 12, 20, 1, precision, false, predictor);
        expect(jpegHeader(frame)?.scan.predictor).toBe(predictor);
        expect([...readDicom(writeDicom({ ...shape, pixels: px, signed, bitsStored: precision, frame })).pixels]).toEqual([...px]);
      }
      const rgb = Uint8Array.from(values(7 * 6 * 3, 0, 255));
      expect([...readDicom(writeDicom({ ...shape, rows: 6, columns: 7, pixels: rgb, samplesPerPixel: 3, photometric: "RGB", frame: losslessJpeg(rgb, 6, 7, 3, 8, false, predictor) })).pixels]).toEqual([...rgb]);
    }
    // the predictors do differ: a stream written with one and read with another is not the picture
    const px = Uint8Array.from(values(240, 0, 255)), mixed = losslessJpeg(px, 12, 20, 1, 8, false, 4); mixed[markerAt(mixed, 0xda) + 7] = 7;
    const wrong = (() => { try { return [...readDicom(writeDicom({ ...shape, pixels: px, frame: mixed })).pixels]; } catch { return []; } })();
    expect(wrong).not.toEqual([...px]);
  });

  it("starts prediction afresh at each restart marker, in greyscale and colour", () => {
    const px = Int16Array.from(values(240, -1000, 3000));
    for (const predictor of [1, 4, 7]) {
      const rowByRow = losslessJpeg(px, 12, 20, 1, 16, true, predictor); // a restart marker before each row but the first
      expect([markerAt(rowByRow, 0xdd) > 0, rowByRow.filter((b, i) => rowByRow[i - 1] === 0xff && b >= 0xd0 && b <= 0xd7).length]).toEqual([true, 11]);
      expect([...readDicom(writeDicom({ ...shape, pixels: px, signed: true, frame: rowByRow })).pixels]).toEqual([...px]);
    }
    const rgb = Uint8Array.from(values(7 * 6 * 3, 0, 255));
    expect([...readDicom(writeDicom({ ...shape, rows: 6, columns: 7, pixels: rgb, samplesPerPixel: 3, photometric: "RGB", frame: losslessJpeg(rgb, 6, 7, 3, 8, true) })).pixels]).toEqual([...rgb]);
    // a restart marker gone, two out of order, and an interval that is not a whole number of rows
    const good = losslessJpeg(px, 12, 20, 1, 16, true), first = markerAt(good, 0xd0), read = (frame: Uint8Array) => () => readDicom(writeDicom({ ...shape, pixels: px, signed: true, frame }));
    expect(read(splice(good, first, 2))).toThrow(/of a kind this viewer does not read/);
    expect(read(splice(good, first + 1, 1, [0xd3]))).toThrow(/of a kind this viewer does not read/);
    expect(read(splice(good, markerAt(good, 0xdd) + 5, 1, [19]))).toThrow(/of a kind this viewer does not read/);
  });
});

describe("lossy JPEG", () => {
  const baseline = "1.2.840.10008.1.2.4.50";
  const jpeg = { ...base, rows: 16, columns: 16, transferSyntax: baseline, pixels: new Uint8Array(0) };
  const block = (px: ArrayLike<number>, step: number, bx: number, by: number) => [0, 1, 2].slice(0, step).map((c) => px[((by * 8 + 3) * 16 + bx * 8 + 5) * step + c]);

  it("reads a greyscale image, one value a pixel, and marks it lossy", () => {
    const { meta, pixels } = readDicom(writeDicom({ ...jpeg, frame: flatJpeg([[0], [255], [100], [201]], 2) }));
    expect([meta.colour, meta.lossy, meta.bitsAllocated, pixels.length]).toEqual([false, true, 8, 256]);
    expect(pixels).toBeInstanceOf(Uint8Array);
    expect([block(pixels, 1, 0, 0), block(pixels, 1, 1, 0), block(pixels, 1, 0, 1), block(pixels, 1, 1, 1)].flat()).toEqual([0, 255, 100, 201]);
    expect(new Set(pixels.subarray(0, 8)).size).toBe(1); // a block is flat
    expect(readDicom(writeDicom({ ...jpeg, transferSyntax: "1.2.840.10008.1.2.4.51", frame: flatJpeg([[0], [255], [100], [201]], 2) })).pixels[0]).toBe(0);
  });

  // one block of pure red stored as luminance and colour differences, one stored as red, green, blue
  const asYbr = [[76, 85, 255], [76, 85, 255], [76, 85, 255], [76, 85, 255]], red = (v: number[]) => v[0] > 250 && v[1] < 5 && v[2] < 5;
  const first = (frame: Uint8Array, photometric: string) => { const r = readDicom(writeDicom({ ...jpeg, frame, samplesPerPixel: 3, photometric })); expect([r.meta.colour, r.meta.lossy, r.pixels.length]).toEqual([true, true, 768]); return block(r.pixels, 3, 1, 1); };

  it("takes the colour model from the DICOM header when the stream does not say", () => {
    expect(red(first(flatJpeg(asYbr, 2), "YBR_FULL"))).toBe(true);
    expect(red(first(flatJpeg(asYbr, 2), "YBR_FULL_422"))).toBe(true);
    expect(first(flatJpeg(asYbr, 2), "RGB")).toEqual([76, 85, 255]); // stored as it is: no conversion
    expect(first(flatJpeg([[255, 0, 0], [0, 255, 0], [0, 0, 255], [9, 8, 7]], 2), "RGB")).toEqual([9, 8, 7]);
  });

  it("believes the stream's own marker over the header", () => {
    expect(red(first(flatJpeg(asYbr, 2, "JFIF"), "RGB"))).toBe(true);
    expect(red(first(flatJpeg(asYbr, 2, "Adobe, YCbCr"), "RGB"))).toBe(true);
    expect(first(flatJpeg(asYbr, 2, "Adobe, as stored"), "YBR_FULL")).toEqual([76, 85, 255]);
  });

  it("refuses 12-bit lossy JPEG, and a stream that does not match its header or is cut short", () => {
    const grey = flatJpeg([[0], [255], [100], [201]], 2);
    expect(() => readDicom(writeDicom({ ...jpeg, pixels: new Uint16Array(0), frame: grey }))).toThrow(/12-bit lossy JPEG/);
    const twelve = grey.slice(); twelve[twelve.indexOf(0xc0, 2) + 3] = 12; // the frame header's "bits a value"
    expect(jpegHeader(twelve)?.precision).toBe(12);
    expect(() => readDicom(writeDicom({ ...jpeg, frame: twelve }))).toThrow(/12-bit lossy JPEG/);
    expect(() => readDicom(writeDicom({ ...jpeg, rows: 8, frame: grey }))).toThrow(/damaged/); // 16 rows in the stream
    expect(() => readDicom(writeDicom({ ...jpeg, frame: grey, samplesPerPixel: 3, photometric: "RGB" }))).toThrow(/damaged/); // one component, not three
    expect(() => readDicom(writeDicom({ ...jpeg, frame: flatJpeg(asYbr, 2) }))).toThrow(/damaged/); // three, not one
    expect(() => readDicom(writeDicom({ ...jpeg, frame: new Uint8Array(200) }))).toThrow(/damaged/);
    expect(() => readDicom(writeDicom({ ...jpeg, frame: grey.slice(0, grey.length - 6) }))).toThrow(/damaged/);
  });

  it("reads what a JPEG stream says about itself, and nothing from bytes that are not one", () => {
    expect(jpegHeader(flatJpeg(asYbr, 2))).toMatchObject({ process: 0, precision: 8, rows: 16, columns: 16, components: 3, ycc: undefined, subsampled: false });
    expect(jpegHeader(flatJpeg([[1]], 1, "JFIF"))).toMatchObject({ process: 0, precision: 8, rows: 8, columns: 8, components: 1, ycc: true, subsampled: false });
    const unusual = flatJpeg(asYbr, 2, "Adobe, YCbCr"); unusual[11] = 0x58; // "AdobeX": not the marker the decoder knows, so not believed here either
    expect(jpegHeader(unusual)).toMatchObject({ ycc: undefined });
    expect(jpegHeader(flatJpeg(asYbr, 2, "Adobe, as stored"))?.ycc).toBe(false);
    expect(jpegHeader(new Uint8Array(0))).toBeNull();
    expect(jpegHeader(Uint8Array.from([0xff, 0xd8, 0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0]))).toBeNull(); // picture data with no frame header before it
    expect(jpegHeader(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff, 1, 2]))).toBeNull(); // a segment longer than the bytes
    expect(jpegHeader(Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0, 4, 8, 0]))).toBeNull(); // a frame header too short to hold a size
  });

  const grey4 = () => flatJpeg([[10], [200], [50], [90]], 2);
  const refused = (frame: Uint8Array, shape: object = {}) => { expect(jpegHeader(frame)).toBeNull(); expect(() => readDicom(writeDicom({ ...jpeg, frame, ...shape }))).toThrow(/damaged, or is of a kind this viewer does not read/); };

  it("refuses, before anything is decoded, a stream built to keep the server busy", () => {
    const good = grey4();
    expect(jpegHeader(good)).not.toBeNull();
    refused(splice(good, 2, 0, Array.from({ length: 2000 }, () => [0xff, 0xc4, 0, 2]).flat())); // thousands of empty table segments
    refused(splice(good, 2, 0, Array.from({ length: 70 }, () => [0xff, 0xfe, 0, 3, 65]).flat())); // more segments than any real file has
    expect(jpegHeader(splice(good, 2, 0, Array.from({ length: 20 }, () => [0xff, 0xfe, 0, 3, 65]).flat()))).not.toBeNull(); // a few comments are fine
    const sof = markerAt(good, 0xc0), sos = markerAt(good, 0xda);
    refused(splice(good, sof, 0, [...good.slice(sof, sof + 13)])); // a second frame header
    refused(splice(good, sos, 0, Array.from({ length: 50 }, () => [0xff, 0xda, 0, 6, 0, 0, 63, 0]).flat())); // scans that carry nothing
    refused(splice(good, sos + 10, 0, [0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0])); // a second scan after the first
    refused(splice(good, 2, 0, [0xff, 0xc4, (2 + 17 + 4080) >> 8, (2 + 17 + 4080) & 255, 0, ...Array(16).fill(255), ...Array(4080).fill(0)])); // a table of 4080 values, all of them there
    refused(splice(good, 2, 0, [0xff, 0xdb, 0, 3, 0])); // a quantisation table one byte long
    refused(splice(good, 2, 0, [0xff, 0xf0, 0, 2])); // a marker that has no place in a picture
    refused(splice(good, sof + 1, 1, [0xc2])); // progressive
  });

  it("refuses a picture that is only partly there", () => {
    const wide = { rows: 8, columns: 32 };
    const whole = flatJpeg([[10], [200], [50], [90]], 4, undefined, 2);
    expect([0, 8, 16, 24].map((x) => readDicom(writeDicom({ ...jpeg, ...wide, frame: whole })).pixels[x])).toEqual([10, 200, 50, 90]);
    const rst = markerAt(whole, 0xd0);
    refused(Uint8Array.from([...whole.slice(0, rst), 0xff, 0xd9]), wide); // ends at a restart marker: half the picture
    refused(splice(whole, rst, 2), wide); // the restart marker itself is gone
    refused(splice(whole, rst + 1, 1, [0xd1]), wide); // restart markers out of order
    refused(Uint8Array.from([...grey4().slice(0, markerAt(grey4(), 0xda)), 0xff, 0xd9])); // tables and a frame header, no picture
    const three = flatJpeg(asYbr, 2), sos = markerAt(three, 0xda);
    expect(jpegHeader(splice(three, sos, 12, [0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0]))).toBeNull(); // a scan that carries one of three components
    expect(jpegHeader(Uint8Array.from([...grey4(), 0xff]))).not.toBeNull(); // one padding byte, as DICOM adds to an odd length
    expect(jpegHeader(Uint8Array.from([...grey4(), 0, 0, 0]))).not.toBeNull(); // or zeros
    refused(Uint8Array.from([...grey4(), 1, 2]));
    // built on purpose: where the restart marker is due, bytes this decoder takes for a damaged segment, so that it skips the marker and leaves half the picture blank
    const sixteen = flatJpeg(Array.from({ length: 16 }, () => [200]), 4, undefined, 8), due = markerAt(sixteen, 0xd0);
    expect(readDicom(writeDicom({ ...jpeg, rows: 32, columns: 32, frame: sixteen })).pixels[31 * 32 + 31]).toBe(200);
    refused(Uint8Array.from([...sixteen.slice(0, due), 0xff, 0, 0, 0xe0, 0, 4, 0xff, 0xd0, 0xff, 0xd9]), { rows: 32, columns: 32 });
    // two components under one number: the decoder would read one of them twice
    const twice = three.slice(); twice[markerAt(three, 0xc0) + 13] = 1; twice[sos + 7] = 1;
    expect(jpegHeader(twice)).toBeNull();
    refused(grey4().slice(0, -2)); // no end marker
  });

  it("reads a stream with restart markers, also when the last interval is a short one", () => {
    const three = flatJpeg([[10], [200], [50]], 3, undefined, 2); // two blocks, a restart marker, one block
    expect(markerAt(three, 0xd0)).toBeGreaterThan(0);
    expect([0, 8, 16].map((x) => readDicom(writeDicom({ ...jpeg, rows: 8, columns: 24, frame: three })).pixels[x])).toEqual([10, 200, 50]);
    // the same with a sampling factor on its one component, which means nothing but which some writers put there
    const factor = splice(three, markerAt(three, 0xc0) + 11, 1, [0x22]);
    expect([0, 8, 16].map((x) => readDicom(writeDicom({ ...jpeg, rows: 8, columns: 24, frame: factor })).pixels[x])).toEqual([10, 200, 50]);
    const colour = readDicom(writeDicom({ ...jpeg, frame: flatJpeg([[255, 0, 0], [0, 255, 0], [0, 0, 255], [9, 8, 7]], 2, undefined, 1), samplesPerPixel: 3, photometric: "RGB" }));
    expect([block(colour.pixels, 3, 0, 0), block(colour.pixels, 3, 1, 0), block(colour.pixels, 3, 0, 1), block(colour.pixels, 3, 1, 1)]).toEqual([[255, 0, 0], [0, 255, 0], [0, 0, 255], [9, 8, 7]]);
  });

  it("refuses colours whose two labels cannot both be right", () => {
    // the first component at twice the resolution of the other two: how luminance and colour are stored, under a header that says red, green, blue
    const plain = flatJpeg(asYbr, 2), sampled = splice(plain, markerAt(plain, 0xc0) + 11, 1, [0x22]);
    expect(jpegHeader(sampled)).toMatchObject({ subsampled: true, ycc: undefined });
    expect(() => readDicom(writeDicom({ ...jpeg, frame: sampled, samplesPerPixel: 3, photometric: "RGB" }))).toThrow(/laid out as luminance and colour/);
    // a JFIF marker says one thing and an Adobe marker the other
    const jfif = flatJpeg(asYbr, 2, "JFIF"), adobe = flatJpeg(asYbr, 2, "Adobe, as stored");
    refused(splice(jfif, 20, 0, [...adobe.slice(2, 18)]), { samplesPerPixel: 3, photometric: "YBR_FULL" });
    expect(jpegHeader(splice(jfif, 20, 0, [...flatJpeg(asYbr, 2, "Adobe, YCbCr").slice(2, 18)]))?.ycc).toBe(true); // two that agree
    const fourColour = adobe.slice(); fourColour[17] = 2;
    refused(fourColour, { samplesPerPixel: 3, photometric: "YBR_FULL" });
    const shifted = plain.slice(); shifted[markerAt(plain, 0xda) + 11] = 1; // a point transform
    refused(shifted, { samplesPerPixel: 3, photometric: "YBR_FULL" });
  });
});

describe("a clip: several frames in one file", () => {
  // three frames of 2 rows by 3 columns, each with values of its own
  const clip = { ...base, frames: 3 };
  const grey = Uint16Array.from({ length: 18 }, (_, i) => 1000 * (Math.floor(i / 6) + 1) + (i % 6));
  const still = grey.subarray(0, 6);
  const lossless = "1.2.840.10008.1.2.4.70";
  /** What the reader says when it cannot tell which bytes are which frame, and when a file holds more than it states: not what a decoder says of a picture it could not unpack. */
  const apart = /frames of this DICOM file could not be told apart/, more = /holds more pictures than it says/;

  it("hands out each frame of an unpacked clip, and says how many there are", () => {
    const file = writeDicom({ ...clip, pixels: grey });
    for (const k of [0, 1, 2]) {
      const { meta, pixels } = readDicom(file, k);
      expect(meta.frames).toBe(3);
      expect(Array.from(pixels)).toEqual(Array.from(grey.subarray(k * 6, k * 6 + 6)));
    }
    expect(readDicom(file).pixels).toEqual(readDicom(file, 0).pixels); // asked for none, it gives the first
    expect(readDicom(writeDicom({ ...base, pixels: still })).meta.frames).toBe(1);
    expect(readDicom(writeDicom({ ...base, pixels: still, framesText: "1" })).meta.frames).toBe(1);
    expect(readDicom(writeDicom({ ...clip, pixels: grey, framesText: "+3" }), 2).meta.frames).toBe(3); // a whole number may carry its sign
  });

  it("opens a file once and reads every frame from that one reading", () => {
    const parse = vi.spyOn(dicomParser, "parseDicom");
    try {
      const packed = writeDicom({ ...clip, pixels: grey, transferSyntax: lossless, splitFrames: true, offsetTable: true });
      const file = openDicom(packed);
      expect([0, 1, 2].map((k) => Array.from(file.frame(k)))).toEqual([0, 1, 2].map((k) => Array.from(grey.subarray(k * 6, k * 6 + 6))));
      expect(file.meta.frames).toBe(3);
      expect(parse).toHaveBeenCalledTimes(1);
      expect(() => file.frame(3)).toThrow("no frame 4: it holds 3");
      // reading a frame gives fresh values each time: what a caller does to them does not reach the file or the next reading
      file.frame(1).fill(7);
      expect(Array.from(file.frame(1))).toEqual(Array.from(grey.subarray(6, 12)));
      expect(packed).toEqual(writeDicom({ ...clip, pixels: grey, transferSyntax: lossless, splitFrames: true, offsetTable: true }));
    } finally { parse.mockRestore(); }
  });

  it("reads each frame of a colour clip, also when the colours are stored one after another", () => {
    const two = Uint8Array.from({ length: 36 }, (_, i) => (i * 53) % 256), planes = new Uint8Array(36);
    for (let k = 0; k < 2; k++) for (let i = 0; i < 6; i++) for (let c = 0; c < 3; c++) planes[k * 18 + c * 6 + i] = two[k * 18 + i * 3 + c];
    const colour = { ...base, frames: 2, samplesPerPixel: 3, photometric: "RGB" };
    for (const file of [writeDicom({ ...colour, pixels: two, planar: 0 }), writeDicom({ ...colour, pixels: planes, planar: 1 }), writeDicom({ ...colour, pixels: two, transferSyntax: RLE })]) {
      for (const k of [0, 1]) expect(Array.from(readDicom(file, k).pixels)).toEqual(Array.from(two.subarray(k * 18, k * 18 + 18)));
    }
  });

  it("claims one speed for a clip only when the file states one for all its frames", () => {
    const speed = (extra: object) => readDicom(writeDicom({ ...clip, pixels: grey, ...extra })).meta.frameTime;
    expect(speed({ frameTime: 40 })).toBe(40);
    expect(readDicom(writeDicom({ ...clip, pixels: grey, frameTime: 40 }), 2).meta.frameTime).toBe(40);
    expect(speed({ frameTime: 33.333, cineRate: 10 })).toBe(33.333); // the recorded time, whatever rate is suggested for display
    expect(speed({ frameTime: 40, orderedBy: [0x00181063] })).toBe(40); // the file says its frames follow that time
    expect(speed({ frameTime: 40, orderedBy: [0x00540010, 0x00181063] })).toBe(40);
    // a rate for display is not a recorded speed; a time for each frame is not one speed; frames ordered by something else are not a film
    expect(speed({ cineRate: 25 })).toBeUndefined();
    expect(speed({ frameTime: 40, frameTimeVector: "0\\20\\200" })).toBeUndefined();
    expect(speed({ frameTimeVector: "0\\20\\200", cineRate: 25 })).toBeUndefined();
    expect(speed({ frameTime: 40, orderedBy: [0x00181065] })).toBeUndefined();
    expect(speed({ frameTime: 40, orderedBy: [0x00540010] })).toBeUndefined();
    for (const unstated of [{}, { frameTime: 0 }, { frameTime: 60_000 }, { frameTime: 0.2 }]) expect(speed(unstated)).toBeUndefined();
    expect(readDicom(writeDicom({ ...base, pixels: still, frameTime: 40 })).meta.frameTime).toBeUndefined(); // one picture has no speed
  });

  it("unpacks each frame of a packed clip to exactly the values of the unpacked one", () => {
    const px = Int16Array.from({ length: 3 * 30 * 40 }, (_, i) => ((i * 37) % 3000) - 1000 + Math.floor(i / 1200) * 7);
    const big = { ...base, rows: 30, columns: 40, signed: true, frames: 3, pixels: px }, plain = writeDicom(big);
    const packed = {
      "RLE, a fragment for each frame": writeDicom({ ...big, transferSyntax: RLE }),
      "RLE with its table": writeDicom({ ...big, transferSyntax: RLE, offsetTable: true }),
      "JPEG Lossless, a fragment for each frame": writeDicom({ ...big, transferSyntax: lossless }),
      "frames in two fragments, found by the table": writeDicom({ ...big, transferSyntax: lossless, splitFrames: true, offsetTable: true }),
      "frames in two fragments, found by where each picture ends": writeDicom({ ...big, transferSyntax: lossless, splitFrames: true }),
    };
    for (const [how, file] of Object.entries(packed)) for (const k of [0, 1, 2]) {
      const got = readDicom(file, k);
      expect(Array.from(got.pixels), `${how}, frame ${k + 1}`).toEqual(Array.from(px.subarray(k * 1200, (k + 1) * 1200)));
      expect(got.meta, how).toEqual(readDicom(plain, k).meta);
    }
    // one picture in several fragments is still one picture
    const one = { ...base, rows: 30, columns: 40, signed: true, pixels: px.subarray(0, 1200), transferSyntax: lossless };
    expect(readDicom(writeDicom({ ...one, splitFrames: true })).pixels).toEqual(readDicom(writeDicom(one)).pixels);
  });

  it("reads each frame of a lossy JPEG clip, and refuses only the frame that is damaged", () => {
    const a = flatJpeg([[0], [255], [100], [201]], 2), b = flatJpeg([[40], [41], [42], [43]], 2);
    const jpeg = { ...base, rows: 16, columns: 16, transferSyntax: "1.2.840.10008.1.2.4.50", pixels: new Uint8Array(0), frames: 2 };
    const file = writeDicom({ ...jpeg, packedFrames: [a, b] });
    expect([readDicom(file, 0).pixels[0], readDicom(file, 1).pixels[0], readDicom(file, 1).meta.lossy, readDicom(file, 1).meta.frames]).toEqual([0, 40, true, 2]);
    const cut = writeDicom({ ...jpeg, packedFrames: [a, b.slice(0, -2)] }); // the second picture has lost its end
    expect(readDicom(cut, 0).pixels[0]).toBe(0);
    expect(() => readDicom(cut, 1)).toThrow(DicomError);
    // a frame of another size than the header says is not stretched to fit
    expect(() => readDicom(writeDicom({ ...jpeg, packedFrames: [a, flatJpeg([[9]], 1)] }), 1)).toThrow(DicomError);
  });

  it("refuses a frame that is not there, and a file that holds more or fewer pictures than it says", () => {
    const file = writeDicom({ ...clip, pixels: grey });
    expect(() => readDicom(file, 3)).toThrow("no frame 4: it holds 3");
    for (const k of [-1, 1.5, NaN, Infinity]) expect(() => readDicom(file, k)).toThrow(/has no frame/);
    expect(() => readDicom(writeDicom({ ...base, pixels: still }), 1)).toThrow("no frame 2: it holds 1");
    expect(() => readDicom(writeDicom({ ...clip, pixels: grey, framesText: "4" }))).toThrow(/no complete image/); // four frames claimed, three stored
    // A count that is missing, zero or not a number was always read as one picture, and a still that carries one is still read
    for (const framesText of ["0", "x", "2.5"]) expect(readDicom(writeDicom({ ...base, pixels: still, framesText })).meta.frames, framesText).toBe(1);
    // but three pictures under such a count, under no count, or under a smaller one, are not shown as fewer
    for (const framesText of ["0", "-2", "2.5", "x", "3\\3", "1", "2"]) expect(() => readDicom(writeDicom({ ...clip, pixels: grey, framesText })), framesText).toThrow(more);
    expect(() => readDicom(writeDicom({ ...base, pixels: grey }))).toThrow(more);
    // one byte that pads the data to an even length is not a picture, in a still or in a clip
    expect(readDicom(writeDicom({ ...base, rows: 1, columns: 3, pixels: Uint8Array.from([1, 2, 3]) })).pixels.length).toBe(3);
    expect(readDicom(writeDicom({ ...base, rows: 1, columns: 1, frames: 3, pixels: Uint8Array.from([1, 2, 3]) }), 2).pixels[0]).toBe(3);
    // a single picture may be padded further, as some writers do, short of a whole second picture; a clip may not
    expect(Array.from(readDicom(writeDicom({ ...base, pixels: Uint16Array.from([...still, 0, 0]) })).pixels)).toEqual(Array.from(still));
    expect(() => readDicom(writeDicom({ ...base, pixels: grey.subarray(0, 12) }))).toThrow(more);
    expect(() => readDicom(writeDicom({ ...clip, pixels: Uint16Array.from([...grey, 0]) }))).toThrow(more);
    // more frames than are read from one file, whatever the file then holds
    for (const framesText of ["2001", "9999999", "99999999999999999999"]) expect(() => readDicom(writeDicom({ ...clip, pixels: grey, framesText })), framesText).toThrow(/reads up to 2000 in one file/);
    const most = writeDicom({ ...base, rows: 1, columns: 1, frames: 2000, pixels: Uint8Array.from({ length: 2000 }, (_, i) => i % 251) });
    expect([readDicom(most, 1999).meta.frames, readDicom(most, 1999).pixels[0]]).toEqual([2000, 1999 % 251]);
  });

  it("refuses a packed clip whose fragments cannot be told apart into its frames", () => {
    const packed = { ...clip, pixels: grey, transferSyntax: lossless };
    expect(() => readDicom(writeDicom({ ...packed, framesText: "4" }))).toThrow(apart); // fewer fragments than frames
    expect(() => readDicom(writeDicom({ ...packed, framesText: "2" }))).toThrow(apart); // three pictures for two frames
    expect(() => readDicom(writeDicom({ ...packed, splitFrames: true, offsetTable: true, framesText: "2" }))).toThrow(apart); // a table of three for two frames
    // In RLE a fragment is a frame, always. The first frame of this clip happens to end on the bytes that end a JPEG picture, and is not taken for one.
    const rle = { ...clip, pixels: Uint8Array.from([9, 50, 90, 130, 255, 217, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]), transferSyntax: RLE };
    expect(readDicom(writeDicom(rle), 1).pixels[0]).toBe(1);
    expect(() => readDicom(writeDicom({ ...rle, framesText: "2" }), 1)).toThrow(more);
    expect(() => readDicom(writeDicom({ ...rle, framesText: "1" }))).toThrow(more);
    expect(() => readDicom(writeDicom({ ...rle, framesText: "4" }))).toThrow(apart);
    // fragments under a syntax that says the data is not packed: their headers are not read as pixels
    expect(() => readDicom(writeDicom({ ...clip, pixels: grey, packedFrames: [0, 1, 2].map((k) => new Uint8Array(grey.slice(k * 6, k * 6 + 6).buffer)) }))).toThrow(/no complete image/);

    // six fragments, two to a frame, and a table that says where each frame starts
    const file = writeDicom({ ...packed, splitFrames: true, offsetTable: true });
    const table = file.findIndex((x, i) => x === 0xe0 && file[i + 1] === 0x7f && file[i + 2] === 0x10 && file[i + 3] === 0 && file[i + 4] === 0x4f) + 20;
    const view = new DataView(file.buffer, file.byteOffset), offsets: number[] = [];
    for (let p = table + 12; view.getUint16(p + 2, true) === 0xe000; p += 8 + view.getUint32(p + 4, true)) offsets.push(p - table - 12);
    expect([offsets.length, [0, 1, 2].map((n) => view.getUint32(table + 4 * n, true))]).toEqual([6, [0, offsets[2], offsets[4]]]); // the table is where this test thinks it is
    const withTable = (entries: number[]) => { const f = file.slice(), v = new DataView(f.buffer); entries.forEach((o, n) => v.setUint32(table + 4 * n, o, true)); return f; };
    expect(readDicom(withTable([0, offsets[2], offsets[4]]), 2).pixels).toEqual(readDicom(writeDicom({ ...clip, pixels: grey }), 2).pixels);
    expect(() => readDicom(withTable([0, offsets[2] + 2, offsets[4]]), 0)).toThrow(apart); // into the middle of a fragment
    expect(() => readDicom(withTable([0, offsets[4], offsets[2]]), 0)).toThrow(apart); // frames out of order
    expect(() => readDicom(withTable([0, offsets[2], offsets[2]]), 0)).toThrow(apart); // two frames at one place
    // a table that starts at the second frame would show that frame as the first
    expect(() => readDicom(withTable([offsets[2], offsets[4], offsets[5]]), 0)).toThrow(apart);
  });

  it("refuses an enhanced file, whose values are described frame by frame, also when that description has been stripped from it", () => {
    const enhanced = /enhanced DICOM file/;
    expect(() => readDicom(writeDicom({ ...clip, pixels: grey, enhanced: "shared" }))).toThrow(enhanced);
    expect(() => readDicom(writeDicom({ ...clip, pixels: grey, enhanced: "each" }))).toThrow(enhanced);
    expect(() => readDicom(writeDicom({ ...base, pixels: still, enhanced: "shared" }))).toThrow(enhanced);
    // by their storage class alone: each enhanced class this reader knows of
    for (const c of ["2.1", "2.2", "4.1", "4.3", "4.4", "6.2", "12.1.1", "12.2.1", "13.1.1", "13.1.2", "13.1.3", "13.1.4", "13.1.5", "14.1", "14.2", "30", "66.4", "77.1.5.4", "77.1.6", "128.1", "130"]) expect(() => readDicom(writeDicom({ ...clip, pixels: grey, sopClass: `1.2.840.10008.5.1.4.1.1.${c}` })), c).toThrow(enhanced);
    // the classic classes for the same machines are read: CT, MR, and the ultrasound and angiography clips
    for (const c of ["2", "4", "3.1", "6.1", "12.1", "12.2", "20", "7", "77.1.5.1"]) expect(readDicom(writeDicom({ ...clip, pixels: grey, sopClass: `1.2.840.10008.5.1.4.1.1.${c}` }), 2).meta.frames, c).toBe(3);
  });

  it("names a video, which it does not read, and says what to export in its place", () => {
    for (const [code, name] of [[100, "MPEG-2"], [102, "H.264"], [106, "H.264"], [107, "H.265"]]) expect(() => readDicom(writeDicom({ ...clip, pixels: grey, transferSyntax: `1.2.840.10008.1.2.4.${code}` }))).toThrow(`is a video (${name})`);
  });

  it("widens a window to take in another, and never narrows it", () => {
    expect(widerWindow(undefined, { center: 100, width: 50 })).toEqual({ center: 100, width: 50 });
    expect(widerWindow({ center: 0, width: 1 }, { center: 100, width: 200 })).toEqual({ center: 99.75, width: 200.5 }); // a black first frame, then values from 0 to 200
    expect(widerWindow({ center: 100, width: 200 }, { center: 50, width: 10 })).toEqual({ center: 100, width: 200 });
    expect(widerWindow({ center: 100, width: 200 }, { center: -100, width: 100 })).toEqual({ center: 25, width: 350 });
  });
});

describe("window and level", () => {
  const meta = { slope: 1, intercept: 0, inverted: false };

  it("follows the DICOM linear window: black below, white above, even steps between", () => {
    // Centre 128, width 256 covers stored values 0 to 255 exactly
    expect([...windowImage(new Int16Array([-5, 0, 64, 128, 255, 900]), meta, 128, 256)]).toEqual([0, 0, 64, 128, 255, 255]);
    // The standard's own worked example: centre 2048, width 4096 maps 0 to black and 4095 to white
    const g = windowImage(new Uint16Array([0, 2048, 4095]), meta, 2048, 4096);
    expect([g[0], g[2]]).toEqual([0, 255]);
    expect(g[1]).toBeGreaterThan(126);
    expect(g[1]).toBeLessThan(130);
  });

  it("applies the rescale before the window, so presets are in real units", () => {
    const lung = CT_WINDOWS.find((w) => w.name === "Lung")!;
    const g = windowImage(new Uint16Array([0, 174, 424, 1024 + 700]), { slope: 1, intercept: -1024, inverted: false }, lung.center, lung.width); // -1024, -850, -600, +700 HU
    expect(g[0]).toBeLessThan(60);
    expect(g[2]).toBeGreaterThan(125);
    expect(g[2]).toBeLessThan(131);
    expect(g[3]).toBe(255);
    expect(g[1]).toBeGreaterThan(g[0]);
  });

  it("inverts once for MONOCHROME1 or on request, and not at all for both", () => {
    const px = new Uint16Array([0, 255]);
    expect([...windowImage(px, meta, 128, 256, true)]).toEqual([255, 0]);
    expect([...windowImage(px, { ...meta, inverted: true }, 128, 256)]).toEqual([255, 0]);
    expect([...windowImage(px, { ...meta, inverted: true }, 128, 256, true)]).toEqual([0, 255]);
    expect([...windowImage(px, meta, 128, 0)]).toEqual([0, 255]); // a zero width is treated as the narrowest window, never a division by zero
  });
});

describe("synthetic study and picture export", () => {
  it("makes a readable series for one patient, in slice order, with air, tissue, lung and bone", () => {
    const files = phantomStudy("SH0000000006", 5, 64).map((f) => readDicom(f));
    expect(new Set(files.map((f) => f.meta.studyInstanceUid)).size).toBe(1);
    expect(new Set(files.map((f) => f.meta.sopInstanceUid)).size).toBe(5);
    expect(files.map((f) => f.meta.instanceNumber)).toEqual([1, 2, 3, 4, 5]);
    expect(files.every((f) => f.meta.patientId === "SH0000000006")).toBe(true);
    expect([...new Set(phantomSlice(64, 2, 5))].sort((a, b) => a - b)).toEqual([-1000, -850, 40, 700]);
  });

  it("writes a valid greyscale PNG of a windowed slice", () => {
    const { meta, pixels } = readDicom(phantomStudy("X", 1, 32)[0]);
    const grey = windowImage(pixels, meta, 40, 400);
    const png = greyPng(grey, meta.columns, meta.rows);
    expect(imageType(png)).toBe("image/png");
    expect(png.readUInt32BE(16)).toBe(32);
    const idat = png.subarray(png.indexOf("IDAT") + 4, png.indexOf("IEND") - 8);
    const rows = inflateSync(idat);
    expect(rows.length).toBe(33 * 32);
    expect([...rows.subarray(1, 33)]).toEqual([...grey.subarray(0, 32)]);
  });
});
