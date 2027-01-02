// Imaging: DICOM studies, or photographs and exported pictures of X-rays, scans and ultrasound, are filed against
// the patient, viewed by clinicians and reported by a physician. An AI draft is optional, off unless an image model is
// configured, and never becomes a report without a physician editing and signing it.
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { mustBeFlags, mustBeIds, textId } from "@/lib/bound";
import { mac } from "@/lib/crypto";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { inTurn, place } from "@/lib/limit";
import { LARGE_DICOM_BYTES, MAX_DICOM_BYTES, MAX_DICOM_INSTANCES, PIECE_BYTES, pieceCount } from "@/lib/scan-limits";
import { appendAudit, audit } from "@/lib/audit";
import { authorize, type Actor } from "@/lib/auth/session";
import { AppError, notFound } from "@/lib/errors";
import { imagingDraft } from "@/lib/ai/tasks";
import { defaultWindow, DicomError, openDicom, readDicom, windowImage, type DicomMeta } from "@/lib/dicom";
import { imageType } from "@/lib/image";
import { greyPng } from "@/lib/png";
import { pastDate } from "./clinical";
import { assertChartAccess } from "./access";

export const MODALITIES = { XR: "X-ray", CT: "CT", MR: "MRI", US: "Ultrasound", OTHER: "Other" } as const;
// shortcut: images are kept in the database (3 pictures of 5 MB, or 200 DICOM images of up to 64 MB, per study), fine for a clinic; move to object storage or DICOMweb when a PACS is connected
export const MAX_IMAGES = 3;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const fileTooLarge = () => new AppError(`Each DICOM file must be ${MAX_DICOM_BYTES / 1024 ** 2} MB or smaller. Nothing was stored. If it is a clip, export it in shorter parts.`, 400);
const DICOM_MODALITY: Record<string, keyof typeof MODALITIES> = { CR: "XR", DX: "XR", XR: "XR", RF: "XR", MG: "XR", CT: "CT", MR: "MR", US: "US" };

/**
 * File DICOM images. Every file must belong to one study and carry this patient's record number; files with no
 * patient number are accepted only when the person uploading confirms they checked. More images of a study
 * already on file are added to it, and an image already stored is skipped, so an upload can be repeated safely.
 * A selection too large for one request arrives in several: `after` then names the study the earlier ones were filed in,
 * and files of another study are refused as they would be within one request.
 */
export async function uploadDicom(actor: Actor, patientId: string, raw: unknown, files: { size: number; arrayBuffer(): Promise<ArrayBuffer> }[]) {
  authorize(actor, "imaging:write");
  mustBeIds(patientId);
  const { confirmed, after } = z.object({ confirmed: z.preprocess((v) => v === "on" || v === true, z.boolean()), after: z.string().max(64).optional() }).parse(raw);
  const chosen = files.filter((f) => f.size > 0);
  if (chosen.length < 1) throw new AppError("Choose the DICOM files of one study.", 400);
  if (chosen.length > MAX_DICOM_INSTANCES) throw new AppError(`Upload at most ${MAX_DICOM_INSTANCES} files at a time.`, 400); // before any file is read
  await assertChartAccess(actor, patientId);
  if (chosen.some((f) => f.size > MAX_DICOM_BYTES)) throw fileTooLarge();
  const patient = await db.patient.findFirst({ where: { id: patientId, deletedAt: null }, select: { mrn: true } });
  if (!patient) throw notFound("Patient not found.");
  const parsed = await readAll(await Promise.all(chosen.map(async (f) => new Uint8Array(await f.arrayBuffer()))), "File");
  const first = parsed[0].meta;
  if (parsed.some((p) => p.meta.studyInstanceUid !== first.studyInstanceUid) || (after && after !== first.studyInstanceUid)) throw new AppError("These files come from more than one study. Upload one study at a time.", 400);
  if (parsed.some((p) => p.meta.patientId && p.meta.patientId !== patient.mrn)) throw new AppError(`These files carry a different patient number from this record (${patient.mrn}). Nothing was stored. Check you have the right patient.`, 400);
  if (parsed.some((p) => !p.meta.patientId) && !confirmed) throw new AppError(NO_NUMBER, 400);

  return { ...(await fileStudy(actor, patientId, parsed, "imaging.dicom.upload")), studyInstanceUid: first.studyInstanceUid };
}
const NO_NUMBER = "These files carry no patient number. Tick the box to confirm you checked they belong to this patient.";

