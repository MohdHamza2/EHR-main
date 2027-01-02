// DICOM ingestion against a real database, with synthetic files only.
import dicomParser from "dicom-parser";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import type { Actor } from "@/lib/auth/session";
import { isDicom, readDicom } from "@/lib/dicom";
import { flatJpeg, phantomSlice, phantomStudy, writeDicom } from "@/lib/dicom-fixture";
import { verifyAuditChain } from "@/server/admin";
import { fhirEverything } from "@/server/fhir";
import { greyPng } from "@/lib/png";
import { inTurn } from "@/lib/limit";
import { LARGE_DICOM_BYTES, MAX_DICOM_BYTES, PIECE_BYTES, pieceCount } from "@/lib/scan-limits";
import { dropOldPieces, filePieces, imageBytes, removeStudy, listStudies, MAX_UNPACKED_A_REQUEST, receivePiece, saveImagingReport, sealStoredFiles, uploadDicom, uploadStudy, DICOM_INTERFACE, receiveDicom } from "@/server/imaging";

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
    expect(await uploadDicom(who["dr.rao"], ramesh.id, {}, files.map(file))).toEqual({ id: studyId, stored: 2, skipped: 4, studyInstanceUid: "2.25.9000004242" });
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
    // as when a sending got no answer and the form sent it again while the first was still being filed: neither is refused
    const before = new Date();
    const both = await Promise.all([uploadDicom(who["nurse.priya"], ramesh.id, {}, twin()), uploadDicom(who["nurse.priya"], ramesh.id, {}, twin())]);
    expect(both[0].id).toBe(both[1].id);
    expect([both[0].stored + both[1].stored, both[0].skipped + both[1].skipped]).toEqual([3, 3]); // each image counted as stored once
    expect(await db.imagingStudy.count({ where: { studyInstanceUid: "2.25.9000000777" } })).toBe(1);
    expect(await db.imagingImage.count({ where: { study: { studyInstanceUid: "2.25.9000000777" } } })).toBe(3);
    // the same into a study that is already there: the audit trail does not say the images were stored twice
    const more = () => phantomStudy(ramesh.mrn, 6, 64, 777).map(file);
    const added = await Promise.all([uploadDicom(who["nurse.priya"], ramesh.id, {}, more()), uploadDicom(who["nurse.priya"], ramesh.id, {}, more())]);
    expect([added[0].stored + added[1].stored, added[0].skipped + added[1].skipped]).toEqual([3, 9]);
    const trail = await db.auditEvent.findMany({ where: { action: "imaging.dicom.upload", resourceId: both[0].id, createdAt: { gte: before } }, select: { outcomeDescription: true } });
    expect(trail.map((t) => Number(/(\d+) image\(s\) stored/.exec(t.outcomeDescription ?? "")?.[1])).reduce((a, b) => a + b, 0)).toBe(6);
    expect(await db.imagingImage.count({ where: { study: { studyInstanceUid: "2.25.9000000777" } } })).toBe(6);
  });

  it("files each image once and keeps to 200 when uploads of one study meet, made to meet for certain", async () => {
    const nurse = who["nurse.priya"], uid = "2.25.9000000778", all = phantomStudy(ramesh.mrn, 201, 16, 778).map(file), pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
    /** Runs `uploads` while `hold` keeps a transaction open, so that they are all waiting on it when it ends. */
    const meeting = async <T>(hold: (tx: Parameters<Parameters<typeof db.$transaction>[0]>[0]) => Promise<unknown>, uploads: () => Promise<T>[]) => {
      let go!: () => void;
      const gate = new Promise<void>((r) => { go = r; });
      let held!: () => void;
      const holding = new Promise<void>((r) => { held = r; });
      const open = db.$transaction(async (tx) => { await hold(tx); held(); await gate; }, { timeout: 20_000 });
      await holding;
      const started = uploads().map((u) => u.then((value) => ({ value }), (reason: unknown) => ({ reason })));
      await pause(700); // each has looked for the study and is now waiting
      go();
      await open;
      return Promise.all(started);
    };
    // A new study: someone else's sending of it has created the study but not yet committed. Ours waits, then adds to it.
    const [first] = await meeting(
      (tx) => tx.imagingStudy.create({ data: { patientId: ramesh.id, source: "DICOM", studyInstanceUid: uid, modality: "CT", bodyPart: "CHEST", performedAt: new Date(), uploadedById: nurse.id } }),
      () => [uploadDicom(nurse, ramesh.id, {}, all.slice(0, 198))],
    );
    expect(first).toMatchObject({ value: { stored: 198, skipped: 0 } });
    const study = await db.imagingStudy.findFirstOrThrow({ where: { studyInstanceUid: uid }, select: { id: true } });
    const lock = (tx: Parameters<Parameters<typeof db.$transaction>[0]>[0]) => tx.imagingStudy.updateMany({ where: { id: study.id }, data: { status: "AWAITING_REPORT" } });
    // The same image sent twice at once into the study: stored once, and said to be stored once
    const same = await meeting(lock, () => [uploadDicom(nurse, ramesh.id, {}, all.slice(198, 199)), uploadDicom(nurse, ramesh.id, {}, all.slice(198, 199))]);
    expect(same.map((r) => "value" in r && [r.value.stored, r.value.skipped]).sort()).toEqual([[0, 1], [1, 0]]);
    // The study holds 199. Two different images, each of which would fit but not both: the second is refused, and the study holds 200
    const over = await meeting(lock, () => [uploadDicom(nurse, ramesh.id, {}, all.slice(199, 200)), uploadDicom(nurse, ramesh.id, {}, all.slice(200, 201))]);
    expect(over.filter((r) => "value" in r)).toHaveLength(1);
    expect(over.find((r) => "reason" in r)).toMatchObject({ reason: { status: 400, message: expect.stringContaining("A study can hold 200 images") } });
    expect(await db.imagingImage.count({ where: { studyId: study.id } })).toBe(200);
    await db.imagingStudy.delete({ where: { id: study.id } });
  });

  it("stores images and the audit entry that says who filed them together, or neither", async () => {
    const nurse = who["nurse.priya"], uid = "2.25.9000000779", all = phantomStudy(ramesh.mrn, 3, 16, 779).map(file);
    // A name the database refuses as text: the images can be stored for this actor, the audit entry cannot be written
    const unwritable = { ...nurse, name: "Priya\u0000" };
    const picture = file(new Uint8Array(greyPng(new Uint8Array(16), 4, 4)));
    const xr = { modality: "XR", bodyPart: "Chest PA", performedAt: "2026-12-01" };
    /** The database's own number of the transaction that wrote a row: the same for rows saved together. */
    const writtenBy = async (table: "ImagingImage" | "AuditEvent", column: "studyId" | "resourceId", id: string) =>
      (await db.$queryRawUnsafe<{ tx: string }[]>(`SELECT DISTINCT xmin::text AS tx FROM "${table}" WHERE "${column}" = $1`, id)).map((r) => r.tx);

    // A new study: no study and no image is left behind
    await expect(uploadDicom(unwritable, ramesh.id, {}, all.slice(0, 2))).rejects.toThrow();
    expect(await db.imagingStudy.count({ where: { studyInstanceUid: uid } })).toBe(0);
    const pictures = await db.imagingStudy.count({ where: { patientId: ramesh.id, source: { not: "DICOM" } } });
    await expect(uploadStudy(unwritable, ramesh.id, xr, [picture])).rejects.toThrow();
    expect(await db.imagingStudy.count({ where: { patientId: ramesh.id, source: { not: "DICOM" } } })).toBe(pictures);

    // Filed by someone whose entry can be written: the images and the entry were written by one transaction
    expect(await uploadDicom(nurse, ramesh.id, {}, all.slice(0, 2))).toMatchObject({ stored: 2, skipped: 0 });
    const study = await db.imagingStudy.findFirstOrThrow({ where: { studyInstanceUid: uid }, select: { id: true } });
    const first = await writtenBy("ImagingImage", "studyId", study.id);
    expect(first).toHaveLength(1);
    expect(await writtenBy("AuditEvent", "resourceId", study.id)).toEqual(first);

    // An existing study: the third image is not added without its entry, and the repeat that stores it says so
    await expect(uploadDicom(unwritable, ramesh.id, {}, all)).rejects.toThrow();
    expect(await db.imagingImage.count({ where: { studyId: study.id } })).toBe(2);
    expect(await uploadDicom(nurse, ramesh.id, {}, all)).toMatchObject({ stored: 1, skipped: 2 });
    const entries = await db.auditEvent.findMany({ where: { resourceId: study.id, action: "imaging.dicom.upload" }, orderBy: { seq: "asc" }, select: { outcomeDescription: true, userName: true } });
    expect(entries).toEqual([
      { userName: nurse.name, outcomeDescription: expect.stringContaining("2 image(s) stored, 0 already on file") },
      { userName: nurse.name, outcomeDescription: expect.stringContaining("1 image(s) stored, 2 already on file") },
    ]);
    expect((await writtenBy("ImagingImage", "studyId", study.id)).sort()).toEqual((await writtenBy("AuditEvent", "resourceId", study.id)).sort());

    // Pictures the same
    const shot = await uploadStudy(nurse, ramesh.id, xr, [picture]);
    expect(await writtenBy("AuditEvent", "resourceId", shot.id)).toEqual(await writtenBy("ImagingImage", "studyId", shot.id));

    // A draft report the same: written by one transaction with its entry, and not saved when the entry cannot be written
    const draft = { findings: "Synthetic picture: nothing to find.", impression: "Test object, not a patient." };
    await expect(saveImagingReport({ ...who["dr.rao"], name: "Rao\u0000" }, shot.id, draft, false)).rejects.toThrow();
    expect((await db.imagingStudy.findUniqueOrThrow({ where: { id: shot.id }, select: { findings: true } })).findings ?? "").toBe("");
    await saveImagingReport(who["dr.rao"], shot.id, draft, false);
    const [saved] = await db.$queryRawUnsafe<{ tx: string }[]>(`SELECT xmin::text AS tx FROM "ImagingStudy" WHERE id = $1`, shot.id);
    expect(await db.$queryRawUnsafe(`SELECT xmin::text AS tx FROM "AuditEvent" WHERE "resourceId" = $1 AND action = 'imaging.report.draft'`, shot.id)).toEqual([saved]);

    // A removal: not done without its entry, and not done to a study signed in the same instant
    await expect(removeStudy(unwritable, shot.id)).rejects.toThrow();
    expect(await db.imagingStudy.count({ where: { id: shot.id } })).toBe(1);
    let sign!: () => void, held!: () => void;
    const gate = new Promise<void>((r) => { sign = r; }), holding = new Promise<void>((r) => { held = r; });
    const signing = db.$transaction(async (tx) => { await tx.imagingStudy.update({ where: { id: shot.id }, data: { status: "REPORTED" } }); held(); await gate; }, { timeout: 20_000 });
    await holding;
    const removal = removeStudy(nurse, shot.id).then(() => "removed", (e: { status?: number; message?: string }) => ({ status: e.status, message: e.message }));
    await new Promise((r) => setTimeout(r, 500)); // it has read "not reported" and now waits for the row
    sign();
    await signing;
    // the words of the check made under the lock: had the removal not started in time, the earlier check would have answered in other words
    expect(await removal).toEqual({ status: 409, message: expect.stringMatching(/just been reported or removed/) });
    expect(await db.imagingStudy.count({ where: { id: shot.id } })).toBe(1);

    // A fault in the audit trail itself (its counter set back) is passed on as it is, not as "being filed by another upload"
    const counter = `pg_get_serial_sequence('"AuditEvent"', 'seq')`;
    await db.$executeRawUnsafe(`SELECT setval(${counter}, 1)`);
    const fault = await uploadDicom(nurse, ramesh.id, {}, phantomStudy(ramesh.mrn, 1, 16, 784).map(file)).then(() => null, (e: { code?: string; status?: number }) => e)
      .finally(() => db.$executeRawUnsafe(`SELECT setval(${counter}, (SELECT max(seq) FROM "AuditEvent"))`));
    expect(fault).toMatchObject({ code: "P2002" });
    expect(fault?.status).toBeUndefined();
    expect(await db.imagingStudy.count({ where: { studyInstanceUid: "2.25.9000000784" } })).toBe(0);

    // and the trail is still one unbroken line
    expect(await verifyAuditChain(who.admin)).toMatchObject({ intact: true });
    await db.imagingStudy.deleteMany({ where: { id: { in: [study.id, shot.id] } } });
  });

  it("keeps the audit trail one line when several filings and other entries are written at once", async () => {
    const nurse = who["nurse.priya"], seeds = [790, 791, 792];
    // The trail's lock is held while they all start, so they are all waiting to write their entry when it is let go
    let go!: () => void, held!: () => void, holder!: Parameters<Parameters<typeof db.$transaction>[0]>[0];
    const gate = new Promise<void>((r) => { go = r; }), holding = new Promise<void>((r) => { held = r; });
    const open = db.$transaction(async (tx) => { await tx.$executeRaw`SELECT pg_advisory_xact_lock(7203)`; holder = tx; held(); await gate; }, { timeout: 20_000 });
    await holding;
    // settled at once, so that one refused for want of a connection is reported below and not as an unhandled rejection
    const settled = <T>(p: Promise<T>) => p.then((value) => ({ value }), (reason: unknown) => ({ reason }));
    const filings = seeds.map((seed) => settled(uploadDicom(nurse, ramesh.id, {}, phantomStudy(ramesh.mrn, 1, 16, seed).map(file))));
    const readings = [settled(listStudies(nurse, ramesh.id)), settled(listStudies(who["dr.rao"], asha.id))]; // each writes a plain entry
    let before = -1;
    try {
      await new Promise((r) => setTimeout(r, 700));
      // asked on the connection that holds the lock: on a small machine every other one is waiting for it
      before = await holder.imagingStudy.count({ where: { studyInstanceUid: { in: seeds.map((n) => `2.25.${9000000000 + n}`) } } });
    } finally {
      go(); // always: a lock left held would fail every later test's audit entry
    }
    await open;
    expect(before).toBe(0); // none is on the chart before its entry is written
    expect(await Promise.all(filings)).toEqual(seeds.map(() => ({ value: expect.objectContaining({ stored: 1, skipped: 0 }) })));
    expect((await Promise.all(readings)).filter((r) => "reason" in r)).toEqual([]);
    expect(await verifyAuditChain(who.admin)).toMatchObject({ intact: true });
    await db.imagingStudy.deleteMany({ where: { studyInstanceUid: { in: seeds.map((n) => `2.25.${9000000000 + n}`) } } });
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

describe("a clip: several frames in one file", () => {
  const uid = "2.25.9000005701", baseline = "1.2.840.10008.1.2.4.50";
  const study = () => ({ patientId: asha.mrn, studyUid: uid, modality: "US", bodyPart: "HEART", rows: 8, columns: 16, pixels: new Uint8Array(0), transferSyntax: baseline });
  const beat = (k: number) => flatJpeg([[40 * k], [200 - 40 * k]], 2); // two flat blocks whose greys change from frame to frame

  it("is filed only when every one of its frames can be read, and the refusal names the frame", async () => {
    const frames = [0, 1, 2].map(beat);
    const cut = writeDicom({ ...study(), sopUid: `${uid}.9`, frames: 3, packedFrames: [frames[0], frames[1], frames[2].slice(0, -5)] });
    expect(readDicom(cut).meta.frames).toBe(3); // its first frame is sound: only reading on finds the damage
    await expect(uploadDicom(who["dr.rao"], asha.id, {}, [file(cut)])).rejects.toThrow(/File 1, frame 3: The JPEG data in this DICOM file is damaged/);
    const still = writeDicom({ ...study(), sopUid: `${uid}.7`, frame: beat(0) });
    await expect(uploadDicom(who["dr.rao"], asha.id, {}, [file(still), file(cut)])).rejects.toThrow(/File 2, frame 3: /);
    // damage in the first frame of a clip is named as that frame; in a single picture there is no frame to name
    const head = writeDicom({ ...study(), sopUid: `${uid}.9`, frames: 2, packedFrames: [frames[0].slice(0, -5), frames[1]] });
    await expect(uploadDicom(who["dr.rao"], asha.id, {}, [file(head)])).rejects.toThrow(/File 1, frame 1: The JPEG data/);
    await expect(uploadDicom(who["dr.rao"], asha.id, {}, [file(writeDicom({ ...study(), sopUid: `${uid}.9`, frame: frames[0].slice(0, -5) }))])).rejects.toThrow(/File 1: The JPEG data/);
    expect(await db.imagingStudy.count({ where: { studyInstanceUid: uid } })).toBe(0);

    const clip = writeDicom({ ...study(), sopUid: `${uid}.1`, instanceNumber: 1, frames: 3, packedFrames: frames, frameTime: 40 });
    // the file is opened once, however many frames are then read from it
    const parse = vi.spyOn(dicomParser, "parseDicom");
    const r = await uploadDicom(who["dr.rao"], asha.id, {}, [file(clip)]).finally(() => { expect(parse).toHaveBeenCalledTimes(1); parse.mockRestore(); });
    expect(r).toMatchObject({ stored: 1, skipped: 0 });
    const filed = (await listStudies(who["nurse.priya"], asha.id)).find((s) => s.id === r.id)!;
    const got = new Uint8Array((await imageBytes(who["nurse.priya"], filed.images[0].id)).bytes);
    expect(Buffer.from(got).equals(Buffer.from(clip))).toBe(true); // one stored file holds the whole clip, as it came
    expect(readDicom(got, 2).meta).toMatchObject({ frames: 3, frameTime: 40, lossy: true });
    expect([0, 1, 2].map((k) => readDicom(got, k).pixels[0])).toEqual([0, 40, 80]);
  });

  it("refuses, before they are unpacked, a small file that claims more frames than one upload may carry", async () => {
    // a header that claims 2,000 pictures of a little over a megabyte, with nothing behind it that could be one: read to the end it would be 2.2 GB of work
    const nothing = Array.from({ length: 2000 }, () => Uint8Array.from([0xff, 0xd9]));
    const bomb = writeDicom({ ...study(), sopUid: `${uid}.8`, rows: 1040, columns: 1040, frames: 2000, packedFrames: nothing });
    expect(bomb.length).toBeLessThan(100_000);
    expect(2000 * 1040 * 1040).toBeGreaterThan(MAX_UNPACKED_A_REQUEST);
    // it is refused on what its header says, before its first frame is unpacked: that frame is no picture, and is never found out
    await expect(uploadDicom(who["dr.rao"], asha.id, {}, [file(bomb)])).rejects.toThrow(/File 1: with this one, the files hold more image data than one upload may carry/);
    // the second of two files is the one over the limit, and is the one named
    const half = writeDicom({ ...study(), sopUid: `${uid}.6`, rows: 1040, columns: 1040, frames: 1000, packedFrames: [flatJpeg(Array.from({ length: 130 * 130 }, () => [128]), 130), ...nothing.slice(1, 1000)] });
    await expect(uploadDicom(who["dr.rao"], asha.id, {}, [file(writeDicom({ ...study(), sopUid: `${uid}.7`, frame: beat(0) })), file(bomb)])).rejects.toThrow(/File 2: with this one/);
    // under the limit, a file is read on, and its second frame is found to be no picture
    expect(1000 * 1040 * 1040).toBeLessThan(MAX_UNPACKED_A_REQUEST);
    await expect(uploadDicom(who["dr.rao"], asha.id, {}, [file(half)])).rejects.toThrow(/File 1, frame 2: /);
    // and a file that claims more frames than are read from one file is refused for that
    await expect(uploadDicom(who["dr.rao"], asha.id, {}, [file(writeDicom({ ...study(), sopUid: `${uid}.8`, frames: 2001, packedFrames: [beat(0), ...nothing] }))])).rejects.toThrow(/File 1: This DICOM file holds 2001 frames, and this viewer reads up to 2000/);
    expect(await db.imagingImage.count({ where: { sopInstanceUid: `${uid}.8` } })).toBe(0);
  });
});

describe("the fingerprint of a stored file", () => {
  const refusedAs = (studyId: string) => db.auditEvent.count({ where: { action: "imaging.image.mismatch", resourceId: studyId, outcome: "failure" } });
  const flip = async (id: string) => {
    const { bytes } = await db.imagingImage.findUniqueOrThrow({ where: { id }, select: { bytes: true } });
    const changed = Buffer.from(bytes); changed[changed.length - 1] ^= 1; // one bit, in the picture data
    await db.imagingImage.update({ where: { id }, data: { bytes: changed } });
    return Buffer.from(bytes);
  };
  const refused = { status: 409, message: expect.stringMatching(/could not be matched to the fingerprint taken when it was filed, so it is not shown/) };
  const served = { mime: "application/dicom" };
  const starts = (action: string) => db.auditEvent.findMany({ where: { action }, orderBy: { seq: "asc" }, select: { outcomeDescription: true, userName: true, patientId: true } });
  let first: string, second: string, other: string;

  it("is taken for every file of a study when it is filed, and a file that still matches is served", async () => {
    first = (await uploadDicom(who["dr.rao"], ramesh.id, {}, phantomStudy(ramesh.mrn, 3, 32, 5601).map(file))).id;
    second = (await uploadDicom(who["dr.rao"], ramesh.id, {}, phantomStudy(ramesh.mrn, 2, 32, 5602).map(file))).id;
    other = (await uploadDicom(who["dr.rao"], asha.id, {}, phantomStudy(asha.mrn, 2, 32, 5603).map(file))).id;
    const images = await db.imagingImage.findMany({ where: { studyId: { in: [first, second, other] } }, select: { id: true, seal: true } });
    expect(images).toHaveLength(7);
    expect(images.every((im) => /^[0-9a-f]{64}$/.test(im.seal ?? ""))).toBe(true);
    expect(new Set(images.map((im) => im.seal)).size).toBe(7);
    // a later upload to the same study fingerprints what it adds
    await uploadDicom(who["dr.rao"], ramesh.id, {}, phantomStudy(ramesh.mrn, 4, 32, 5602).map(file));
    expect(await db.imagingImage.count({ where: { studyId: second } })).toBe(4);
    expect(await db.imagingImage.count({ where: { seal: null } })).toBe(0); // nothing in the database is without one
    for (const im of await db.imagingImage.findMany({ where: { studyId: { in: [first, second, other] } }, select: { id: true } })) await expect(imageBytes(who["nurse.priya"], im.id)).resolves.toMatchObject(served);
    expect(await refusedAs(first) + await refusedAs(second) + await refusedAs(other)).toBe(0);
  });

  it("refuses a file in which one bit changed in storage, says which in the audit trail, and serves it again once it is put back", async () => {
    const [im] = await db.imagingImage.findMany({ where: { studyId: first }, orderBy: { instanceNumber: "asc" }, select: { id: true } });
    const original = await flip(im.id);
    // the changed file is still a readable DICOM file of the same size: nothing but the fingerprint tells
    const stored = (await db.imagingImage.findUniqueOrThrow({ where: { id: im.id }, select: { bytes: true } })).bytes;
    expect([stored.length, readDicom(new Uint8Array(stored)).meta.rows]).toEqual([original.length, 32]);
    await expect(imageBytes(who["nurse.priya"], im.id)).rejects.toMatchObject(refused);
    await expect(imageBytes(who["dr.rao"], im.id)).rejects.toMatchObject(refused);
    expect(await refusedAs(first)).toBe(2);
    expect((await db.auditEvent.findFirstOrThrow({ where: { action: "imaging.image.mismatch", resourceId: first }, select: { outcomeDescription: true, patientId: true } }))).toEqual({ outcomeDescription: `image ${im.id} does not match its fingerprint and was not shown`, patientId: ramesh.id });
    // someone who may not see images is turned away before any of that, and no entry is written
    await expect(imageBytes(who.frontdesk, im.id)).rejects.toEqual(status(403));
    expect(await refusedAs(first)).toBe(2);
    await db.imagingImage.update({ where: { id: im.id }, data: { bytes: original } });
    await expect(imageBytes(who["nurse.priya"], im.id)).resolves.toMatchObject(served);
    expect(await refusedAs(first)).toBe(2);
  });

  it("refuses a file moved, relabelled or put elsewhere in its series, and a study moved or relabelled, with the fingerprints left as they were", async () => {
    const [im] = await db.imagingImage.findMany({ where: { studyId: first }, orderBy: { instanceNumber: "desc" }, select: { id: true, sopInstanceUid: true, instanceNumber: true } });
    const back = { studyId: first, sopInstanceUid: im.sopInstanceUid, instanceNumber: im.instanceNumber, mime: "application/dicom" };
    for (const [to, studyId] of [[{ studyId: second }, second], [{ studyId: other }, other], [{ sopInstanceUid: "2.25.1.2.3" }, first], [{ mime: "image/png" }, first], [{ instanceNumber: 1 }, first]] as const) {
      const before = await refusedAs(studyId);
      await db.imagingImage.update({ where: { id: im.id }, data: to });
      await expect(imageBytes(who["dr.rao"], im.id)).rejects.toMatchObject(refused);
      expect(await refusedAs(studyId)).toBe(before + 1);
      await db.imagingImage.update({ where: { id: im.id }, data: back });
      await expect(imageBytes(who["dr.rao"], im.id)).resolves.toMatchObject(served);
    }
    // the study itself: moved to another patient, or said to be another part of the body, another kind of scan, another day or done for another reason
    const study = await db.imagingStudy.findUniqueOrThrow({ where: { id: first }, select: { patientId: true, bodyPart: true, modality: true, performedAt: true, indication: true } });
    for (const to of [{ patientId: asha.id }, { bodyPart: "LEFT KNEE" }, { modality: "MR" }, { performedAt: new Date(study.performedAt.getTime() - 86_400_000) }, { indication: "Follow-up of a nodule" }]) {
      await db.imagingStudy.update({ where: { id: first }, data: to });
      await expect(imageBytes(who["dr.rao"], im.id)).rejects.toMatchObject(refused);
      await db.imagingStudy.update({ where: { id: first }, data: study });
      await expect(imageBytes(who["dr.rao"], im.id)).resolves.toMatchObject(served);
    }
  });

  it("fingerprints earlier files once, at the first start, and after that refuses a file that has none and says so in the server's log", async () => {
    const images = await db.imagingImage.findMany({ where: { studyId: other }, orderBy: { instanceNumber: "asc" }, select: { id: true, seal: true } });
    await db.imagingImage.updateMany({ where: { studyId: other }, data: { seal: null } }); // as the upgrade leaves files filed before
    expect(await starts("imaging.seal")).toEqual([]);
    // until the server has started once on this version, such a file is not shown and is not given a fingerprint by being opened
    await expect(imageBytes(who["nurse.priya"], images[0].id)).rejects.toMatchObject(refused);
    expect((await db.auditEvent.findFirstOrThrow({ where: { action: "imaging.image.mismatch", resourceId: other }, orderBy: { seq: "desc" }, select: { outcomeDescription: true } })).outcomeDescription).toBe(`image ${images[0].id} has no fingerprint and was not shown`);
    expect(await db.imagingImage.count({ where: { studyId: other, seal: null } })).toBe(2);
    // the first start: both get the fingerprint they had, and one entry says so, in no patient's name
    const log = vi.spyOn(console, "log").mockImplementation(() => {}), loud = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await sealStoredFiles(false)).toBe(2);
    expect(await starts("imaging.seal")).toEqual([{ outcomeDescription: "fingerprints taken for 2 image(s) filed before fingerprints were kept", userName: "server start-up (image fingerprints)", patientId: null }]);
    expect(log.mock.calls.map((c) => c[0])).toEqual(["Taking the fingerprint of 2 stored image(s). The app answers once this is done.", "Image fingerprints: fingerprints taken for 2 image(s) filed before fingerprints were kept."]);
    expect((await db.imagingImage.findMany({ where: { studyId: other }, orderBy: { instanceNumber: "asc" }, select: { seal: true } })).map((im) => im.seal)).toEqual(images.map((im) => im.seal));
    await expect(imageBytes(who["nurse.priya"], images[0].id)).resolves.toMatchObject(served);
    // a later start with nothing amiss is silent
    expect(await sealStoredFiles(false)).toBe(0);
    expect(loud).not.toHaveBeenCalled();
    // later starts: a fingerprint removed in the database, with the file changed, is not taken anew, and the log says a file has none
    await flip(images[1].id);
    await db.imagingImage.update({ where: { id: images[1].id }, data: { seal: null } });
    expect(await sealStoredFiles(false)).toBe(0);
    expect(loud.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringMatching(/^1 stored image\(s\) have no fingerprint, although fingerprints were taken at an earlier start\. They are refused when opened\./)]);
    expect(await starts("imaging.seal")).toHaveLength(1);
    expect(await db.imagingImage.count({ where: { seal: null } })).toBe(1);
    await expect(imageBytes(who["nurse.priya"], images[1].id)).rejects.toMatchObject(refused);
    await expect(imageBytes(who["nurse.priya"], images[0].id)).resolves.toMatchObject(served);
    vi.restoreAllMocks();
  });

  it("takes every fingerprint again only when the person who runs the server asks, says in the audit trail how many did not match, and accepts each file as it now is", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const all = await db.imagingImage.count();
    const before = await db.imagingImage.findMany({ select: { id: true, seal: true } });
    const [kept] = await db.imagingImage.findMany({ where: { studyId: first }, orderBy: { instanceNumber: "asc" }, select: { id: true, seal: true } });
    const none = await db.imagingImage.findFirstOrThrow({ where: { seal: null }, select: { id: true } }); // the file the last test left changed and without a fingerprint
    await db.imagingImage.update({ where: { id: kept.id }, data: { seal: "0".repeat(64) } }); // as every fingerprint looks after the key was changed
    await expect(imageBytes(who["dr.rao"], kept.id)).rejects.toMatchObject(refused);
    expect(await sealStoredFiles(true)).toBe(all);
    expect((await starts("imaging.seal.again")).map((e) => e.outcomeDescription)).toEqual([`SEAL_SCANS_AGAIN is set: the fingerprint of every stored image (${all}) is being taken again, each accepted as it now is`]);
    expect((await starts("imaging.seal")).map((e) => e.outcomeDescription)).toEqual(["fingerprints taken for 2 image(s) filed before fingerprints were kept", `SEAL_SCANS_AGAIN: fingerprints taken again for ${all} stored image(s); 1 did not match the fingerprint they had`]);
    // every file that was in order keeps the fingerprint it had; the one that had none is now accepted as it is, changed byte and all
    const after = new Map((await db.imagingImage.findMany({ select: { id: true, seal: true } })).map((im) => [im.id, im.seal]));
    expect(before.filter((im) => im.id !== none.id && after.get(im.id) !== im.seal)).toEqual([]);
    expect(after.get(kept.id)).toBe(kept.seal);
    expect(after.get(none.id)).toMatch(/^[0-9a-f]{64}$/);
    await expect(imageBytes(who["dr.rao"], kept.id)).resolves.toMatchObject(served);
    await expect(imageBytes(who["dr.rao"], none.id)).resolves.toMatchObject(served);
    // and after such a run an ordinary start still takes nothing
    await db.imagingImage.update({ where: { id: none.id }, data: { seal: null } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await sealStoredFiles(false)).toBe(0);
    await expect(imageBytes(who["dr.rao"], none.id)).rejects.toMatchObject(refused);
    vi.restoreAllMocks();
  });

  it("covers a filed picture as it does a scan file", async () => {
    const pictures = [greyPng(Uint8Array.from({ length: 64 }, (_, i) => i * 4), 8, 8), greyPng(new Uint8Array(64).fill(9), 8, 8)];
    const study = await uploadStudy(who["dr.rao"], asha.id, { modality: "XR", bodyPart: "Chest PA", performedAt: "2026-12-01" }, pictures.map(file));
    expect(Object.keys(study)).toEqual(["id"]);
    const images = await db.imagingImage.findMany({ where: { studyId: study.id }, select: { id: true, seal: true, mime: true } });
    expect(images.map((im) => [im.mime, /^[0-9a-f]{64}$/.test(im.seal ?? "")])).toEqual([["image/png", true], ["image/png", true]]);
    const got = await imageBytes(who["nurse.priya"], images[0].id);
    expect(pictures.some((p) => Buffer.from(got.bytes).equals(Buffer.from(p)))).toBe(true);
    await flip(images[0].id);
    await expect(imageBytes(who["nurse.priya"], images[0].id)).rejects.toMatchObject(refused);
    await expect(imageBytes(who["nurse.priya"], images[1].id)).resolves.toMatchObject({ mime: "image/png" });
    expect(await refusedAs(study.id)).toBe(1);
    // the side of the body is part of what was filed
    await db.imagingStudy.update({ where: { id: study.id }, data: { bodyPart: "Chest AP" } });
    await expect(imageBytes(who["nurse.priya"], images[1].id)).rejects.toMatchObject(refused);
  });
});

