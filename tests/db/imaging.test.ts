// DICOM ingestion against a real database, with synthetic files only.
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import type { Actor } from "@/lib/auth/session";
import { isDicom, readDicom } from "@/lib/dicom";
import { flatJpeg, phantomSlice, phantomStudy, writeDicom } from "@/lib/dicom-fixture";
import { fhirEverything } from "@/server/fhir";
import { imageBytes, listStudies, saveImagingReport, uploadDicom } from "@/server/imaging";

const dbName = new URL(process.env.DATABASE_URL!).pathname.slice(1);
if (!/_(test|e2e)$/.test(dbName) && process.env.ALLOW_DB_TESTS !== "1") throw new Error(`Refusing to write test data into "${dbName}".`);

const who: Record<string, Actor> = {};
let ramesh: { id: string; mrn: string }, asha: { id: string; mrn: string };
const file = (bytes: Uint8Array) => ({ size: bytes.length, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer });
const status = (code: number) => expect.objectContaining({ status: code });

beforeAll(async () => {
  for (const u of await db.user.findMany()) who[u.email.split("@")[0]] = { id: u.id, name: u.name, role: u.role, patientId: u.patientId };
  ramesh = await db.patient.findFirstOrThrow({ where: { firstName: "Ramesh" }, select: { id: true, mrn: true } });
  asha = await db.patient.findFirstOrThrow({ where: { firstName: "Asha" }, select: { id: true, mrn: true } });
});