// A file larger than one request from the upload form arrives in pieces (since 1.45). They are held in the database,
// not in memory, so a slow line or a broken connection costs the server nothing while it lasts, and a restart loses
// nothing that has arrived.
const PIECES_KEPT_MS = 6 * 60 * 60 * 1000;
const whole = z.union([z.number().int().min(0), z.string().regex(/^\d{1,9}$/).transform(Number)]); // a count, as a number or as a form or address gives it
const pieceInput = z.object({ upload: z.string().regex(/^[0-9a-f]{24}$/), index: whole, of: whole, size: whole });
const gone = () => new AppError("Some pieces of this file are no longer held, so it was not filed. Send the file again.", 410); // 410, not 409: the form answers it by sending the pieces again
/** How large the piece at `index` of a file of `size` bytes in `of` pieces is: four megabytes, and the last what is left. */
const pieceSize = (index: number, of: number, size: number) => (index < of - 1 ? PIECE_BYTES : size - PIECE_BYTES * (of - 1));
// shortcut: remembered in this server process only, for the last 200 files joined; after a restart the file is sent again and found to be on file
const joinedLately = new Map<string, Awaited<ReturnType<typeof uploadDicom>>>();
/** What a file of `size` bytes sent in `of` pieces may be: no larger than any file, and cut the one way the form cuts it. */
function pieceShape(of: number, size: number) {
  if (size > MAX_DICOM_BYTES) throw fileTooLarge();
  if (size < 1 || of !== pieceCount(size)) throw new AppError("That request was not understood.", 400);
}
/** Removes pieces that arrived more than six hours ago. Run when a piece arrives, when the server starts, and every hour after that (src/instrumentation.ts). No actor: the server runs it itself, and no request reaches it. */
export async function dropOldPieces(): Promise<number> {
  return (await db.scanUploadPiece.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - PIECES_KEPT_MS) } } })).count;
}

/**
 * Takes in one piece of a scan file. Sending a piece again replaces it, so a piece whose answer was lost can simply be
 * sent again. A piece must be exactly as large as its place in the file says, so one file's pieces can never hold more
 * than a file may. One file's pieces are all for one patient. A person has at most two files on their way: beginning
 * a third lets the one that has waited longest go. Whatever is left is removed within an hour of being six hours old.
 */
export async function receivePiece(actor: Actor, patientId: string, raw: unknown, bytes: Uint8Array) {
  authorize(actor, "imaging:write");
  mustBeIds(patientId);
  const { upload, index, of, size } = pieceInput.parse(raw);
  pieceShape(of, size);
  if (index >= of || bytes.length !== pieceSize(index, of, size)) throw new AppError("This piece is not the size its place in the file says. Nothing of it was kept. Reload the page, then send the file again.", 400);
  await assertChartAccess(actor, patientId);
  if (!(await db.patient.findFirst({ where: { id: patientId, deletedAt: null }, select: { id: true } }))) throw notFound("Patient not found.");
  await dropOldPieces();
  const mine = { uploaderId: actor.id, uploadId: upload };
  // One person's pieces are taken in one at a time, so that the count of their files cannot be passed by several arriving at once.
  // shortcut: one server process; with more than one instance, count in the database under a lock on the person instead
  return inTurn(`scan-pieces:${actor.id}`, async () => {
    const begun = await db.scanUploadPiece.findFirst({ where: mine, select: { patientId: true } });
    if (begun && begun.patientId !== patientId) throw new AppError("This file began to arrive for another patient's record. Nothing of this piece was kept. Send the file again from this patient's page.", 400);
    if (!begun) {
      const others = await db.scanUploadPiece.groupBy({ by: ["uploadId"], where: { uploaderId: actor.id }, _max: { createdAt: true }, orderBy: { _max: { createdAt: "desc" } } });
      if (others.length > 1) await db.scanUploadPiece.deleteMany({ where: { uploaderId: actor.id, uploadId: { in: others.slice(1).map((o) => o.uploadId) } } });
      await audit(actor, { type: "create", action: "imaging.dicom.pieces", resourceType: "ImagingStudy", patientId, detail: `a file of ${Math.ceil(size / 1024 ** 2)} MB began to arrive in ${of} pieces` });
    }
    const stored = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    await db.scanUploadPiece.upsert({ where: { uploaderId_uploadId_index: { ...mine, index } }, create: { ...mine, patientId, index, bytes: stored, sizeBytes: stored.length }, update: { bytes: stored, sizeBytes: stored.length, createdAt: new Date() } });
    return { index };
  });
}

/**
 * Joins the pieces of a file once all have come, and files it exactly as uploadDicom files any upload. The pieces are
 * read one at a time into the file's own memory, in the turn large files take. They are removed when the file has been
 * filed or refused. They are kept when the only thing missing is the tick for files with no patient number, so that it
 * can be given without sending the file again, and after a failure nobody expected, so that the request can be repeated.
 * A person has one file joined at a time: joining is the costly step, and the request for it carries no file. When the
 * answer was lost on its way and the request is made again, the answer is given again and nothing has to be sent twice.
 */
