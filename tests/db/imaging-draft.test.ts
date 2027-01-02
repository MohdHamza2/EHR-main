// The image model is never sent a stored file that does not carry its fingerprint. No model is run: the call to it is replaced.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => { process.env.AI_VISION_MODEL = "a-model-that-is-never-called"; });
vi.mock("@/lib/ai/tasks", () => ({ imagingDraft: vi.fn(async () => ({ value: { findings: "f", impression: "i", cautions: [] }, model: "a-model-that-is-never-called", id: "ai-1" })) }));

import { db } from "@/lib/db";
import type { Actor } from "@/lib/auth/session";
import { imagingDraft } from "@/lib/ai/tasks";
import { phantomSlice, phantomStudy, writeDicom } from "@/lib/dicom-fixture";
import { draftImagingReport, uploadDicom } from "@/server/imaging";

const dbName = new URL(process.env.DATABASE_URL!).pathname.slice(1);
if (!/_(test|e2e)$/.test(dbName) && process.env.ALLOW_DB_TESTS !== "1") throw new Error(`Refusing to write test data into "${dbName}".`);

let doctor: Actor, asha: { id: string; mrn: string };
beforeAll(async () => {
  const u = await db.user.findFirstOrThrow({ where: { email: { startsWith: "dr.rao@" } } });
  doctor = { id: u.id, name: u.name, role: u.role, patientId: u.patientId };
  asha = await db.patient.findFirstOrThrow({ where: { firstName: "Asha" }, select: { id: true, mrn: true } });
});

describe("a draft report from the image model", () => {
  // nothing is left behind: other test files count the scan studies and the drafts in the database
  afterAll(() => db.imagingStudy.deleteMany({ where: { studyInstanceUid: { in: ["2.25.9000005610", "2.25.9000005711"] } } }));
  const file = (bytes: Uint8Array) => ({ size: bytes.length, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer });

  it("says, when a clip is among the images, that the model saw only its first frame", async () => {
    const uid = "2.25.9000005711", px = new Int16Array(2 * 32 * 32);
    px.set(phantomSlice(32, 0, 2)); px.set(phantomSlice(32, 1, 2), 1024);
    const clip = writeDicom({ patientId: asha.mrn, studyUid: uid, sopUid: `${uid}.1`, instanceNumber: 1, modality: "CT", bodyPart: "CHEST", rows: 32, columns: 32, frames: 2, pixels: px, signed: true, windowCenter: 40, windowWidth: 400 });
    const { id } = await uploadDicom(doctor, asha.id, {}, [file(clip)]);
    const before = vi.mocked(imagingDraft).mock.calls.length;
    const draft = await draftImagingReport(doctor, id);
    expect(draft!.cautions).toEqual(["Only the first frame of each clip was shown to the model: nothing in this draft is about movement or about the later frames."]);
    const sent = vi.mocked(imagingDraft).mock.calls[before][2] as string[];
    expect(sent).toHaveLength(1); // one picture for the one file, not one for each frame
    // a study of single pictures carries no such note
    const stills = await uploadDicom(doctor, asha.id, {}, phantomStudy(asha.mrn, 2, 32, 5610).map(file));
    expect((await draftImagingReport(doctor, stills.id))!.cautions).toEqual([]);
    await db.imagingStudy.delete({ where: { id: stills.id } });
    vi.mocked(imagingDraft).mockClear();
  });

  it("is refused, with nothing sent to the model, while one of its images has changed in storage", async () => {
    const { id } = await uploadDicom(doctor, asha.id, {}, phantomStudy(asha.mrn, 2, 32, 5610).map(file));
    const im = await db.imagingImage.findFirstOrThrow({ where: { studyId: id }, orderBy: { instanceNumber: "desc" }, select: { id: true, bytes: true } });
    const changed = Buffer.from(im.bytes); changed[changed.length - 1] ^= 1;
    await db.imagingImage.update({ where: { id: im.id }, data: { bytes: changed } });
    await expect(draftImagingReport(doctor, id)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/could not be matched to the fingerprint taken when it was filed/) });
    expect(imagingDraft).not.toHaveBeenCalled();
    expect(await db.auditEvent.count({ where: { action: "imaging.image.mismatch", resourceId: id } })).toBe(1);
    expect((await db.imagingStudy.findUniqueOrThrow({ where: { id }, select: { aiDrafted: true } })).aiDrafted).toBe(false);
    // put back, the same request goes through: the refusal was the changed file and nothing else
    await db.imagingImage.update({ where: { id: im.id }, data: { bytes: im.bytes } });
    await expect(draftImagingReport(doctor, id)).resolves.toMatchObject({ findings: "f", impression: "i" });
    expect(imagingDraft).toHaveBeenCalledTimes(1);
  });
});
