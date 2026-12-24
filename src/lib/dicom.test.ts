import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { CT_WINDOWS, defaultWindow, DicomError, isDicom, decodeRle, readDicom, RLE, windowImage } from "./dicom";
import { phantomSlice, phantomStudy, writeDicom } from "./dicom-fixture";
import { imageType } from "./image";
import { greyPng } from "./png";

const base = { patientId: "SH0000000001", studyUid: "2.25.100", sopUid: "2.25.100.1.1", rows: 2, columns: 3 };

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
    expect(() => readDicom(writeDicom({ ...base, pixels: px, transferSyntax: "1.2.840.10008.1.2.4.70" }))).toThrow(/compressed/);
    expect(() => readDicom(writeDicom({ ...base, pixels: px, samplesPerPixel: 3 }))).toThrow(/colour/);
    // a "deflated" file is refused before anything is unpacked: a small upload could otherwise expand to gigabytes
    expect(() => readDicom(writeDicom({ ...base, pixels: px, transferSyntax: "1.2.840.10008.1.2.1.99" }))).toThrow(/compressed/);
    expect(() => readDicom(writeDicom({ ...base, rows: 9, pixels: px }))).toThrow(/no complete image/);
    expect(() => readDicom(writeDicom({ ...base, sopUid: "not-a-uid", pixels: px }))).toThrow(DicomError);
    expect(() => readDicom(writeDicom({ ...base, pixels: px }).slice(0, 200))).toThrow(DicomError);
    expect(imageType(writeDicom({ ...base, pixels: px }))).toBeNull(); // a DICOM file is never mistaken for a picture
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