export async function filePieces(actor: Actor, patientId: string, raw: unknown) {
  authorize(actor, "imaging:write");
  mustBeIds(patientId);
  const { upload, of, size } = pieceInput.omit({ index: true }).parse(raw);
  pieceShape(of, size);
  await assertChartAccess(actor, patientId);
  const mine = { uploaderId: actor.id, uploadId: upload };
  const key = `${actor.id}:${upload}:${patientId}`;
  const join = async () => {
    const held = await db.scanUploadPiece.findMany({ where: { ...mine, patientId }, select: { index: true, sizeBytes: true } });
    const before = held.length ? undefined : joinedLately.get(key);
    // Asked again because the answer was lost on its way. Given again only while it still stands: the study may have been removed since.
    if (before && (await db.imagingStudy.count({ where: { id: before.id, patientId } }))) return before;
    if (held.length !== of || held.reduce((sum, p) => sum + p.sizeBytes, 0) !== size) throw gone();
    const file = new Uint8Array(size);
    for (let index = 0; index < of; index++) {
      const piece = await db.scanUploadPiece.findUnique({ where: { uploaderId_uploadId_index: { ...mine, index } }, select: { bytes: true, patientId: true } });
      if (!piece || piece.patientId !== patientId || piece.bytes.length !== pieceSize(index, of, size)) throw gone(); // changed since they were counted
      file.set(piece.bytes, index * PIECE_BYTES);
    }
    let keep = false;
    try {
      const done = await uploadDicom(actor, patientId, raw, [{ size, arrayBuffer: async () => file.buffer }]);
      joinedLately.set(key, done);
      if (joinedLately.size > 200) joinedLately.delete(joinedLately.keys().next().value!);
      return done;
    } catch (e) {
      keep = !(e instanceof AppError) || e.message === NO_NUMBER;
      throw e;
    } finally {
      // if this fails the outcome above still stands, and the pieces go when they are six hours old
      if (!keep) await db.scanUploadPiece.deleteMany({ where: mine }).catch(() => {});
    }
  };
  const back = place(`scan-join:${actor.id}`, 1);
  if (!back) throw new AppError("A file of yours is still being checked and filed, which may be this one.", 503);
  try {
    return await (size >= LARGE_DICOM_BYTES ? inTurn("scan-in", join) : join());
  } finally {
    back();
  }
}

type ParsedDicom = { bytes: Uint8Array; meta: DicomMeta };

/**
 * The fingerprint of a stored file: of its bytes, of where it was filed (the patient, the study and, for a DICOM file, the
 * image and its place in the series) and of what the study is labelled as (kind, body part, date and reason, which never
 * change after filing). It is keyed (DATA_KEY), so someone who can change the database but does not hold the key cannot
 * make a changed file, a file moved from another patient or study, or a relabelled study pass. JPEG data has no checksum
 * of its own, and neither has an unpacked file: without this, a file changed in storage would be drawn as if it were the
 * original. It does not cover the report, a picture copied over another picture of the same study, or an image that was
 * deleted.
 */
type Label = { id: string; patientId: string; modality: string; bodyPart: string; performedAt: Date; indication: string | null };
const LABEL = { id: true, patientId: true, modality: true, bodyPart: true, performedAt: true, indication: true } as const;
const sealOf = (study: Label, file: { mime: string; bytes: Uint8Array; sopInstanceUid?: string | null; instanceNumber?: number | null }) =>
  mac("scan", JSON.stringify([study.patientId, study.id, study.modality, study.bodyPart, study.performedAt.toISOString(), study.indication, file.mime, file.sopInstanceUid ?? null, file.instanceNumber ?? null, createHash("sha256").update(file.bytes).digest("hex")]));

/** One stored file, read from the database. A large one waits its turn: while it is read the server holds it several times over. */
const storedFile = (id: string, sizeBytes: number) => {
  const read = () => db.imagingImage.findUnique({ where: { id }, select: STORED });
  return sizeBytes >= LARGE_DICOM_BYTES ? inTurn("scan-out", read) : read();
};

type Stored = { id: string; mime: string; bytes: Uint8Array; seal: string | null; sopInstanceUid: string | null; instanceNumber: number | null };
const STORED = { id: true, mime: true, bytes: true, seal: true, sopInstanceUid: true, instanceNumber: true } as const;

/** Refuses a stored file that does not carry the fingerprint of what was filed. Nothing of it is shown or sent on, and a file with no fingerprint is not given one here. */
async function assertIntact(actor: Actor, study: Label, img: Stored) {
  if (img.seal !== null && img.seal === sealOf(study, img)) return;
  await audit(actor, { type: "read", action: "imaging.image.mismatch", resourceType: "ImagingStudy", resourceId: study.id, patientId: study.patientId, outcome: "failure", detail: `image ${img.id} ${img.seal === null ? "has no fingerprint" : "does not match its fingerprint"} and was not shown` });
  throw new AppError("This image could not be matched to the fingerprint taken when it was filed, so it is not shown. Tell the administrator: the file may have changed in storage.", 409);
}