describe("a large file: a clip of more than the 16 MB one form may carry", () => {
  const uid = "2.25.9000005801", frames = 80, side = 512, common = { studyUid: uid, modality: "US", bodyPart: "HEART", description: "Synthetic grey steps, not a patient" };
  let clip: Uint8Array, clipId: string, stillId: string;
  const still = (n: number, studyUid = uid) => writeDicom({ ...common, studyUid, patientId: ramesh.mrn, sopUid: `${studyUid}.${n}`, instanceNumber: n, rows: 2, columns: 2, pixels: Uint16Array.from([1, 2, 3, 4]) });

  beforeAll(() => {
    const pixels = new Uint8Array(frames * side * side);
    for (let k = 0; k < frames; k++) pixels.fill(k * 3, k * side * side, (k + 1) * side * side); // frame k is one grey, three steps brighter than the one before
    clip = writeDicom({ ...common, patientId: ramesh.mrn, sopUid: `${uid}.1`, instanceNumber: 1, rows: side, columns: side, frames, pixels, windowCenter: 128, windowWidth: 256 });
  });
  afterAll(async () => { await db.imagingStudy.deleteMany({ where: { studyInstanceUid: { startsWith: "2.25.90000058" } } }); });

  it("is filed whole, fingerprinted and served back exactly as it came", async () => {
    expect(clip.length).toBeGreaterThan(LARGE_DICOM_BYTES);
    expect(await uploadDicom(who["nurse.priya"], ramesh.id, {}, [file(clip), file(still(2))])).toMatchObject({ stored: 2, skipped: 0, studyInstanceUid: uid });
    const images = await db.imagingImage.findMany({ where: { study: { studyInstanceUid: uid } }, orderBy: { instanceNumber: "asc" }, select: { id: true, sizeBytes: true, seal: true } });
    expect(images.map((i) => i.sizeBytes)).toEqual([clip.length, expect.any(Number)]);
    expect(images.every((i) => i.seal)).toBe(true);
    [clipId, stillId] = images.map((i) => i.id);
    const back = await imageBytes(who["dr.rao"], clipId);
    expect(Buffer.compare(Buffer.from(back.bytes), Buffer.from(clip))).toBe(0);
    expect(readDicom(new Uint8Array(back.bytes), frames - 1).pixels[0]).toBe((frames - 1) * 3);
  });

  // every query for an image that asks for the file itself: that is what must not happen too early, or for the wrong person
  const fileReads = () => {
    const spies = [vi.spyOn(db.imagingImage, "findUnique"), vi.spyOn(db.imagingImage, "findFirst"), vi.spyOn(db.imagingImage, "findMany")];
    return { count: () => spies.flatMap((s) => s.mock.calls).filter(([q]) => { const select = (q as { select?: { bytes?: boolean } } | undefined)?.select; return !select || select.bytes; }).length, restore: () => spies.forEach((s) => s.mockRestore()) };
  };

  it("waits its turn to be read from the database, while a small file is served at once", async () => {
    let release!: () => void;
    const held = inTurn("scan-out", () => new Promise<void>((r) => { release = r; }));
    const reads = fileReads();
    try {
      const large = imageBytes(who["dr.rao"], clipId);
      expect((await imageBytes(who["dr.rao"], stillId)).bytes.length).toBeLessThan(2000);
      expect(reads.count()).toBe(1); // the small file's; the large one's has not been asked for
      await new Promise((r) => setTimeout(r, 100));
      expect(reads.count()).toBe(1);
      release();
      await held;
      expect((await large).bytes.length).toBe(clip.length);
      expect(reads.count()).toBe(2);
    } finally {
      reads.restore();
    }
  });

  it("is not read at all for someone who may not see images, and a file that is gone is not found", async () => {
    const reads = fileReads();
    try {
      await expect(imageBytes(who.frontdesk, clipId)).rejects.toEqual(status(403));
      await expect(imageBytes(who["dr.rao"], "no-such-image")).rejects.toEqual(status(404));
      expect(reads.count()).toBe(0);
    } finally {
      reads.restore();
    }
  });

  it("is refused by its size before it is read when it is over 64 MB, and read when it is exactly 64 MB", async () => {
    const over = { size: MAX_DICOM_BYTES + 1, arrayBuffer: vi.fn() };
    await expect(uploadDicom(who["nurse.priya"], ramesh.id, {}, [file(still(3)), over])).rejects.toThrow("Each DICOM file must be 64 MB or smaller. Nothing was stored.");
    expect(over.arrayBuffer).not.toHaveBeenCalled();
    expect(await db.imagingImage.count({ where: { study: { studyInstanceUid: uid } } })).toBe(2);
    const at = { size: MAX_DICOM_BYTES, arrayBuffer: vi.fn(async () => new ArrayBuffer(200)) }; // its stated size is allowed, so it is opened, and turns out not to be a scan file
    await expect(uploadDicom(who["nurse.priya"], ramesh.id, {}, [at])).rejects.toThrow(/File 1: This is not a DICOM file/);
    expect(at.arrayBuffer).toHaveBeenCalledTimes(1);
  });

  it("sent as a later part of a selection, joins the study of the parts before it, and a file of another study is refused", async () => {
    const other = "2.25.9000005802";
    await expect(uploadDicom(who["nurse.priya"], ramesh.id, { after: uid }, [file(still(1, other))])).rejects.toThrow(/more than one study/);
    expect(await db.imagingStudy.count({ where: { studyInstanceUid: other } })).toBe(0);
    expect(await uploadDicom(who["nurse.priya"], ramesh.id, { after: uid }, [file(still(3))])).toMatchObject({ stored: 1, studyInstanceUid: uid });
    expect(await uploadDicom(who["nurse.priya"], ramesh.id, {}, [file(still(1, other))])).toMatchObject({ stored: 1, studyInstanceUid: other }); // with no part before it, it is a study of its own
    // what names the earlier study is held to the length a study's identifier can have, before any file is opened
    const unopened = { size: 100, arrayBuffer: vi.fn() };
    await expect(uploadDicom(who["nurse.priya"], ramesh.id, { after: "1".repeat(65) }, [unopened])).rejects.toThrow(/64/);
    expect(unopened.arrayBuffer).not.toHaveBeenCalled();
  });

  it("of a restricted record is not read from the database for someone who has not opened that record", async () => {
    await db.patient.update({ where: { id: ramesh.id }, data: { restricted: true } });
    const reads = fileReads();
    try {
      await expect(imageBytes(who["nurse.priya"], clipId)).rejects.toThrow(/This record is restricted/);
      await expect(imageBytes(who["nurse.priya"], stillId)).rejects.toThrow(/This record is restricted/);
      expect(reads.count()).toBe(0); // neither the large file nor the small one left the database
      await db.patient.update({ where: { id: ramesh.id }, data: { restricted: false } });
      expect((await imageBytes(who["nurse.priya"], stillId)).mime).toBe("application/dicom");
      expect(reads.count()).toBe(1); // and the count does see a file that is read
    } finally {
      reads.restore();
      await db.patient.update({ where: { id: ramesh.id }, data: { restricted: false } });
    }
  });

  it("keeps each file's own bytes when several arrive in one piece of memory, as they do from the imaging interface", async () => {
    const born = (await db.patient.findUniqueOrThrow({ where: { id: ramesh.id }, select: { dateOfBirth: true } })).dateOfBirth.toISOString().slice(0, 10).replace(/-/g, "");
    const together = "2.25.9000005803";
    const two = [1, 2].map((n) => writeDicom({ ...common, studyUid: together, patientId: ramesh.mrn, birthDate: born, sopUid: `${together}.${n}`, instanceNumber: n, rows: 2, columns: 2, pixels: Uint16Array.from([n, n, n, n]) }));
    const joined = new Uint8Array(two[0].length + two[1].length);
    joined.set(two[0]);
    joined.set(two[1], two[0].length);
    await receiveDicom(DICOM_INTERFACE, [joined.subarray(0, two[0].length), joined.subarray(two[0].length)]);
    const images = await db.imagingImage.findMany({ where: { study: { studyInstanceUid: together } }, orderBy: { instanceNumber: "asc" }, select: { id: true, sizeBytes: true } });
    expect(images.map((i) => i.sizeBytes)).toEqual(two.map((f) => f.length));
    for (const [n, im] of images.entries()) expect(Buffer.compare(Buffer.from((await imageBytes(who["dr.rao"], im.id)).bytes), Buffer.from(two[n]))).toBe(0);
  });

  it("is refused from the imaging interface too when it is over 64 MB", async () => {
    await expect(receiveDicom(DICOM_INTERFACE, [new Uint8Array(MAX_DICOM_BYTES + 1)])).rejects.toThrow("Each DICOM file must be 64 MB or smaller. Nothing was stored.");
    await expect(receiveDicom(DICOM_INTERFACE, [new Uint8Array(MAX_DICOM_BYTES)])).rejects.toThrow(/Image 1: This is not a DICOM file/); // at the limit it is opened
  });
});