describe("DICOM upload", () => {
  let studyId: string;
  const series = () => phantomStudy(ramesh.mrn, 6, 64, 4242);

  it("refuses files for another patient, mixed studies, unreadable files and people without imaging rights", async () => {
    await expect(uploadDicom(who.frontdesk, ramesh.id, {}, series().map(file))).rejects.toEqual(status(403));
    await expect(uploadDicom(who["dr.rao"], asha.id, {}, series().map(file))).rejects.toThrow(/different patient number/);
    await expect(uploadDicom(who["dr.rao"], ramesh.id, {}, [...series(), ...phantomStudy(ramesh.mrn, 1, 64, 7)].map(file))).rejects.toThrow(/more than one study/);
    await expect(uploadDicom(who["dr.rao"], ramesh.id, {}, [file(new Uint8Array(500))])).rejects.toThrow(/File 1: This is not a DICOM file/);
    expect(await db.imagingStudy.count({ where: { source: "DICOM" } })).toBe(0);
  });

  it("files a study from what the files say, then adds the rest of the series without duplicates", async () => {
    const files = series();
    const first = await uploadDicom(who["dr.rao"], ramesh.id, {}, files.slice(0, 4).map(file));
    expect(first).toMatchObject({ stored: 4, skipped: 0 });
    studyId = first.id;
    expect(await uploadDicom(who["dr.rao"], ramesh.id, {}, files.map(file))).toEqual({ id: studyId, stored: 2, skipped: 4 });
    const study = (await listStudies(who["nurse.priya"], ramesh.id)).find((s) => s.id === studyId)!;
    expect(study).toMatchObject({ source: "DICOM", modality: "CT", bodyPart: "CHEST", status: "AWAITING_REPORT", studyInstanceUid: "2.25.9000004242" });
    expect(study.images).toHaveLength(6);
    // Served back byte for byte, in slice order
    const got = await Promise.all(study.images.map((im) => imageBytes(who["nurse.priya"], im.id)));
    expect(got.every((g) => g.mime === "application/dicom" && isDicom(new Uint8Array(g.bytes)))).toBe(true);
    expect(got.map((g) => readDicom(new Uint8Array(g.bytes)).meta.instanceNumber)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(Buffer.from(got[0].bytes).equals(Buffer.from(files[0]))).toBe(true);
    // Six slices looked at, one line in the access log
    expect(await db.auditEvent.count({ where: { action: "imaging.image.view", resourceId: studyId, userId: who["nurse.priya"].id } })).toBe(1);
  });

  it("will not file the same study under a second patient", async () => {
    const copy = phantomStudy(asha.mrn, 1, 64, 4242); // same study number, relabelled for someone else
    await expect(uploadDicom(who["dr.rao"], asha.id, {}, copy.map(file))).rejects.toEqual(status(409));
  });

  it("takes files with no patient number only when the uploader confirms they checked", async () => {
    const anonymous = [writeDicom({ patientId: "", studyUid: "2.25.555", sopUid: "2.25.555.1", rows: 8, columns: 8, pixels: new Uint16Array(64), modality: "DX", bodyPart: "HAND" })];
    await expect(uploadDicom(who["dr.rao"], asha.id, {}, anonymous.map(file))).rejects.toThrow(/no patient number/);
    const r = await uploadDicom(who["dr.rao"], asha.id, { confirmed: "on" }, anonymous.map(file));
    expect((await db.imagingStudy.findUniqueOrThrow({ where: { id: r.id } })).modality).toBe("XR");
  });

  it("files one study once under simultaneous uploads", async () => {
    const twin = () => phantomStudy(ramesh.mrn, 3, 64, 777).map(file);
    const both = await Promise.allSettled([uploadDicom(who["nurse.priya"], ramesh.id, {}, twin()), uploadDicom(who["nurse.priya"], ramesh.id, {}, twin())]);
    expect(both.some((r) => r.status === "fulfilled")).toBe(true);
    for (const r of both) if (r.status === "rejected") expect(r.reason).toEqual(status(409));
    expect(await db.imagingStudy.count({ where: { studyInstanceUid: "2.25.9000000777" } })).toBe(1);
    expect(await db.imagingImage.count({ where: { study: { studyInstanceUid: "2.25.9000000777" } } })).toBe(3);
  });

  it("is reported by a physician, after which it is closed to new images and appears in the FHIR export", async () => {
    await expect(saveImagingReport(who["nurse.priya"], studyId, { findings: "x", impression: "y" }, true)).rejects.toEqual(status(403));
    await saveImagingReport(who["dr.rao"], studyId, { findings: "Synthetic phantom: two lucent regions and one dense region.", impression: "Test object, not a patient." }, true);
    await expect(uploadDicom(who["dr.rao"], ramesh.id, {}, phantomStudy(ramesh.mrn, 7, 64, 4242).slice(6).map(file))).rejects.toEqual(status(409));
    const bundle = await fhirEverything(who["dr.rao"], ramesh.id);
    const types = (t: string) => bundle.entry.map((e) => e.resource).filter((r) => r.resourceType === t);
    expect(types("ImagingStudy").find((r) => r.id === studyId)).toMatchObject({ numberOfInstances: 6, identifier: [{ system: "urn:dicom:uid", value: "urn:oid:2.25.9000004242" }], modality: [{ code: "CT" }] });
    expect(types("DiagnosticReport").find((r) => r.id === `report-${studyId}`)).toMatchObject({ status: "final", conclusion: "Test object, not a patient." });
  });
});

describe("a study sent by a scanner gateway (DICOMweb)", () => {
  it("files it only when the record number and the date of birth both match one patient", async () => {
    const { receiveDicom, DICOM_INTERFACE } = await import("@/server/imaging");
    const { phantomStudy } = await import("@/lib/dicom-fixture");
    const p = await db.patient.findFirstOrThrow({ where: { firstName: "Ramesh" } });
    const dob = p.dateOfBirth.toISOString().slice(0, 10).replace(/-/g, "");
    await expect(receiveDicom(DICOM_INTERFACE, phantomStudy(p.mrn, 2, 32, 771))).rejects.toMatchObject({ status: 400 }); // no date of birth
    await expect(receiveDicom(DICOM_INTERFACE, phantomStudy(p.mrn, 2, 32, 771, "19000101"))).rejects.toMatchObject({ status: 409 }); // wrong date of birth
    await expect(receiveDicom(DICOM_INTERFACE, [...phantomStudy(p.mrn, 1, 32, 771, dob), ...phantomStudy(p.mrn, 1, 32, 772, dob)])).rejects.toMatchObject({ status: 400 }); // two studies
    expect(await db.imagingStudy.count({ where: { studyInstanceUid: { in: ["2.25.9000000771", "2.25.9000000772"] } } })).toBe(0);

    const r = await receiveDicom(DICOM_INTERFACE, phantomStudy(p.mrn, 3, 32, 771, dob));
    expect(r).toMatchObject({ stored: 3, skipped: 0, studyInstanceUid: "2.25.9000000771" });
    expect(r.instances).toHaveLength(3);
    expect((await receiveDicom(DICOM_INTERFACE, phantomStudy(p.mrn, 3, 32, 771, dob))).stored).toBe(0); // a repeat adds nothing
    const study = await db.imagingStudy.findFirstOrThrow({ where: { studyInstanceUid: "2.25.9000000771" }, include: { _count: { select: { images: true } } } });
    expect(study).toMatchObject({ patientId: p.id, source: "DICOM", status: "AWAITING_REPORT" });
    expect(study._count.images).toBe(3);
    expect(await db.auditEvent.count({ where: { action: "imaging.dicom.receive", outcome: "failure" } })).toBe(1);
  });
});

describe("packed and colour DICOM files", () => {
  const uid = "2.25.9000004056";
  const study = () => ({ patientId: asha.mrn, studyUid: uid, modality: "US", bodyPart: "ABDOMEN" });

  it("refuses by name a packed form it does not read, and a JPEG stream that was cut short, storing nothing", async () => {
    const j2k = writeDicom({ ...study(), sopUid: `${uid}.9`, rows: 2, columns: 2, pixels: new Uint16Array(4), transferSyntax: "1.2.840.10008.1.2.4.90" });
    await expect(uploadDicom(who["dr.rao"], asha.id, {}, [file(j2k)])).rejects.toThrow(/File 1: This DICOM file is compressed with JPEG 2000, which this viewer does not read/);
    const whole = flatJpeg([[10], [200]], 2);
    const cut = writeDicom({ ...study(), sopUid: `${uid}.8`, rows: 8, columns: 16, pixels: new Uint8Array(0), transferSyntax: "1.2.840.10008.1.2.4.50", frame: whole.slice(0, whole.length - 5) });
    await expect(uploadDicom(who["dr.rao"], asha.id, {}, [file(cut)])).rejects.toThrow(/File 1: The JPEG data in this DICOM file is damaged, or is of a kind this viewer does not read/);
    expect(await db.imagingStudy.count({ where: { studyInstanceUid: uid } })).toBe(0);
  });

  it("files an ultrasound still stored as colour JPEG and a slice packed with JPEG Lossless, and serves them back unchanged", async () => {
    const colour = writeDicom({ ...study(), sopUid: `${uid}.1`, instanceNumber: 1, rows: 8, columns: 16, pixels: new Uint8Array(0), samplesPerPixel: 3, photometric: "YBR_FULL", transferSyntax: "1.2.840.10008.1.2.4.50", frame: flatJpeg([[76, 85, 255], [29, 255, 107]], 2), lossy: true });
    const slice = writeDicom({ ...study(), sopUid: `${uid}.2`, instanceNumber: 2, rows: 32, columns: 32, pixels: phantomSlice(32, 1, 3), signed: true, transferSyntax: "1.2.840.10008.1.2.4.70" });
    const r = await uploadDicom(who["dr.rao"], asha.id, {}, [colour, slice].map(file));
    expect(r).toMatchObject({ stored: 2, skipped: 0 });
    const filed = (await listStudies(who["nurse.priya"], asha.id)).find((s) => s.id === r.id)!;
    expect(filed).toMatchObject({ source: "DICOM", modality: "US", bodyPart: "ABDOMEN", status: "AWAITING_REPORT" });
    const got = await Promise.all(filed.images.map((im) => imageBytes(who["nurse.priya"], im.id)));
    expect(Buffer.from(got[0].bytes).equals(Buffer.from(colour))).toBe(true); // the file is kept as it came: nothing is re-packed
    const [a, b] = got.map((g) => readDicom(new Uint8Array(g.bytes)));
    expect(a.meta).toMatchObject({ colour: true, lossy: true, rows: 8, columns: 16 });
    expect([...a.pixels.subarray(0, 3)].map((v, i) => Math.abs(v - [255, 0, 0][i]) <= 3)).toEqual([true, true, true]);
    expect(b.meta).toMatchObject({ colour: false, lossy: false, signed: true });
    expect([...b.pixels]).toEqual([...phantomSlice(32, 1, 3)]);
  });
});