const SEALED = "imaging.seal";
/**
 * Run at server start. Files filed before fingerprints were kept (version 1.42) get theirs here, once, and the audit trail
 * keeps an entry. While that entry is there a file without a fingerprint is never given one: it is refused when opened,
 * and each later start says so in the server's log. The limit: someone who can write the database, and removes that entry
 * together with every entry after it, gets files without a fingerprint accepted at the next start. Only a receipt of the
 * audit trail kept outside the database shows that.
 * `again` (SEAL_SCANS_AGAIN=yes, set by whoever runs the server, outside the database) takes every file's fingerprint
 * anew. It is the way back after DATA_KEY was lost or changed, and it accepts every stored file as it now is.
 * A file the database cannot read is left as it is, so it stays refused, and is counted.
 */
export async function sealStoredFiles(again: boolean): Promise<number> {
  mustBeFlags(again);
  const entry = (action: string, outcomeDescription: string) => appendAudit({ type: "update", action, userName: "server start-up (image fingerprints)", resourceType: "ImagingImage", outcome: "success", outcomeDescription });
  if (!again && (await db.auditEvent.findFirst({ where: { action: SEALED }, select: { id: true } }))) {
    const without = await db.imagingImage.count({ where: { seal: null } });
    if (without) console.error(`${without} stored image(s) have no fingerprint, although fingerprints were taken at an earlier start. They are refused when opened. See docs/RADIOLOGY.md, "The fingerprint of a stored file".`);
    return 0;
  }
  const which = again ? {} : { seal: null };
  const total = await db.imagingImage.count({ where: which });
  if (total) console.log(`Taking the fingerprint of ${total} stored image(s). The app answers once this is done.`);
  if (again) await entry("imaging.seal.again", `SEAL_SCANS_AGAIN is set: the fingerprint of every stored image (${total}) is being taken again, each accepted as it now is`);
  let count = 0, differed = 0, unreadable = 0;
  for (let after = ""; ;) {
    const next = await db.imagingImage.findFirst({ where: { ...which, id: { gt: after } }, orderBy: { id: "asc" }, select: { id: true } });
    if (!next) break;
    after = next.id;
    try {
      const im = await db.imagingImage.findUnique({ where: { id: next.id }, select: { ...STORED, study: { select: LABEL } } }); // one file in memory at a time
      if (!im) continue;
      const now = sealOf(im.study, im);
      if (im.seal !== null && im.seal !== now) differed++;
      count += (await db.imagingImage.updateMany({ where: { ...which, id: im.id }, data: { seal: now } })).count;
    } catch {
      unreadable++;
    }
  }
  const said = `${again ? `SEAL_SCANS_AGAIN: fingerprints taken again for ${count} stored image(s); ${differed} did not match the fingerprint they had` : `fingerprints taken for ${count} image(s) filed before fingerprints were kept`}${unreadable ? `; ${unreadable} could not be read and stay refused` : ""}`;
  await entry(SEALED, said);
  if (total) console.log(`Image fingerprints: ${said}.`);
  return count;
}

/**
 * The most image data, counted unpacked, that one request may ask the server to read: a little over what 200 single
 * pictures of 8 MB come to. Every frame of a clip counts, so a small file that claims thousands of large frames is
 * refused before they are unpacked.
 */
export const MAX_UNPACKED_A_REQUEST = 2 * 1024 ** 3;

/**
 * Reads each file in turn, and lets other requests have a turn between two pictures: unpacking one large packed picture
 * can take about half a second, and a request may hold 200. A file is opened once, and every frame of a clip is read
 * before the file is kept, so a clip that is filed can be played to its end. The first file that cannot be read
 * refuses them all.
 */
async function readAll(files: Uint8Array[], called: "File" | "Image"): Promise<ParsedDicom[]> {
  const parsed: ParsedDicom[] = [], turn = () => new Promise((next) => setImmediate(next));
  let unpacked = 0;
  for (const [n, bytes] of files.entries()) {
    let frame = 0, clip = false;
    try {
      const file = openDicom(bytes), { meta } = file;
      clip = meta.frames > 1;
      // counted from the header, before a single picture of this file is unpacked
      unpacked += meta.frames * meta.rows * meta.columns * (meta.colour ? 3 : meta.bitsAllocated / 8);
      if (unpacked > MAX_UNPACKED_A_REQUEST) throw new AppError(`${called} ${n + 1}: with this one, the files hold more image data than one upload may carry (2 GB once unpacked). Send fewer files at a time, or a shorter clip.`, 400);
      for (; frame < meta.frames; frame++) { if (frame) await turn(); file.frame(frame); }
      parsed.push({ bytes, meta });
    } catch (e) {
      if (e instanceof AppError) throw e;
      throw new AppError(`${called} ${n + 1}${clip ? `, frame ${frame + 1}` : ""}: ${e instanceof DicomError ? e.message : "could not be read."}`, 400);
    }
    await turn();
  }
  return parsed;
}