describe("a file sent in pieces, for a slow or broken connection", () => {
  const uid = "2.25.9000005901", side = 512;
  const about = { studyUid: uid, modality: "US", bodyPart: "HEART", description: "Synthetic, not a patient" };
  /** A clip of `frames` frames of one grey (512 by 512: a quarter of a megabyte a frame), or a still of four values. */
  const clipOf = (n: number, frames: number, patientId = ramesh.mrn) => writeDicom({ ...about, patientId, sopUid: `${uid}.${n}`, instanceNumber: n, rows: side, columns: side, frames, pixels: new Uint8Array(frames * side * side).fill(n), windowCenter: 128, windowWidth: 256 });
  const stillOf = (n: number, patientId = ramesh.mrn) => writeDicom({ ...about, patientId, sopUid: `${uid}.${n}`, instanceNumber: n, rows: 2, columns: 2, pixels: Uint16Array.from([n, n, n, n]) });
  const id = (n: number) => n.toString(16).padStart(24, "0");
  const shape = (f: Uint8Array) => ({ of: pieceCount(f.length), size: f.length });
  const put = (actor: Actor, patientId: string, upload: string, f: Uint8Array, index: number) => receivePiece(actor, patientId, { upload, index, ...shape(f) }, f.subarray(index * PIECE_BYTES, (index + 1) * PIECE_BYTES));
  const putAll = async (actor: Actor, patientId: string, upload: string, f: Uint8Array) => { for (let i = 0; i < pieceCount(f.length); i++) await put(actor, patientId, upload, f, i); };
  const finish = (actor: Actor, patientId: string, upload: string, f: Uint8Array, more: object = {}) => filePieces(actor, patientId, { upload, ...shape(f), ...more });
  const held = (upload: string) => db.scanUploadPiece.count({ where: { uploadId: upload } });
  const stored = (n: number) => db.imagingImage.findFirst({ where: { sopInstanceUid: `${uid}.${n}` }, select: { id: true, sizeBytes: true } });
  const gone = { status: 410, message: expect.stringContaining("no longer held") };
  const clear = async () => { await db.scanUploadPiece.deleteMany({}); await db.imagingStudy.deleteMany({ where: { studyInstanceUid: uid } }); };
  beforeAll(clear);
  afterAll(clear);

  it("arrives in any order, a piece sent again replaces itself, and the file is filed exactly as it was", async () => {
    const nurse = who["nurse.priya"], f = clipOf(1, 36), upload = id(1), before = new Date();
    expect([f.length > 2 * PIECE_BYTES, pieceCount(f.length)]).toEqual([true, 3]);
    await put(nurse, ramesh.id, upload, f, 2);
    await receivePiece(nurse, ramesh.id, { upload, index: "0", of: "3", size: String(f.length) }, new Uint8Array(PIECE_BYTES)); // as a form gives the numbers; the wrong bytes, which the next sending puts right
    await put(nurse, ramesh.id, upload, f, 0);
    expect(await held(upload)).toBe(2);
    await expect(finish(nurse, ramesh.id, upload, f)).rejects.toMatchObject(gone); // one piece has not come
    expect([await held(upload), await stored(1)]).toEqual([2, null]); // and what has come is kept for when it does
    await put(nurse, ramesh.id, upload, f, 1);
    expect(await finish(nurse, ramesh.id, upload, f)).toMatchObject({ stored: 1, skipped: 0, studyInstanceUid: uid });
    const image = await stored(1);
    expect(image?.sizeBytes).toBe(f.length);
    expect(Buffer.compare(Buffer.from((await imageBytes(who["dr.rao"], image!.id)).bytes), Buffer.from(f))).toBe(0);
    expect(await held(upload)).toBe(0); // filed: the pieces are gone
    const trail = await db.auditEvent.findMany({ where: { patientId: ramesh.id, createdAt: { gte: before }, action: { in: ["imaging.dicom.pieces", "imaging.dicom.upload"] } }, orderBy: { seq: "asc" }, select: { action: true, userId: true, outcomeDescription: true } });
    expect(trail.map((t) => t.action)).toEqual(["imaging.dicom.pieces", "imaging.dicom.upload"]); // said once that a file began to arrive, not once a piece
    expect(trail[0]).toMatchObject({ userId: nurse.id, outcomeDescription: expect.stringContaining("in 3 pieces") });
  });

  it("keeps nothing of a piece that is not what its place in the file says, or that the person may not send", async () => {
    const nurse = who["nurse.priya"], f = clipOf(2, 36), upload = id(2), at = { upload, ...shape(f) };
    const wrongSize = /not the size its place in the file says/;
    await expect(receivePiece(nurse, ramesh.id, { ...at, index: 0 }, f.subarray(0, PIECE_BYTES - 1))).rejects.toThrow(wrongSize);
    await expect(receivePiece(nurse, ramesh.id, { ...at, index: 0 }, f.subarray(0, PIECE_BYTES + 1))).rejects.toThrow(wrongSize);
    await expect(receivePiece(nurse, ramesh.id, { ...at, index: 2 }, f.subarray(0, PIECE_BYTES))).rejects.toThrow(wrongSize); // the last piece is what is left, no more
    await expect(receivePiece(nurse, ramesh.id, { ...at, index: 3 }, f.subarray(2 * PIECE_BYTES))).rejects.toThrow(wrongSize); // there is no fourth piece
    await expect(receivePiece(nurse, ramesh.id, { ...at, of: 2, index: 0 }, f.subarray(0, PIECE_BYTES))).rejects.toThrow(/not understood/); // not the way a file of that size is cut
    await expect(receivePiece(nurse, ramesh.id, { ...at, of: 4, index: 0 }, f.subarray(0, PIECE_BYTES))).rejects.toThrow(/not understood/);
    await expect(receivePiece(nurse, ramesh.id, { upload, index: 0, of: pieceCount(MAX_DICOM_BYTES + 1), size: MAX_DICOM_BYTES + 1 }, f.subarray(0, PIECE_BYTES))).rejects.toThrow("Each DICOM file must be 64 MB or smaller.");
    await expect(receivePiece(nurse, ramesh.id, { upload, index: 0, of: 1, size: 0 }, new Uint8Array(0))).rejects.toThrow();
    for (const bad of ["abc", "../../etc/passwd", id(2).toUpperCase().replace("0", "A"), `${id(2)}0`, null]) await expect(receivePiece(nurse, ramesh.id, { ...at, upload: bad, index: 0 }, f.subarray(0, PIECE_BYTES))).rejects.toThrow();
    for (const bad of ["-1", "1.5", "", "1e3", null, -1, 0.5]) await expect(receivePiece(nurse, ramesh.id, { ...at, index: bad }, f.subarray(0, PIECE_BYTES))).rejects.toThrow();
    await expect(put(who.frontdesk, ramesh.id, upload, f, 0)).rejects.toEqual(status(403));
    await expect(put(nurse, "no-such-patient", upload, f, 0)).rejects.toEqual(status(404));
    await db.patient.update({ where: { id: ramesh.id }, data: { restricted: true } });
    try {
      await expect(put(nurse, ramesh.id, upload, f, 0)).rejects.toThrow(/This record is restricted/);
      await expect(finish(nurse, ramesh.id, upload, f)).rejects.toThrow(/This record is restricted/);
    } finally {
      await db.patient.update({ where: { id: ramesh.id }, data: { restricted: false } });
    }
    expect(await db.scanUploadPiece.count()).toBe(0);
    await expect(finish(who.frontdesk, ramesh.id, upload, f)).rejects.toEqual(status(403));
    await expect(finish(nurse, ramesh.id, upload, f)).rejects.toMatchObject(gone); // nothing is held, so nothing is filed
    await expect(filePieces(nurse, ramesh.id, { upload, of: 2, size: f.length })).rejects.toThrow(/not understood/);
  });

  it("files pieces only for the person who sent them and the patient they were sent for", async () => {
    const nurse = who["nurse.priya"], f = stillOf(3), upload = id(3);
    await putAll(nurse, ramesh.id, upload, f);
    await expect(finish(who["dr.rao"], ramesh.id, upload, f)).rejects.toMatchObject(gone); // another person's pieces are not theirs to file
    await expect(finish(nurse, asha.id, upload, f)).rejects.toMatchObject(gone); // sent for one patient, not filed for another
    expect([await held(upload), await stored(3)]).toEqual([1, null]);
    const trail = () => db.auditEvent.count({ where: { action: "imaging.dicom.pieces", patientId: asha.id } });
    const entries = await trail();
    await expect(put(nurse, asha.id, upload, f, 0)).rejects.toThrow(/began to arrive for another patient's record/); // one file, one patient
    expect([await held(upload), await db.scanUploadPiece.count({ where: { patientId: asha.id } }), await trail()]).toEqual([1, 0, entries]);
    expect(await finish(nurse, ramesh.id, upload, f)).toMatchObject({ stored: 1 });
    // sent whole for the wrong patient: the file itself says whose it is, and the refused pieces go
    const other = stillOf(32);
    await putAll(nurse, asha.id, id(32), other);
    expect(await trail()).toBe(entries + 1); // and it is in that patient's trail that a file began to arrive
    await expect(finish(nurse, asha.id, id(32), other)).rejects.toThrow(/different patient number from this record/);
    expect([await held(id(32)), await stored(32)]).toEqual([0, null]);
    // asked again because the answer was lost on its way: the same answer, with nothing sent again; not for anyone or anything else
    expect(await finish(nurse, ramesh.id, upload, f)).toMatchObject({ stored: 1, skipped: 0, studyInstanceUid: uid });
    await expect(finish(nurse, asha.id, upload, f)).rejects.toMatchObject(gone);
    await expect(finish(who["dr.rao"], ramesh.id, upload, f)).rejects.toMatchObject(gone);
    await expect(finish(nurse, ramesh.id, id(33), f)).rejects.toMatchObject(gone);
    // a later part must belong to the study of the parts before it, as for any upload
    await putAll(nurse, ramesh.id, id(30), stillOf(31));
    await expect(finish(nurse, ramesh.id, id(30), stillOf(31), { after: "2.25.1" })).rejects.toThrow(/more than one study/);
    await putAll(nurse, ramesh.id, id(30), stillOf(31));
    expect(await finish(nurse, ramesh.id, id(30), stillOf(31), { after: uid })).toMatchObject({ stored: 1, studyInstanceUid: uid });
  });

  it("keeps the pieces when only the tick for a file with no patient number is missing, and removes them when the file is refused", async () => {
    const nurse = who["nurse.priya"], unnamed = stillOf(4, ""), upload = id(4);
    await putAll(nurse, ramesh.id, upload, unnamed);
    await expect(finish(nurse, ramesh.id, upload, unnamed)).rejects.toThrow(/carry no patient number\. Tick the box/);
    expect(await held(upload)).toBe(1); // the tick can be given without sending the file again
    expect(await finish(nurse, ramesh.id, upload, unnamed, { confirmed: "on" })).toMatchObject({ stored: 1 });
    expect(await held(upload)).toBe(0);
    const junk = new Uint8Array(PIECE_BYTES + 10);
    await putAll(nurse, ramesh.id, id(5), junk);
    expect(await held(id(5))).toBe(2);
    await expect(finish(nurse, ramesh.id, id(5), junk)).rejects.toThrow(/File 1: This is not a DICOM file/);
    expect(await held(id(5))).toBe(0);
    // a failure nobody expected keeps them, so the same request can be made again
    await putAll(nurse, ramesh.id, id(6), stillOf(6));
    const broken = vi.spyOn(db, "$transaction").mockRejectedValueOnce(new Error("the database went away"));
    await expect(finish(nurse, ramesh.id, id(6), stillOf(6))).rejects.toThrow("the database went away");
    broken.mockRestore();
    expect(await held(id(6))).toBe(1);
    expect(await finish(nurse, ramesh.id, id(6), stillOf(6))).toMatchObject({ stored: 1 });
  });

  it("refuses the join when a piece is no longer what was counted, fills no gap with nothing, and keeps the pieces", async () => {
    const nurse = who["nurse.priya"], f = clipOf(41, 20), upload = id(41);
    expect(pieceCount(f.length)).toBe(2);
    await putAll(nurse, ramesh.id, upload, f);
    // between the count and the read, the first piece is replaced by a shorter one, by one sent for another patient, or is gone
    for (const changed of [{ bytes: Buffer.alloc(1), patientId: ramesh.id }, { bytes: Buffer.from(f.subarray(0, PIECE_BYTES)), patientId: asha.id }, null]) {
      const read = vi.spyOn(db.scanUploadPiece, "findUnique").mockImplementationOnce((() => Promise.resolve(changed)) as never);
      await expect(finish(nurse, ramesh.id, upload, f)).rejects.toMatchObject(gone);
      read.mockRestore();
    }
    expect([await stored(41), await held(upload)]).toEqual([null, 2]);
    expect(await finish(nurse, ramesh.id, upload, f)).toMatchObject({ stored: 1 });
  });

  it("holds at most two files a person on their way, and nothing for longer than six hours", async () => {
    const nurse = who["nurse.priya"], ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    await db.scanUploadPiece.deleteMany({});
    await putAll(nurse, ramesh.id, id(7), stillOf(7));
    await putAll(nurse, ramesh.id, id(8), stillOf(8));
    await putAll(who["dr.rao"], ramesh.id, id(70), stillOf(7));
    await db.scanUploadPiece.updateMany({ where: { uploadId: id(7) }, data: { createdAt: ago(3) } });
    await db.scanUploadPiece.updateMany({ where: { uploadId: id(8) }, data: { createdAt: ago(2) } });
    await db.scanUploadPiece.updateMany({ where: { uploadId: id(70) }, data: { createdAt: ago(9) } });
    await putAll(nurse, ramesh.id, id(8), stillOf(8)); // more of a file already on its way lets nothing go
    expect([await held(id(7)), await held(id(8))]).toEqual([1, 1]);
    await db.scanUploadPiece.updateMany({ where: { uploadId: id(8) }, data: { createdAt: ago(2) } });
    await putAll(nurse, ramesh.id, id(9), stillOf(9)); // a third: the oldest goes
    expect([await held(id(7)), await held(id(8)), await held(id(9)), await held(id(70))]).toEqual([0, 1, 1, 1]); // another person's file is theirs
    // six hours
    await db.scanUploadPiece.updateMany({ where: { uploadId: id(8) }, data: { createdAt: ago(6 * 60 + 1) } });
    await db.scanUploadPiece.updateMany({ where: { uploadId: id(70) }, data: { createdAt: ago(6 * 60 - 1) } });
    await put(nurse, ramesh.id, id(9), stillOf(9), 0);
    expect([await held(id(8)), await held(id(9)), await held(id(70))]).toEqual([0, 1, 1]);
    await db.scanUploadPiece.updateMany({ where: { uploadId: id(70) }, data: { createdAt: ago(6 * 60 + 1) } });
    expect(await dropOldPieces()).toBe(1); // what the server runs when it starts and every hour, whether or not anyone uploads
    expect([await held(id(9)), await held(id(70))]).toEqual([1, 0]);
    // the two are counted for each person: a colleague's newer file does not push this person's only one out
    await putAll(who["dr.rao"], ramesh.id, id(71), stillOf(7));
    await putAll(nurse, ramesh.id, id(12), stillOf(12));
    expect([await held(id(9)), await held(id(12)), await held(id(71))]).toEqual([1, 1, 1]);
    await db.scanUploadPiece.deleteMany({});
    // four files begin to arrive in the same instant: still only two are held
    await Promise.all([20, 21, 22, 23].map((n) => putAll(nurse, ramesh.id, id(n), stillOf(n))));
    expect((await db.scanUploadPiece.groupBy({ by: ["uploadId"], where: { uploaderId: nurse.id } })).length).toBe(2);
    await db.scanUploadPiece.deleteMany({});
  });

  it("joins a large file's pieces in the turn large files take, and stores nothing twice when it is sent again", async () => {
    const nurse = who["nurse.priya"], f = clipOf(10, 65), upload = id(10);
    expect(f.length).toBeGreaterThan(LARGE_DICOM_BYTES);
    let release!: () => void;
    const turn = inTurn("scan-in", () => new Promise<void>((r) => { release = r; }));
    await putAll(nurse, ramesh.id, upload, f); // the pieces themselves wait for nothing
    expect(await held(upload)).toBe(5);
    const read = vi.spyOn(db.scanUploadPiece, "findMany"), readHere = () => read.mock.calls.filter(([q]) => (q?.where as { uploadId?: string } | undefined)?.uploadId === upload).length;
    const filing = finish(nurse, ramesh.id, upload, f);
    await new Promise((r) => setTimeout(r, 100));
    expect([readHere(), await stored(10), await held(upload)]).toEqual([0, null, 5]); // not even looked at while another large file has the turn
    // one file is joined at a time for each person: a second request says so, and nothing is done twice
    await putAll(nurse, ramesh.id, id(13), stillOf(13));
    await expect(finish(nurse, ramesh.id, id(13), stillOf(13))).rejects.toMatchObject({ status: 503, message: expect.stringContaining("still being checked and filed") });
    await expect(finish(nurse, ramesh.id, upload, f)).rejects.toEqual(status(503));
    await putAll(who["dr.rao"], ramesh.id, id(14), stillOf(14));
    expect(await finish(who["dr.rao"], ramesh.id, id(14), stillOf(14))).toMatchObject({ stored: 1 }); // a colleague's small file waits for neither
    release();
    await turn;
    expect(await filing).toMatchObject({ stored: 1, skipped: 0 });
    expect(readHere()).toBe(1);
    read.mockRestore();
    expect(await finish(nurse, ramesh.id, id(13), stillOf(13))).toMatchObject({ stored: 1 }); // and now it is this file's turn
    expect((await stored(10))?.sizeBytes).toBe(f.length);
    await putAll(nurse, ramesh.id, id(11), f);
    expect(await finish(nurse, ramesh.id, id(11), f)).toMatchObject({ stored: 0, skipped: 1 });
    expect(await db.scanUploadPiece.count({ where: { uploaderId: nurse.id } })).toBe(0); // nothing is left on its way
  });

  it("does not repeat an answer that no longer stands: once the study is removed, the file is asked for again", async () => {
    const nurse = who["nurse.priya"], f = stillOf(50), upload = id(50);
    await putAll(nurse, ramesh.id, upload, f);
    const filed = await finish(nurse, ramesh.id, upload, f);
    expect(filed).toMatchObject({ stored: 1, skipped: 0 });
    expect(await finish(nurse, ramesh.id, upload, f)).toEqual(filed); // the answer was lost on its way: given again
    await putAll(nurse, ramesh.id, upload, f);
    expect(await finish(nurse, ramesh.id, upload, f)).toMatchObject({ stored: 0, skipped: 1 }); // pieces sent again are joined, not answered from memory
    await removeStudy(nurse, filed.id);
    await expect(finish(nurse, ramesh.id, upload, f)).rejects.toMatchObject(gone);
    expect(await stored(50)).toBeNull();
  });
});
