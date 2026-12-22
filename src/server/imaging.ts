// Imaging: photographs or exported pictures of X-rays, scans and ultrasound are filed against the patient,
// viewed by clinicians and reported by a physician. An AI draft is optional, off unless an image model is
// configured, and never becomes a report without a physician editing and signing it.
import { z } from "zod";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { audit } from "@/lib/audit";
import { authorize, type Actor } from "@/lib/auth/session";
import { AppError, notFound } from "@/lib/errors";
import { imagingDraft } from "@/lib/ai/tasks";
import { imageType } from "@/lib/image";
import { pastDate } from "./clinical";
import { assertChartAccess } from "./access";

export const MODALITIES = { XR: "X-ray", CT: "CT", MR: "MRI", US: "Ultrasound", OTHER: "Other" } as const;
// shortcut: pictures are kept in the database (3 per study, 5 MB each), fine for a clinic; move to object storage with DICOM when a PACS is connected
export const MAX_IMAGES = 3;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const studyInput = z.object({
  modality: z.enum(["XR", "CT", "MR", "US", "OTHER"]),
  bodyPart: z.string().trim().min(2, "Say which part of the body").max(80),
  indication: z.string().trim().max(300).optional().transform((v) => v || undefined),
  performedAt: pastDate,
});

export async function uploadStudy(actor: Actor, patientId: string, raw: unknown, files: { size: number; arrayBuffer(): Promise<ArrayBuffer> }[]) {
  authorize(actor, "imaging:write");
  const i = studyInput.parse(raw);
  const chosen = files.filter((f) => f.size > 0);
  if (chosen.length < 1 || chosen.length > MAX_IMAGES) throw new AppError(`Choose 1 to ${MAX_IMAGES} images.`, 400);
  if (chosen.some((f) => f.size > MAX_IMAGE_BYTES)) throw new AppError("Each image must be 5 MB or smaller.", 400);
  if (!(await db.patient.findFirst({ where: { id: patientId, deletedAt: null }, select: { id: true } }))) throw notFound("Patient not found.");
  const images = await Promise.all(chosen.map(async (f) => {
    const bytes = Buffer.from(await f.arrayBuffer());
    const mime = imageType(bytes);
    if (!mime) throw new AppError("Only PNG and JPEG pictures can be stored. Export the image from the viewer as JPEG, or photograph the film.", 400);
    return { mime, bytes, sizeBytes: bytes.length };
  }));
  const study = await db.imagingStudy.create({ data: { patientId, ...i, uploadedById: actor.id, images: { create: images } }, select: { id: true } });
  await audit(actor, { type: "create", action: "imaging.upload", resourceType: "ImagingStudy", resourceId: study.id, patientId, detail: `${i.modality}, ${images.length} image(s)` });
  return study;
}

export async function listStudies(actor: Actor, patientId: string) {
  authorize(actor, "imaging:read");
  await assertChartAccess(actor, patientId);
  await audit(actor, { type: "read", action: "imaging.view", resourceType: "ImagingStudy", patientId });
  return db.imagingStudy.findMany({ where: { patientId, patient: { deletedAt: null } }, orderBy: { performedAt: "desc" }, take: 30, include: { images: { select: { id: true }, orderBy: { createdAt: "asc" } } } });
}

/** One stored picture, for the image route. */
export async function imageBytes(actor: Actor, imageId: string) {
  authorize(actor, "imaging:read");
  const img = await db.imagingImage.findFirst({ where: { id: imageId, study: { patient: { deletedAt: null } } }, select: { mime: true, bytes: true, study: { select: { id: true, patientId: true } } } });
  if (!img) throw notFound("Image not found.");
  await assertChartAccess(actor, img.study.patientId);
  await audit(actor, { type: "read", action: "imaging.image.view", resourceType: "ImagingStudy", resourceId: img.study.id, patientId: img.study.patientId });
  return { mime: img.mime, bytes: img.bytes };
}

/** A picture filed against the wrong patient can be removed until it has been reported. */
export async function removeStudy(actor: Actor, id: string) {
  authorize(actor, "imaging:write");
  const study = await db.imagingStudy.findUnique({ where: { id }, select: { patientId: true, status: true } });
  if (!study) throw notFound("Study not found.");
  if (study.status === "REPORTED") throw new AppError("A reported study cannot be removed.", 409);
  await db.imagingStudy.delete({ where: { id } });
  await audit(actor, { type: "delete", action: "imaging.remove", resourceType: "ImagingStudy", resourceId: id, patientId: study.patientId });
}

const reportInput = z.object({ findings: z.string().trim().max(6000), impression: z.string().trim().max(2000) });

export async function saveImagingReport(actor: Actor, id: string, raw: unknown, sign: boolean) {
  authorize(actor, "imaging:report");
  const i = reportInput.parse(raw);
  if (sign && (i.findings.length < 10 || i.impression.length < 3)) throw new AppError("A signed report needs findings and an impression.", 400);
  // Conditional write: a signed report is final, even if two people save at once
  const { count } = await db.imagingStudy.updateMany({
    where: { id, status: "AWAITING_REPORT", patient: { deletedAt: null } },
    data: { findings: i.findings, impression: i.impression, ...(sign ? { status: "REPORTED", reportedById: actor.id, reportedByName: actor.name, reportedAt: new Date() } : {}) },
  });
  if (!count) throw new AppError("This study is already reported, or no longer exists.", 409);
  const study = await db.imagingStudy.findUniqueOrThrow({ where: { id }, select: { patientId: true } });
  await audit(actor, { type: "update", action: sign ? "imaging.report.sign" : "imaging.report.draft", resourceType: "ImagingStudy", resourceId: id, patientId: study.patientId });
}

export const visionModel = () => env().AI_VISION_MODEL || null;

/** Ask the image model for a first description. Returns null when the model is unavailable. The study is marked so the signed report says a draft was used. */
export async function draftImagingReport(actor: Actor, id: string) {
  authorize(actor, "imaging:report");
  authorize(actor, "ai:use");
  if (!visionModel()) throw new AppError("No image model is configured for this clinic (AI_VISION_MODEL). Write the report directly.", 400);
  const study = await db.imagingStudy.findFirst({ where: { id, status: "AWAITING_REPORT", patient: { deletedAt: null } }, include: { images: { orderBy: { createdAt: "asc" }, take: MAX_IMAGES } } });
  if (!study) throw notFound("Study not found or already reported.");
  const answer = await imagingDraft({ userId: actor.id, patientId: study.patientId }, { modality: MODALITIES[study.modality as keyof typeof MODALITIES] ?? study.modality, bodyPart: study.bodyPart, indication: study.indication ?? undefined }, study.images.map((im) => `data:${im.mime};base64,${Buffer.from(im.bytes).toString("base64")}`));
  await audit(actor, { type: "ai", action: "imaging.report.ai-draft", resourceType: "ImagingStudy", resourceId: id, patientId: study.patientId, outcome: answer ? "success" : "failure", detail: answer ? `${answer.value.cautions.length} caution(s)` : "model unavailable" });
  if (!answer) return null;
  await db.imagingStudy.update({ where: { id }, data: { aiDrafted: true } });
  return { ...answer.value, model: answer.model };
}