/** Stores the images of one study under one patient. Callers have authorized, confirmed the patient and bounded the sizes. */
async function fileStudy(actor: Actor, patientId: string, parsed: ParsedDicom[], action: string, again = false): Promise<{ id: string; stored: number; skipped: number }> {
  const first = parsed[0].meta;
  const elsewhere = await db.imagingStudy.findFirst({ where: { studyInstanceUid: first.studyInstanceUid, patientId: { not: patientId } }, select: { id: true } });
  if (elsewhere) throw new AppError("This study is already filed under another patient. Nothing was stored.", 409);
  const existing = await db.imagingStudy.findFirst({ where: { patientId, studyInstanceUid: first.studyInstanceUid }, select: { ...LABEL, status: true, images: { select: { sopInstanceUid: true } } } });
  if (existing?.status === "REPORTED") throw new AppError("This study has been reported, so no images can be added to it.", 409);
  const have = new Set(existing?.images.map((i) => i.sopInstanceUid));
  const fresh = parsed.filter((p, n) => !have.has(p.meta.sopInstanceUid) && parsed.findIndex((q) => q.meta.sopInstanceUid === p.meta.sopInstanceUid) === n);
  if (have.size + fresh.length > MAX_DICOM_INSTANCES) throw new AppError(`A study can hold ${MAX_DICOM_INSTANCES} images here. For larger studies, upload the key series.`, 400);
  const images = fresh.map(({ bytes, meta: m }) => ({
    // the same memory, not a copy: a file may be 64 MB
    mime: "application/dicom", bytes: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), sizeBytes: bytes.length, sopInstanceUid: m.sopInstanceUid, seriesUid: m.seriesUid, instanceNumber: m.instanceNumber === undefined ? null : Math.trunc(m.instanceNumber),
    meta: { rows: m.rows, columns: m.columns, sliceThickness: m.sliceThickness ?? null, pixelSpacing: m.pixelSpacing ?? null }, // nothing that names the patient
  }));
  const performedAt = first.studyDate && new Date(first.studyDate) <= new Date() ? new Date(first.studyDate) : new Date();
  let stored = fresh.length;
  // Written in the filing's own transaction, last: images are never on a chart without the entry that says who filed them
  const filed = (tx: Prisma.TransactionClient, id: string) =>
    audit(actor, { type: "create", action, resourceType: "ImagingStudy", resourceId: id, patientId, detail: `${first.modality || "unknown modality"}: ${stored} image(s) stored, ${parsed.length - stored} already on file` }, tx);
  const study = existing
    ? await db.$transaction(async (tx) => {
      // Takes the study's row lock, so images cannot slip into a study while its report is being signed
      const open = await tx.imagingStudy.updateMany({ where: { id: existing.id, status: "AWAITING_REPORT" }, data: { status: "AWAITING_REPORT" } });
      if (!open.count) throw new AppError("This study has just been reported or removed, so no images were added to it.", 409);
      // Looked for again now that the lock is held: another upload may have added images since, the same ones or others
      const now = new Set((await tx.imagingImage.findMany({ where: { studyId: existing.id }, select: { sopInstanceUid: true } })).map((i) => i.sopInstanceUid));
      const add = images.filter((i) => !now.has(i.sopInstanceUid));
      if (now.size + add.length > MAX_DICOM_INSTANCES) throw new AppError(`A study can hold ${MAX_DICOM_INSTANCES} images here. For larger studies, upload the key series.`, 400);
      stored = (await tx.imagingImage.createMany({ data: add.map((i) => ({ ...i, studyId: existing.id, seal: sealOf(existing, i) })), skipDuplicates: true })).count;
      await filed(tx, existing.id);
      return existing;
    }, { timeout: 30_000 })
    // The study first, then its images: an image's fingerprint names the study it is filed in
    : await db.$transaction(async (tx) => {
      const made = await tx.imagingStudy.create({
        data: {
          patientId, source: "DICOM", studyInstanceUid: first.studyInstanceUid, accessionNumber: first.accessionNumber.slice(0, 64) || null, modality: DICOM_MODALITY[first.modality] ?? "OTHER",
          bodyPart: (first.bodyPart || first.description || "Not stated").slice(0, 80), indication: first.description.slice(0, 300) || null, performedAt, uploadedById: actor.id,
        },
        select: LABEL, // as stored: the fingerprint is taken of exactly that
      });
      await tx.imagingImage.createMany({ data: images.map((i) => ({ ...i, studyId: made.id, seal: sealOf(made, i) })) });
      await filed(tx, made.id);
      return made;
    }, { timeout: 30_000 }).catch((e: { code?: string; meta?: { target?: unknown } }) => {
      // studyInstanceUid is unique in the database: the same new study uploaded twice at the same moment is filed once.
      // Only that column: the audit entry is written in there too, and a fault of its own is not "being filed by another upload"
      if (e.code === "P2002" && String(e.meta?.target ?? "").includes("studyInstanceUid")) return null;
      throw e;
    });
  if (!study) {
    // The other upload has filed the study by now (often this upload's own first sending, whose answer was lost):
    // these images are added to it, or skipped if it holds them. Once; if that meets the same again, say so.
    if (again) throw new AppError("This study is being filed by another upload right now. Reload the page, then add any images still missing.", 409);
    return fileStudy(actor, patientId, parsed, action, true);
  }
  return { id: study.id, stored, skipped: parsed.length - stored };
}

/** The scanner gateway or PACS that sends studies over DICOMweb. It can only file images; it reads nothing. */
export const DICOM_INTERFACE: Actor = { id: "dicom-interface", name: "Imaging interface (DICOMweb)", role: "NURSE" }; // the smallest staff role that may file images; the constant is used only by the receive route

/**
 * Files a study sent by a machine (DICOMweb STOW-RS). There is no person to confirm the patient, so every image must
 * carry both the record number and the date of birth, and both must match one patient: two identifiers, as for
 * laboratory messages. One study per request; anything that cannot be filed faithfully refuses the whole request.
 */
export async function receiveDicom(actor: Actor, files: Uint8Array[]) {
  authorize(actor, "imaging:write");
  if (files.length < 1) throw new AppError("The request holds no DICOM files.", 400);
  if (files.length > MAX_DICOM_INSTANCES) throw new AppError(`Send at most ${MAX_DICOM_INSTANCES} images in one request.`, 400);
  if (files.some((f) => f.length > MAX_DICOM_BYTES)) throw fileTooLarge();
  const parsed = await readAll(files, "Image");
  const first = parsed[0].meta;
  if (parsed.some((p) => p.meta.studyInstanceUid !== first.studyInstanceUid)) throw new AppError("Send one study in each request.", 400);
  if (!first.patientId || !first.patientBirthDate || parsed.some((p) => p.meta.patientId !== first.patientId || p.meta.patientBirthDate !== first.patientBirthDate)) throw new AppError("Every image must carry the same patient number (0010,0020) and date of birth (0010,0030). Nothing was stored.", 400);
  const patient = await db.patient.findFirst({ where: { mrn: first.patientId, deletedAt: null }, select: { id: true, dateOfBirth: true } });
  if (!patient || patient.dateOfBirth.toISOString().slice(0, 10) !== first.patientBirthDate) {
    await audit(actor, { type: "create", action: "imaging.dicom.receive", resourceType: "ImagingStudy", outcome: "failure", detail: "patient not matched" });
    throw new AppError("No patient matches both the record number and the date of birth in these images. Nothing was stored.", 409);
  }
  const r = await fileStudy(actor, patient.id, parsed, "imaging.dicom.receive");
  return { ...r, studyInstanceUid: first.studyInstanceUid, instances: parsed.map((p) => ({ sopClassUid: p.meta.sopClassUid, sopInstanceUid: p.meta.sopInstanceUid })) };
}


const studyInput = z.object({
  modality: z.enum(["XR", "CT", "MR", "US", "OTHER"]),
  bodyPart: z.string().trim().min(2, "Say which part of the body").max(80),
  indication: z.string().trim().max(300).optional().transform((v) => v || undefined),
  performedAt: pastDate,
});

export async function uploadStudy(actor: Actor, patientId: string, raw: unknown, files: { size: number; arrayBuffer(): Promise<ArrayBuffer> }[]) {
  authorize(actor, "imaging:write");
  mustBeIds(patientId);
  const i = studyInput.parse(raw);
  const chosen = files.filter((f) => f.size > 0);
  if (chosen.length < 1 || chosen.length > MAX_IMAGES) throw new AppError(`Choose 1 to ${MAX_IMAGES} images.`, 400);
  await assertChartAccess(actor, patientId);
  if (chosen.some((f) => f.size > MAX_IMAGE_BYTES)) throw new AppError("Each image must be 5 MB or smaller.", 400);
  if (!(await db.patient.findFirst({ where: { id: patientId, deletedAt: null }, select: { id: true } }))) throw notFound("Patient not found.");
  const images = await Promise.all(chosen.map(async (f) => {
    const bytes = Buffer.from(await f.arrayBuffer());
    const mime = imageType(bytes);
    if (!mime) throw new AppError("Only PNG and JPEG pictures can be stored. Export the image from the viewer as JPEG, or photograph the film.", 400);
    return { mime, bytes, sizeBytes: bytes.length };
  }));
  const study = await db.$transaction(async (tx) => {
    const made = await tx.imagingStudy.create({ data: { patientId, ...i, uploadedById: actor.id }, select: LABEL });
    await tx.imagingImage.createMany({ data: images.map((im) => ({ ...im, studyId: made.id, seal: sealOf(made, im) })) });
    // with the pictures or not at all, as for DICOM files
    await audit(actor, { type: "create", action: "imaging.upload", resourceType: "ImagingStudy", resourceId: made.id, patientId, detail: `${i.modality}, ${images.length} image(s)` }, tx);
    return { id: made.id };
  }, { timeout: 30_000 });
  return study;
}

export async function listStudies(actor: Actor, patientId: string) {
  authorize(actor, "imaging:read");
  mustBeIds(patientId);
  await assertChartAccess(actor, patientId);
  await audit(actor, { type: "read", action: "imaging.view", resourceType: "ImagingStudy", patientId });
  return db.imagingStudy.findMany({ where: { patientId, patient: { deletedAt: null } }, orderBy: { performedAt: "desc" }, take: 30, include: { images: { select: { id: true }, orderBy: [{ instanceNumber: "asc" }, { createdAt: "asc" }, { id: "asc" }] } } });
}

/** One stored picture, for the image route. */
// Scrolling a series loads every slice, several at once: one entry per person per study every ten minutes, instead of hundreds for one look.
// Requests that arrive together share one check, so they cannot each find "nothing logged yet" and each write an entry.
// If the entry cannot be written, every one of those requests fails and no image is served.
const viewing = new Map<string, Promise<void>>();
function seriesViewed(actor: Actor, studyId: string, patientId: string) {
  const key = `${actor.id}:${studyId}`;
  let check = viewing.get(key);
  if (!check) {
    check = (async () => {
      const seen = await db.auditEvent.findFirst({ where: { userId: actor.id, action: "imaging.image.view", resourceId: studyId, occurredAt: { gt: new Date(Date.now() - 600_000) } }, select: { id: true } });
      if (!seen) await audit(actor, { type: "read", action: "imaging.image.view", resourceType: "ImagingStudy", resourceId: studyId, patientId });
    })().finally(() => viewing.delete(key));
    viewing.set(key, check);
  }
  return check;
}

export async function imageBytes(actor: Actor, imageId: string) {
  authorize(actor, "imaging:read");
  mustBeIds(imageId);
  // Where the image is filed first, and the file itself only for someone who may open that chart
  const at = await db.imagingImage.findFirst({ where: { id: imageId, study: { patient: { deletedAt: null } } }, select: { sizeBytes: true, study: { select: LABEL } } });
  if (!at) throw notFound("Image not found.");
  await assertChartAccess(actor, at.study.patientId);
  const img = await storedFile(imageId, at.sizeBytes);
  if (!img) throw notFound("Image not found.");
  await assertIntact(actor, at.study, img);
  if (img.mime === "application/dicom") await seriesViewed(actor, at.study.id, at.study.patientId);
  else await audit(actor, { type: "read", action: "imaging.image.view", resourceType: "ImagingStudy", resourceId: at.study.id, patientId: at.study.patientId });
  return { mime: img.mime, bytes: img.bytes };
}

/** A picture filed against the wrong patient can be removed until it has been reported. */
export async function removeStudy(actor: Actor, id: string) {
  authorize(actor, "imaging:write");
  mustBeIds(id);
  const study = await db.imagingStudy.findUnique({ where: { id }, select: { patientId: true, status: true } });
  if (!study) throw notFound("Study not found.");
  await assertChartAccess(actor, study.patientId);
  if (study.status === "REPORTED") throw new AppError("A reported study cannot be removed.", 409);
  await db.$transaction(async (tx) => {
    // Conditional: a study signed in this instant stays. With its entry or not at all: a removal cannot be repeated to record it
    const { count } = await tx.imagingStudy.deleteMany({ where: { id, status: "AWAITING_REPORT" } });
    if (!count) throw new AppError("This study has just been reported or removed, so it was not removed now.", 409);
    await audit(actor, { type: "delete", action: "imaging.remove", resourceType: "ImagingStudy", resourceId: id, patientId: study.patientId }, tx);
  }, { timeout: 30_000 });
}

const reportInput = z.object({ findings: z.string().trim().max(6000), impression: z.string().trim().max(2000) });

export async function saveImagingReport(actor: Actor, id: string, raw: unknown, sign: boolean) {
  authorize(actor, "imaging:report");
  // checked here too, not only in the action: in this function an object in the id's place would mean every record
  [id, sign] = [textId.parse(id), z.boolean().parse(sign)];
  const i = reportInput.parse(raw);
  if (sign && (i.findings.length < 10 || i.impression.length < 3)) throw new AppError("A signed report needs findings and an impression.", 400);
  const study = await db.imagingStudy.findFirst({ where: { id, patient: { deletedAt: null } }, select: { patientId: true } });
  if (!study) throw notFound("Study not found.");
  await assertChartAccess(actor, study.patientId);
  await db.$transaction(async (tx) => {
    // Conditional write: a signed report is final, even if two people save at once
    const { count } = await tx.imagingStudy.updateMany({
      where: { id, status: "AWAITING_REPORT", patient: { deletedAt: null } },
      data: { findings: i.findings, impression: i.impression, ...(sign ? { status: "REPORTED", reportedById: actor.id, reportedByName: actor.name, reportedAt: new Date() } : {}) },
    });
    if (!count) throw new AppError("This study is already reported, or no longer exists.", 409);
    // with the report or not at all: a signing cannot be repeated to record it
    await audit(actor, { type: "update", action: sign ? "imaging.report.sign" : "imaging.report.draft", resourceType: "ImagingStudy", resourceId: id, patientId: study.patientId }, tx);
  }, { timeout: 30_000 }); // as for filing: it may wait for the study's row while images are being added to it
}

export const visionModel = () => env().AI_VISION_MODEL || null;

/** Ask the image model for a first description. Returns null when the model is unavailable. The study is marked so the signed report says a draft was used. */
export async function draftImagingReport(actor: Actor, id: string) {
  authorize(actor, "imaging:report");
  mustBeIds(id);
  authorize(actor, "ai:use");
  if (!visionModel()) throw new AppError("No image model is configured for this clinic (AI_VISION_MODEL). Write the report directly.", 400);
  const study = await db.imagingStudy.findFirst({ where: { id, status: "AWAITING_REPORT", patient: { deletedAt: null } }, include: { images: { orderBy: [{ instanceNumber: "asc" }, { createdAt: "asc" }, { id: "asc" }], select: { id: true, sizeBytes: true } } } });
  if (!study) throw notFound("Study not found or already reported.");
  await assertChartAccess(actor, study.patientId);
  // Up to three images, evenly spread through the study. A DICOM slice is shown to the model as a picture in the window stored in the file.
  const chosen = study.images.length <= MAX_IMAGES ? study.images : [0, 0.5, 1].map((f) => study.images[Math.round(f * (study.images.length - 1))]);
  let clips = 0;
  const pictures: string[] = [];
  for (const one of chosen) { // only the chosen images are loaded, and one at a time: each may be a large file
    const im = await storedFile(one.id, one.sizeBytes);
    if (!im) throw notFound("Study not found or already reported.");
    await assertIntact(actor, study, im); // a changed file is not sent to the model either
    if (im.mime !== "application/dicom") { pictures.push(`data:${im.mime};base64,${Buffer.from(im.bytes).toString("base64")}`); continue; }
    const { meta, pixels } = (() => { try { return readDicom(new Uint8Array(im.bytes)); } catch (e) { throw new AppError(e instanceof DicomError ? e.message : "An image of this study could not be read.", 400); } })();
    if (meta.frames > 1) clips++;
    const w = meta.colour ? null : defaultWindow(pixels, meta);
    pictures.push(`data:image/png;base64,${(w ? greyPng(windowImage(pixels, meta, w.center, w.width), meta.columns, meta.rows) : greyPng(pixels as Uint8Array, meta.columns, meta.rows, 3)).toString("base64")}`);
  }
  const answer = await imagingDraft({ userId: actor.id, patientId: study.patientId }, { modality: MODALITIES[study.modality as keyof typeof MODALITIES] ?? study.modality, bodyPart: study.bodyPart, indication: study.indication ?? undefined }, pictures);
  await audit(actor, { type: "ai", action: "imaging.report.ai-draft", resourceType: "ImagingStudy", resourceId: id, patientId: study.patientId, outcome: answer ? "success" : "failure", detail: answer ? `${answer.value.cautions.length} caution(s)` : "model unavailable" });
  if (!answer) return null;
  await db.imagingStudy.update({ where: { id }, data: { aiDrafted: true } });
  // The model is shown one picture of a file. The physician who reads its draft must know that it did not see a clip move.
  return { ...answer.value, cautions: clips ? [...answer.value.cautions, "Only the first frame of each clip was shown to the model: nothing in this draft is about movement or about the later frames."] : answer.value.cautions, model: answer.model, aiId: answer.id };
}
