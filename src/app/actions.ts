"use server";

// Thin adapters between forms and the service layer. Authorization, validation and audit
// logging all happen inside the services; nothing here should make a decision.
import { after } from "next/server";
import { redirect } from "next/navigation";
import { attempt, type ActionState } from "@/lib/action";
import { refused } from "@/lib/bound";
import type { SafetyAlert } from "@/lib/clinical/medSafety";
import type { Brief, Fact, SoapDraft } from "@/lib/ai/tasks";
import type { Triage } from "@/lib/ai/triage";
import * as patients from "@/server/patients";
import * as clinical from "@/server/clinical";
import * as notes from "@/server/notes";
import * as appointments from "@/server/appointments";
import * as messages from "@/server/messages";
import * as admin from "@/server/admin";
import * as portal from "@/server/portal";
import * as knowledge from "@/server/knowledge";
import * as lab from "@/server/lab";
import * as pharmacy from "@/server/pharmacy";
import * as purchasing from "@/server/purchasing";
import * as imaging from "@/server/imaging";
import type { ImagingDraft } from "@/components/chart/ImagingReport";
import type { LetterOutcome } from "@/components/chart/letter-editor";
import * as inpatient from "@/server/inpatient";
import * as nursing from "@/server/nursing";
import * as theatre from "@/server/theatre";
import * as referrals from "@/server/referrals";
import * as access from "@/server/access";
import * as ai from "@/server/ai";
import * as billing from "@/server/billing";
import * as formulary from "@/server/formulary";
import * as abdm from "@/server/abdm";
import * as consent from "@/server/consent";
import * as deaths from "@/server/deaths";
import * as recall from "@/server/recall";

type S<T = unknown> = ActionState<T>;
const fields = (fd: FormData) => Object.fromEntries(fd);
const chart = (id: string) => `/patients/${id}`;

// ─── Patients ─────────────────────────────────────────────────────────────────
export async function createPatientAction(_: S, fd: FormData): Promise<S> {
  const r = await attempt((a) => patients.createPatient(a, fields(fd)));
  if (r.ok && r.data) redirect(chart(r.data.id));
  return { error: r.error };
}
export const updatePatientAction = async (id: string, _: S, fd: FormData): Promise<S> =>
  refused(id) ?? attempt((a) => patients.updatePatient(a, id, fields(fd)), { revalidate: chart(id), message: "Details saved." });
export const recordMessageConsentAction = async (id: string, _: S, fd: FormData): Promise<S> =>
  refused(id) ?? attempt((a) => consent.recordMessageConsent(a, id, fields(fd)), { revalidate: chart(id), message: "Answer recorded." });
export const setOwnMessageConsentAction = async (channel: string, answer: string): Promise<S> =>
  refused(channel, answer) ?? attempt((a) => consent.setOwnMessageConsent(a, { channel, answer }), { revalidate: "/portal" });
export const startAbhaCheckAction = async (id: string): Promise<S<{ txnId: string; hint: string }>> => refused(id) ?? attempt((a) => abdm.startAbhaCheck(a, id));
export const finishAbhaCheckAction = async (id: string, _: S, fd: FormData): Promise<S<{ differences: string[]; practice: boolean }>> =>
  refused(id) ?? attempt((a) => abdm.finishAbhaCheck(a, id, fields(fd)), { revalidate: chart(id) });

// ─── Chart ────────────────────────────────────────────────────────────────────
export const recordVitalsAction = async (id: string, _: S, fd: FormData): Promise<S> =>
  refused(id) ?? attempt((a) => clinical.recordVitals(a, id, fields(fd)), { revalidate: chart(id), message: "Vitals recorded." });
export const addConditionAction = async (id: string, _: S, fd: FormData): Promise<S> =>
  refused(id) ?? attempt((a) => clinical.addCondition(a, id, fields(fd)), { revalidate: chart(id) });
export const resolveConditionAction = async (id: string, conditionId: string): Promise<S> =>
  refused(id, conditionId) ?? attempt((a) => clinical.resolveCondition(a, conditionId), { revalidate: chart(id) });
export const addAllergyAction = async (id: string, _: S, fd: FormData): Promise<S> =>
  refused(id) ?? attempt((a) => clinical.addAllergy(a, id, fields(fd)), { revalidate: chart(id) });
export const removeAllergyAction = async (id: string, allergyId: string): Promise<S> =>
  refused(id, allergyId) ?? attempt((a) => clinical.removeAllergy(a, allergyId), { revalidate: chart(id) });
export const addImmunizationAction = async (id: string, _: S, fd: FormData): Promise<S> =>
  refused(id) ?? attempt((a) => clinical.addImmunization(a, id, fields(fd)), { revalidate: chart(id) });
export const addLabAction = async (id: string, _: S, fd: FormData): Promise<S> =>
  refused(id) ?? attempt(async (a) => void (await clinical.addLabResult(a, id, fields(fd))), { revalidate: chart(id), message: "Result added." });
export const acknowledgeLabAction = async (labId: string): Promise<S> =>
  refused(labId) ?? attempt((a) => clinical.acknowledgeLab(a, labId), { revalidate: "/" });
export const stopMedicationAction = async (id: string, medicationId: string): Promise<S> =>
  refused(id, medicationId) ?? attempt((a) => clinical.stopMedication(a, medicationId), { revalidate: chart(id) });

export interface PrescribeOutcome {
  saved: boolean;
  alerts: SafetyAlert[];
  needsIdentity?: boolean;
}
export async function prescribeAction(id: string, _: S, fd: FormData): Promise<S<PrescribeOutcome>> {
  const no = refused(id);
  if (no) return no;
  const r = await attempt((a) => clinical.prescribe(a, id, fields(fd)), { revalidate: chart(id) });
  if (!r.ok || !r.data) return { error: r.error };
  return r.data.ok
    ? { ok: true, message: "Prescription saved.", data: { saved: true, alerts: r.data.alerts } }
    : { error: r.data.message, data: { saved: false, alerts: r.data.alerts, needsIdentity: r.data.needsIdentity } };
}

// ─── Notes and AI ─────────────────────────────────────────────────────────────
export interface DraftOutcome {
  draft: SoapDraft;
  model: string;
  aiId: string;
}
/** Speech to text for the scribe. The text comes back to the screen; nothing is saved. */
export async function transcribeAction(id: string, fd: FormData): Promise<S<{ text: string; model: string }>> {
  const no = refused(id);
  if (no) return no;
  const audio = fd.get("audio");
  const r = await attempt((a) => notes.transcribeDictation(a, id, audio instanceof File ? audio : null, fd.get("language")));
  if (!r.ok) return { error: r.error };
  if (!r.data) return { error: "The speech model did not answer. Type or paste the conversation instead." };
  return { ok: true, data: { text: r.data.text, model: r.data.model } };
}
export async function draftNoteAction(id: string, _: S, fd: FormData): Promise<S<DraftOutcome>> {
  const no = refused(id);
  if (no) return no;
  const r = await attempt((a) => notes.draftNote(a, id, fd.get("transcript")));
  if (!r.ok) return { error: r.error };
  if (!r.data) return { error: "The AI model is not available right now. You can still write the note by hand." };
  return { ok: true, data: { draft: r.data.value, model: r.data.model, aiId: r.data.id } };
}
export const saveNoteAction = async (id: string, _: S, fd: FormData): Promise<S> => {
  const no = refused(id);
  if (no) return no;
  const sign = fd.get("intent") === "sign";
  return attempt(async (a) => void (await notes.saveNote(a, id, fields(fd), sign)), { revalidate: chart(id), message: sign ? "Note signed." : "Draft saved." });
};
export const signNoteAction = async (id: string, noteId: string): Promise<S> => refused(id, noteId) ?? attempt((a) => notes.signNote(a, noteId), { revalidate: chart(id) });
export const discardDraftAction = async (id: string, noteId: string): Promise<S> => refused(id, noteId) ?? attempt((a) => notes.discardDraft(a, noteId), { revalidate: chart(id) });

export type BriefOutcome = Brief & { facts: Fact[]; model: string; aiId: string };
export async function briefAction(id: string): Promise<S<BriefOutcome>> {
  const no = refused(id);
  if (no) return no;
  const r = await attempt((a) => notes.briefChart(a, id));
  if (!r.ok) return { error: r.error };
  if (!r.data) return { error: "The AI model is not available right now. The chart below is complete without it." };
  return { ok: true, data: { ...r.data.value, facts: r.data.facts, model: r.data.model, aiId: r.data.id } };
}

// ─── Laboratory and pharmacy ──────────────────────────────────────────────────
export const orderLabsAction = async (id: string, _: S, fd: FormData): Promise<S> =>
  refused(id) ?? attempt(async (a) => void (await lab.orderLabs(a, id, { tests: fd.getAll("tests"), priority: fd.get("priority") ?? undefined, reason: fd.get("reason") ?? undefined })), { revalidate: chart(id), message: "Tests ordered. The laboratory can see the order now." });
export const cancelLabOrderAction = async (id: string, orderId: string): Promise<S> => refused(id, orderId) ?? attempt((a) => lab.cancelLabOrder(a, orderId), { revalidate: chart(id) });
export const markCollectedAction = async (orderId: string): Promise<S> => refused(orderId) ?? attempt((a) => lab.markCollected(a, orderId), { revalidate: "/lab" });
export async function enterLabResultsAction(orderId: string, _: S, fd: FormData): Promise<S> {
  const no = refused(orderId);
  if (no) return no;
  const r = await attempt((a) => lab.enterResults(a, orderId, fields(fd)), { revalidate: "/lab" });
  if (!r.ok || !r.data) return { error: r.error };
  const d = r.data;
  return { ok: true, message: `Saved ${d.saved} result(s)${d.abnormal ? `, ${d.abnormal} outside the reference range` : ""}${d.critical ? `. ${d.critical} CRITICAL: phone the ordering clinician now` : ""}.${d.closed ? " Order complete." : ""}` };
}
export async function importHl7Action(_: S, fd: FormData): Promise<S> {
  const r = await attempt((a) => lab.importHl7(a, fields(fd)), { revalidate: "/lab" });
  if (!r.ok || !r.data) return { error: r.error };
  const d = r.data;
  return { ok: true, message: `Imported ${d.imported} result(s)${d.reports ? ` and ${d.reports} report(s) in words for the physicians to read` : ""}${d.abnormal ? `, ${d.abnormal} outside the reference range` : ""}${d.critical ? `. ${d.critical} CRITICAL: phone the clinician now` : ""}.${d.linkedToOrder ? (d.orderStillOpen ? " Matched to an order; some of its tests are still awaited." : " Matched to an open order, now complete.") : ""}${d.skipped.length ? ` Not imported: ${d.skipped.join("; ")}.` : ""}` };
}
export const dispenseAction = async (requestId: string, _: S, fd: FormData): Promise<S> =>
  refused(requestId) ?? attempt((a) => pharmacy.dispense(a, requestId, fields(fd)), { revalidate: "/pharmacy", message: "Recorded." });

// ─── Imaging ──────────────────────────────────────────────────────────────────
const imagingTab = (id: string) => `/patients/${id}`;
export const uploadImagingAction = async (id: string, _: S, fd: FormData): Promise<S> =>
  refused(id) ?? attempt(async (a) => void (await imaging.uploadStudy(a, id, fields(fd), fd.getAll("images").filter((f): f is File => typeof f !== "string"))), { revalidate: imagingTab(id), message: "Study filed." });
export async function uploadDicomAction(id: string, _: S, fd: FormData): Promise<S> {
  const no = refused(id);
  if (no) return no;
  const r = await attempt((a) => imaging.uploadDicom(a, id, fields(fd), fd.getAll("files").filter((f): f is File => typeof f !== "string")), { revalidate: imagingTab(id) });
  return r.ok && r.data ? { ok: true, message: `${r.data.stored} image${r.data.stored === 1 ? "" : "s"} stored${r.data.skipped ? `, ${r.data.skipped} already on file` : ""}.` } : { error: r.error };
}
export const removeImagingAction = async (id: string, studyId: string): Promise<S> => refused(id, studyId) ?? attempt((a) => imaging.removeStudy(a, studyId), { revalidate: imagingTab(id) });
export const saveImagingReportAction = async (id: string, studyId: string, _: S, fd: FormData): Promise<S> => {
  const no = refused(id, studyId);
  if (no) return no;
  const sign = fd.get("intent") === "sign";
  return attempt((a) => imaging.saveImagingReport(a, studyId, fields(fd), sign), { revalidate: imagingTab(id), message: sign ? "Report signed." : "Draft saved." });
};
export async function draftImagingAction(studyId: string): Promise<S<ImagingDraft>> {
  const no = refused(studyId);
  if (no) return no;
  const r = await attempt((a) => imaging.draftImagingReport(a, studyId));
  if (!r.ok) return { error: r.error };
  if (!r.data) return { error: "The image model did not answer (not running, too slow, or not allowed to receive images). Write the report directly." };
  return { ok: true, data: r.data };
}

// ─── Wards, stays and referrals ───────────────────────────────────────────────
const care = (id: string) => `/patients/${id}`;
const letter = (r: S<{ id: string; value: { text: string; dropped: number }; model: string } | null>): S<LetterOutcome> =>
  !r.ok ? { error: r.error } : !r.data ? { error: "The AI model is not available right now. Write the letter directly." } : { ok: true, data: { ...r.data.value, model: r.data.model, aiId: r.data.id } };
export const createTheatreAction = async (_: S, fd: FormData): Promise<S> => attempt((a) => theatre.createTheatre(a, fields(fd)), { revalidate: "/theatre", message: "Theatre added." });
export const setTheatreActiveAction = async (id: string, active: boolean): Promise<S> => refused(id, active) ?? attempt((a) => theatre.setTheatreActive(a, id, active), { revalidate: "/theatre" });
export const bookOperationAction = async (patientId: string, _: S, fd: FormData): Promise<S> => refused(patientId) ?? attempt(async (a) => void (await theatre.bookOperation(a, patientId, fields(fd))), { revalidate: care(patientId), message: "Operation booked. It is on the theatre list for that day." });
export const moveOperationAction = async (id: string, _: S, fd: FormData): Promise<S> => refused(id) ?? attempt((a) => theatre.moveOperation(a, id, fields(fd)), { revalidate: "/theatre", message: "Operation moved." });
export const setAnaesthetistAction = async (id: string, _: S, fd: FormData): Promise<S> => refused(id) ?? attempt((a) => theatre.setAnaesthetist(a, id, fields(fd)), { revalidate: "/theatre", message: "Anaesthetist saved." });
export const cancelOperationAction = async (id: string, _: S, fd: FormData): Promise<S> => refused(id) ?? attempt((a) => theatre.cancelOperation(a, id, fields(fd)), { revalidate: "/theatre", message: "Operation cancelled." });
export const setPreparationAction = async (patientId: string, id: string, _: S, fd: FormData): Promise<ActionState<string>> => refused(patientId, id) ?? attempt((a) => theatre.setPreparation(a, id, fields(fd)), { revalidate: chart(patientId), message: "Saved. The patient reads this only on the portal, so tell them too." });
export const paperToldOnListAction = async (id: string): Promise<S> => refused(id) ?? attempt((a) => theatre.settlePaper(a, id, { how: "told" }), { revalidate: "/theatre", message: "Recorded." });
export const preparationSaidOnListAction = async (id: string, seen: string): Promise<S> => refused(id, seen) ?? attempt((a) => theatre.recordPreparationSaid(a, id, { how: "said", seen }), { revalidate: "/theatre/preparation", message: "Recorded." });
export const preparationCallAction = async (id: string, seen: string, _: S, fd: FormData): Promise<S> => refused(id, seen) ?? attempt((a) => theatre.recordPreparationCall(a, id, { ...fields(fd), seen }), { revalidate: "/theatre/preparation", message: "Call recorded." });
export const preparationSaidAction = async (patientId: string, id: string, how: string, seen: string): Promise<S> => refused(patientId, id, how, seen) ?? attempt((a) => theatre.recordPreparationSaid(a, id, { how, seen }), { revalidate: chart(patientId), message: how === "mistake" ? "Taken back." : "Recorded." });
export const paperToldAction = async (patientId: string, id: string): Promise<S> => refused(patientId, id) ?? attempt((a) => theatre.settlePaper(a, id, { how: "told" }), { revalidate: chart(patientId), message: "Recorded." });
export const paperNoneAction = async (patientId: string, id: string, seen: string): Promise<S> => refused(patientId, id, seen) ?? attempt((a) => theatre.settlePaper(a, id, { how: "none", seen }), { revalidate: chart(patientId), message: "Recorded." });
export const paperNoneOnListAction = async (id: string, seen: string): Promise<S> => refused(id, seen) ?? attempt((a) => theatre.settlePaper(a, id, { how: "none", seen }), { revalidate: "/theatre", message: "Recorded." });
export const paperMistakeAction = async (patientId: string, id: string, seen: string): Promise<S> => refused(patientId, id, seen) ?? attempt((a) => theatre.settlePaper(a, id, { how: "mistake", seen }), { revalidate: chart(patientId), message: "Taken back." });
export const paperMistakeOnListAction = async (id: string, seen: string): Promise<S> => refused(id, seen) ?? attempt((a) => theatre.settlePaper(a, id, { how: "mistake", seen }), { revalidate: "/theatre", message: "Taken back." });
export const paperHandedAction = async (patientId: string, id: string, seen: string, planned: string): Promise<S> => refused(patientId, id, seen, planned) ?? attempt((a) => theatre.settlePaper(a, id, { how: "sheet", seen, planned }), { revalidate: chart(patientId), message: "Recorded." });
export const saveOperationNoteAction = async (patientId: string, id: string, _: S, fd: FormData): Promise<ActionState<string>> => {
  const no = refused(patientId, id);
  if (no) return no;
  const sign = fd.get("intent") === "sign";
  return attempt((a) => theatre.saveOperationNote(a, id, fields(fd), sign), { revalidate: care(patientId), message: sign ? "Operation note signed." : "Draft saved." });
};
export const addToOperationNoteAction = async (patientId: string, id: string, _: S, fd: FormData): Promise<S> => refused(patientId, id) ?? attempt((a) => theatre.addToOperationNote(a, id, fields(fd)), { revalidate: care(patientId), message: "Added to the note." });
export const saveAnaestheticRecordAction = async (patientId: string, id: string, _: S, fd: FormData): Promise<ActionState<string>> => {
  const no = refused(patientId, id);
  if (no) return no;
  const sign = fd.get("intent") === "sign";
  return attempt((a) => theatre.saveAnaestheticRecord(a, id, fields(fd), sign), { revalidate: care(patientId), message: sign ? "Anaesthetic record signed." : "Draft saved." });
};
export const addToAnaestheticRecordAction = async (patientId: string, id: string, _: S, fd: FormData): Promise<S> => refused(patientId, id) ?? attempt((a) => theatre.addToAnaestheticRecord(a, id, fields(fd)), { revalidate: care(patientId), message: "Added to the record." });
export const recordCountAction = async (id: string, _: S, fd: FormData): Promise<S> => refused(id) ?? attempt((a) => theatre.recordCount(a, id, fields(fd)), { revalidate: "/theatre", message: "Count written down." });
export const voidCountAction = async (countId: string, _: S, fd: FormData): Promise<S> => refused(countId) ?? attempt((a) => theatre.voidCount(a, countId, fields(fd)), { revalidate: "/theatre", message: "Count struck out." });
export const recordImplantAction = async (id: string, _: S, fd: FormData): Promise<S> => refused(id) ?? attempt((a) => theatre.recordImplant(a, id, fields(fd)), { revalidate: "/theatre", message: "Implant recorded." });
export const voidImplantAction = async (implantId: string, _: S, fd: FormData): Promise<S> => refused(implantId) ?? attempt((a) => theatre.voidImplant(a, implantId, fields(fd)), { revalidate: "/theatre", message: "Implant withdrawn." });
export const operationStepAction = async (id: string, step: string, _: S, fd: FormData): Promise<S> => refused(id, step) ?? attempt((a) => theatre.recordStep(a, id, { ...fields(fd), step }), { revalidate: "/theatre", message: "Recorded." });
export const createWardAction = async (_: S, fd: FormData): Promise<S> => attempt((a) => inpatient.createWard(a, fields(fd)), { revalidate: "/wards", message: "Ward added." });
export const addBedsAction = async (wardId: string, _: S, fd: FormData): Promise<S> => refused(wardId) ?? attempt((a) => inpatient.addBeds(a, wardId, fields(fd)), { revalidate: "/wards", message: "Beds added." });
export const setBedStatusAction = async (bedId: string, status: string): Promise<S> => refused(bedId, status) ?? attempt((a) => inpatient.setBedStatus(a, bedId, status), { revalidate: "/wards" });
export async function admitAction(id: string, _: S, fd: FormData): Promise<S> {
  const no = refused(id);
  if (no) return no;
  const r = await attempt((a) => inpatient.admit(a, id, fields(fd)), { revalidate: care(id) });
  if (r.ok && r.data) redirect(`/wards/stay/${r.data.id}`);
  return { error: r.error };
}
export const addToRosterAction = async (wardId: string, _: S, fd: FormData): Promise<S> => refused(wardId) ?? attempt((a) => inpatient.addToRoster(a, wardId, fields(fd)), { revalidate: "/wards", message: "Added to the ward's roster." });
export const removeFromRosterAction = async (wardId: string, entryId: string): Promise<S> => refused(wardId, entryId) ?? attempt((a) => inpatient.removeFromRoster(a, wardId, entryId), { revalidate: "/wards" });
export async function setAttendingAction(stayId: string, _: S, fd: FormData): Promise<S> {
  const no = refused(stayId);
  if (no) return no;
  const r = await attempt((a) => inpatient.setAttending(a, stayId, fields(fd)), { revalidate: "/wards", message: "Attending physician changed." });
  if (r.ok && r.data && !r.data.open) redirect("/wards"); // the board shows the new name; this stay no longer opens to the one who handed over
  return r;
}
export const transferAction = async (stayId: string, _: S, fd: FormData): Promise<S> => refused(stayId) ?? attempt((a) => inpatient.transfer(a, stayId, fields(fd)), { revalidate: "/wards", message: "Patient moved. The old bed is marked for cleaning." });
export const dischargeAction = async (stayId: string, _: S, fd: FormData): Promise<S> => refused(stayId) ?? attempt((a) => inpatient.discharge(a, stayId, fields(fd)), { revalidate: "/wards", message: "Discharged." });
export const withdrawStayAction = async (stayId: string, _: S, fd: FormData): Promise<S> => refused(stayId) ?? attempt((a) => inpatient.withdrawStay(a, stayId, fields(fd)), { revalidate: "/wards", message: "Stay withdrawn. Admit the right patient from their own record." });
export const draftDischargeAction = async (stayId: string): Promise<S<LetterOutcome>> => refused(stayId) ?? letter(await attempt((a) => inpatient.draftDischargeSummary(a, stayId)));
export const enterReportAction = async (orderId: string, _: S, fd: FormData): Promise<S> => refused(orderId) ?? attempt(async (a) => void (await lab.enterReport(a, orderId, fields(fd))), { revalidate: "/lab", message: "Report filed. It is on the physicians' list to be read." });
export const acknowledgeReportAction = async (id: string, _: S, fd: FormData): Promise<S> => refused(id) ?? attempt((a) => lab.acknowledgeReport(a, id, fields(fd)), { revalidate: "/results", message: "Recorded as read." });
export const resolveUnfiledAction = async (id: string, _: S, fd: FormData): Promise<S> => refused(id) ?? attempt((a) => lab.resolveUnfiled(a, id, fields(fd)), { revalidate: "/results", message: "Noted. It is off the list." });
export const requestDoseCheckAction = async (stayId: string, medicationId: string): Promise<S> => refused(stayId, medicationId) ?? attempt(async (a) => void (await nursing.requestDoseCheck(a, stayId, medicationId)), { revalidate: "/wards", message: "Asked. A second person now confirms from their own sign-in." });
export const confirmDoseCheckAction = async (id: string): Promise<S> => refused(id) ?? attempt((a) => nursing.confirmDoseCheck(a, id), { revalidate: "/wards", message: "Second check recorded." });
export const recordDoseAction = async (stayId: string, medicationId: string, _: S, fd: FormData): Promise<S> => refused(stayId, medicationId) ?? attempt((a) => nursing.recordDose(a, stayId, medicationId, fields(fd)), { revalidate: "/wards", message: "Recorded." });
export const recordFluidAction = async (stayId: string, _: S, fd: FormData): Promise<S> => refused(stayId) ?? attempt((a) => nursing.recordFluid(a, stayId, fields(fd)), { revalidate: "/wards", message: "Added to the chart." });
export const addCareNeedAction = async (stayId: string, _: S, fd: FormData): Promise<S> => refused(stayId) ?? attempt(async (a) => void (await nursing.addCareNeed(a, stayId, fields(fd))), { revalidate: "/wards", message: "Added to the care plan." });
export const reviewCareNeedAction = async (itemId: string, _: S, fd: FormData): Promise<S> => refused(itemId) ?? attempt((a) => nursing.reviewCareNeed(a, itemId, fields(fd)), { revalidate: "/wards", message: "Review recorded." });
export const saveHandoverAction = async (stayId: string, _: S, fd: FormData): Promise<S> => refused(stayId) ?? attempt((a) => nursing.saveHandover(a, stayId, fields(fd)), { revalidate: "/wards", message: "Handover saved." });
export const draftHandoverAction = async (stayId: string): Promise<S<LetterOutcome>> => refused(stayId) ?? letter(await attempt((a) => nursing.draftHandover(a, stayId)));
export const removeFluidAction = async (id: string): Promise<S> => refused(id) ?? attempt((a) => nursing.removeFluid(a, id), { revalidate: "/wards" });
export const createReferralAction = async (id: string, _: S, fd: FormData): Promise<S> => refused(id) ?? attempt(async (a) => void (await referrals.createReferral(a, id, fields(fd))), { revalidate: care(id), message: "Referral saved. Print the letter from the list below." });
export const draftReferralAction = async (id: string, fd: FormData): Promise<S<LetterOutcome>> => refused(id) ?? letter(await attempt((a) => referrals.draftReferralLetter(a, id, fields(fd))));
export const closeReferralAction = async (id: string, referralId: string, _: S, fd: FormData): Promise<S> => refused(id, referralId) ?? attempt((a) => referrals.closeReferral(a, referralId, fields(fd)), { revalidate: care(id), message: "Referral closed." });
export const breakGlassAction = async (id: string, _: S, fd: FormData): Promise<S> => refused(id) ?? attempt((a) => access.breakGlass(a, id, fields(fd)), { revalidate: care(id) });
export const setRestrictedAction = async (id: string, restricted: boolean): Promise<S> => refused(id, restricted) ?? attempt((a) => access.setRestricted(a, id, restricted), { revalidate: care(id) });
export const addToCareTeamAction = async (id: string, _: S, fd: FormData): Promise<S> => refused(id) ?? attempt((a) => access.addToCareTeam(a, id, fields(fd)), { revalidate: care(id), message: "Added to the care team." });
export const setOwnPhysicianAction = async (id: string, _: S, fd: FormData): Promise<S> => refused(id) ?? attempt((a) => access.setOwnPhysician(a, id, fields(fd)), { revalidate: care(id), message: "Own physician saved." });
export const removeFromCareTeamAction = async (id: string, memberId: string): Promise<S> => refused(id, memberId) ?? attempt((a) => access.removeFromCareTeam(a, id, memberId), { revalidate: care(id) });
export const rateAiAction = async (id: string, rating: "useful" | "wrong"): Promise<S> => refused(id, rating) ?? attempt((a) => ai.rateDraft(a, id, { rating }));

// ─── Billing and pharmacy stock ───────────────────────────────────────────────
const bill = (id: string) => `/billing/${id}`;
export const savePriceAction = async (_: S, fd: FormData): Promise<S> => attempt((a) => billing.savePrice(a, fields(fd)), { revalidate: "/billing", message: "Price saved." });
export const retirePriceAction = async (code: string): Promise<S> => refused(code) ?? attempt((a) => billing.retirePrice(a, code), { revalidate: "/billing" });
export async function createInvoiceAction(patientId: string): Promise<S> {
  const no = refused(patientId);
  if (no) return no;
  const r = await attempt((a) => billing.createInvoice(a, patientId), { revalidate: "/billing" });
  if (r.ok && r.data) redirect(bill(r.data.id));
  return { error: r.error };
}
export const addLineAction = async (id: string, _: S, fd: FormData): Promise<S> => refused(id) ?? attempt((a) => billing.addLine(a, id, fields(fd)), { revalidate: bill(id) });
export const addSuggestedLineAction = async (id: string, sourceRef: string): Promise<S> => refused(id, sourceRef) ?? attempt((a) => billing.addLine(a, id, {}, sourceRef), { revalidate: bill(id) });
export const addPricedLineAction = async (id: string, sourceRef: string, _: S, fd: FormData): Promise<S> => refused(id, sourceRef) ?? attempt((a) => billing.addLine(a, id, { price: fd.get("price") }, sourceRef), { revalidate: bill(id) });
export const waiveServiceAction = async (id: string, sourceRef: string, _: S, fd: FormData): Promise<S> => refused(id, sourceRef) ?? attempt((a) => billing.waiveService(a, id, sourceRef, fields(fd)), { revalidate: bill(id) });
export const unwaiveServiceAction = async (id: string, waiverId: string): Promise<S> => refused(id, waiverId) ?? attempt((a) => billing.unwaiveService(a, waiverId), { revalidate: bill(id) });
export const removeLineAction = async (id: string, lineId: string): Promise<S> => refused(id, lineId) ?? attempt((a) => billing.removeLine(a, lineId), { revalidate: bill(id) });
export const issueInvoiceAction = async (id: string): Promise<S> => refused(id) ?? attempt((a) => billing.issueInvoice(a, id), { revalidate: bill(id) });
export async function recordPaymentAction(id: string, _: S, fd: FormData): Promise<S> {
  const no = refused(id);
  if (no) return no;
  const r = await attempt((a) => billing.recordPayment(a, id, fields(fd)), { revalidate: bill(id) });
  return r.ok && r.data ? { ok: true, message: r.data.left ? "Payment recorded." : "Payment recorded. The invoice is paid in full." } : { error: r.error };
}
export async function creditInvoiceAction(id: string, _: S, fd: FormData): Promise<S> {
  const no = refused(id);
  if (no) return no;
  const r = await attempt((a) => billing.creditInvoice(a, id, fields(fd)), { revalidate: bill(id) });
  return r.ok && r.data ? { ok: true, message: r.data.refundable ? "Credit note written. The amount overpaid can now be refunded below." : "Credit note written." } : { error: r.error };
}
export const refundInvoiceAction = async (id: string, _: S, fd: FormData): Promise<S> => refused(id) ?? attempt((a) => billing.refundInvoice(a, id, fields(fd)), { revalidate: bill(id), message: "Refund recorded." });
export const voidInvoiceAction = async (id: string, _: S, fd: FormData): Promise<S> => refused(id) ?? attempt((a) => billing.voidInvoice(a, id, fields(fd)), { revalidate: bill(id), message: "Invoice cancelled." });
export const receiveStockAction = async (_: S, fd: FormData): Promise<S> => attempt((a) => pharmacy.receiveStock(a, fields(fd)), { revalidate: "/pharmacy", message: "Stock added to the shelf." });
export async function createPurchaseOrderAction(_: S, fd: FormData): Promise<S> {
  const r = await attempt((a) => purchasing.createPurchaseOrder(a, fields(fd)), { revalidate: "/pharmacy/orders" });
  if (r.ok && r.data) redirect(`/pharmacy/orders/${r.data.id}`);
  return { error: r.error };
}
const po = (id: string) => `/pharmacy/orders/${id}`;
export const addOrderLineAction = async (id: string, _: S, fd: FormData): Promise<S> => refused(id) ?? attempt((a) => purchasing.addOrderLine(a, id, fields(fd)), { revalidate: po(id) });
export const removeOrderLineAction = async (id: string, lineId: string): Promise<S> => refused(id, lineId) ?? attempt((a) => purchasing.removeOrderLine(a, lineId), { revalidate: po(id) });
export const sendPurchaseOrderAction = async (id: string): Promise<S> => refused(id) ?? attempt((a) => purchasing.sendPurchaseOrder(a, id), { revalidate: po(id) });
export async function receiveOrderLineAction(id: string, lineId: string, _: S, fd: FormData): Promise<S> {
  const no = refused(id, lineId);
  if (no) return no;
  const r = await attempt((a) => purchasing.receiveOrderLine(a, lineId, fields(fd)), { revalidate: "/pharmacy" });
  return r.ok && r.data ? { ok: true, message: r.data.complete ? "On the shelf. Everything on this order has now arrived." : "On the shelf." } : { error: r.error };
}
export const closePurchaseOrderAction = async (id: string, _: S, fd: FormData): Promise<S> => refused(id) ?? attempt((a) => purchasing.closePurchaseOrder(a, id, fields(fd)), { revalidate: po(id), message: "Order closed." });
export const recordSupplierInvoiceAction = async (id: string, _: S, fd: FormData): Promise<S> => refused(id) ?? attempt((a) => purchasing.recordSupplierInvoice(a, id, fields(fd)), { revalidate: po(id), message: "Invoice recorded." });
export const paySupplierInvoiceAction = async (id: string, invoiceId: string, _: S, fd: FormData): Promise<S> => refused(id, invoiceId) ?? attempt((a) => purchasing.paySupplierInvoice(a, invoiceId, fields(fd)), { revalidate: po(id), message: "Recorded as paid." });
export const removeSupplierInvoiceAction = async (id: string, invoiceId: string, _: S, fd: FormData): Promise<S> => refused(id, invoiceId) ?? attempt((a) => purchasing.removeSupplierInvoice(a, invoiceId, fields(fd)), { revalidate: po(id), message: "Invoice removed." });
export const recordSupplierCreditAction = async (movementId: string, _: S, fd: FormData): Promise<S> => refused(movementId) ?? attempt((a) => purchasing.recordSupplierCredit(a, movementId, fields(fd)), { revalidate: "/pharmacy", message: "Credit note recorded." });
export const adjustStockAction = async (itemId: string, _: S, fd: FormData): Promise<S> => refused(itemId) ?? attempt((a) => pharmacy.adjustStock(a, itemId, fields(fd)), { revalidate: "/pharmacy", message: "Count updated." });

// ─── Reference library ────────────────────────────────────────────────────────
export const askKnowledgeAction = async (_: S, fd: FormData): Promise<S<knowledge.KnowledgeResult>> => attempt((a) => knowledge.ask(a, fields(fd)));
const added = (r: { passages: number; embedded: boolean }) => `Added: ${r.passages} passages${r.embedded ? "" : ". No embedding model answered, so this document is found by keywords only"}.`;
export async function addDocumentAction(_: S, fd: FormData): Promise<S> {
  const r = await attempt((a) => knowledge.addDocument(a, fields(fd)), { revalidate: "/knowledge" });
  return r.ok && r.data ? { ok: true, message: added(r.data) } : { error: r.error };
}
export async function loadBuiltInKnowledgeAction(): Promise<S> {
  const r = await attempt((a) => knowledge.loadBuiltIn(a), { revalidate: "/knowledge" });
  return r.ok && r.data ? { ok: true, message: added(r.data) } : { error: r.error };
}
export const removeDocumentAction = async (id: string): Promise<S> => refused(id) ?? attempt((a) => knowledge.removeDocument(a, id), { revalidate: "/knowledge", message: "Removed." });

// ─── Schedule ─────────────────────────────────────────────────────────────────
export const bookAppointmentAction = async (_: S, fd: FormData): Promise<S> =>
  attempt(async (a) => void (await appointments.bookAppointment(a, fields(fd))), { revalidate: "/schedule", message: "Appointment booked." });
export const confirmRequestAction = async (appointmentId: string, _: S, fd: FormData): Promise<S> =>
  refused(appointmentId) ?? attempt((a) => appointments.confirmRequest(a, appointmentId, fields(fd)), { revalidate: "/schedule", message: "Request confirmed." });
export const recordReminderAction = async (appointmentId: string, _: S, fd: FormData): Promise<S> => refused(appointmentId) ?? attempt((a) => appointments.recordReminder(a, appointmentId, fields(fd)), { revalidate: "/schedule" });
export const recordRecallAction = async (patientId: string, _: S, fd: FormData): Promise<S> => refused(patientId) ?? attempt((a) => recall.recordRecall(a, patientId, fields(fd)), { revalidate: "/schedule/recalls" });
// ─── Death records ────────────────────────────────────────────────────────────
// "/patients" as a layout: the patient's own page and the list of steps both show the result
export const recordDeathAction = async (patientId: string, _: S, fd: FormData): Promise<S> =>
  refused(patientId) ?? attempt(async (a) => void (await deaths.recordDeath(a, patientId, fields(fd))), { revalidate: "/patients", message: "Recorded. Reminders have stopped. A different person now has to confirm it." });
export const correctDeathAction = async (patientId: string, _: S, fd: FormData): Promise<S> =>
  refused(patientId) ?? attempt(async (a) => void (await deaths.requestDeathCorrection(a, patientId, fields(fd))), { revalidate: "/patients", message: "Asked. Nothing changes until a different person confirms it." });
export const decideDeathAction = async (id: string, outcome: string): Promise<S> => {
  const no = refused(id, outcome);
  if (no) return no;
  const r = await attempt((a) => deaths.decideDeath(a, id, outcome), { revalidate: "/patients" });
  return r.ok && r.data ? { ok: true, message: r.data.message } : { error: r.error };
};
export const setAppointmentStatusAction = async (appointmentId: string, status: string): Promise<S> =>
  refused(appointmentId, status) ?? attempt((a) => appointments.setAppointmentStatus(a, appointmentId, status), { revalidate: "/schedule" });

// ─── Staff inbox ──────────────────────────────────────────────────────────────
export const replyAction = async (threadId: string, _: S, fd: FormData): Promise<S> =>
  refused(threadId) ?? attempt(async (a) => void (await messages.reply(a, threadId, fd.get("body"))), { revalidate: "/inbox", message: "Reply sent." });
export const setThreadStatusAction = async (threadId: string, status: "OPEN" | "CLOSED"): Promise<S> =>
  refused(threadId, status) ?? attempt((a) => messages.setThreadStatus(a, threadId, status), { revalidate: "/inbox" });
export const messagePatientAction = async (id: string, _: S, fd: FormData): Promise<S> =>
  refused(id) ?? attempt(async (a) => void (await messages.messagePatient(a, id, fields(fd))), { message: "Message sent to the patient's portal." });
export async function suggestReplyAction(threadId: string): Promise<S<{ text: string; unverifiedNumbers: string[] }>> {
  const no = refused(threadId);
  if (no) return no;
  const r = await attempt((a) => messages.suggestReply(a, threadId));
  if (!r.ok) return { error: r.error };
  if (!r.data) return { error: "The AI model is not available right now." };
  return { ok: true, data: r.data.value };
}

// ─── Administration and account ───────────────────────────────────────────────
const oneTime = (c: admin.Issued) => c.half
  ? `First half of the one-time password for ${c.email}: ${c.half}  — copy it now, it will not be shown again. Nothing changes until a second person (another administrator or a physician) confirms it under Account requests; they are shown the second half. The person types both halves together, then chooses their own password.`
  : `Temporary password for ${c.email}: ${c.password}  — copy it now, it will not be shown again. They must choose a new one at first sign-in.`;
export async function createUserAction(_: S, fd: FormData): Promise<S> {
  const r = await attempt((a) => admin.createUser(a, fields(fd)), { revalidate: "/admin" });
  return r.ok && r.data ? { ok: true, message: oneTime(r.data) } : { error: r.error };
}
export async function resetPasswordAction(userId: string): Promise<S> {
  const no = refused(userId);
  if (no) return no;
  const r = await attempt((a) => admin.resetPassword(a, userId), { revalidate: "/admin" });
  return r.ok && r.data ? { ok: true, message: oneTime(r.data) } : { error: r.error };
}
export const setUserActiveAction = async (userId: string, active: boolean): Promise<S> =>
  refused(userId, active) ?? attempt((a) => admin.setUserActive(a, userId, active), { revalidate: "/admin" });
export const archivePatientAction = async (id: string): Promise<S> => {
  const no = refused(id);
  if (no) return no;
  const r = await attempt((a) => patients.archivePatient(a, id), { revalidate: "/patients" });
  if (r.ok) redirect("/patients");
  return r;
};
export const beginTwoFactorAction = async (): Promise<S> => attempt((a) => admin.beginTwoFactor(a), { revalidate: "/account" });
export async function confirmTwoFactorAction(_: S, fd: FormData): Promise<S> {
  const r = await attempt((a) => admin.confirmTwoFactor(a, fields(fd)));
  if (r.ok) redirect("/login?reason=two-factor"); // turning it on ends every session; say why on the sign-in page
  return r;
}
export async function regenerateRecoveryCodesAction(_: S, fd: FormData): Promise<S> {
  const r = await attempt((a) => admin.regenerateRecoveryCodes(a, fields(fd)), { revalidate: "/account" });
  return r.ok && r.data ? { ok: true, message: `New recovery codes, each works once. Write them down now; they will not be shown again: ${r.data.join("   ")}` } : { error: r.error };
}
export const disableTwoFactorAction = async (_: S, fd: FormData): Promise<S> =>
  attempt((a) => admin.disableTwoFactor(a, fields(fd)), { revalidate: "/account", message: "Two-step sign-in is off." });
export async function resetTwoFactorAction(userId: string): Promise<S> {
  const no = refused(userId);
  if (no) return no;
  const r = await attempt((a) => admin.resetTwoFactor(a, userId), { revalidate: "/admin" });
  if (!r.ok) return r;
  return { ok: true, message: r.data?.waiting ? "Asked. Two-step sign-in stays on until a second person (another administrator or a physician) confirms it under Account requests." : "Two-step sign-in removed. They sign in with their password and can set it up again." };
}
export async function decideAccountRequestAction(_: S, form: FormData): Promise<S> {
  const [what, id] = String(form.get("decision") ?? "").split(":");
  if (!id || (what !== "confirm" && what !== "refuse")) return { error: "Choose Confirm or Refuse." };
  const confirm = what === "confirm";
  const r = await attempt((a) => admin.decideAccountRequest(a, id, confirm), { revalidate: "/approvals" });
  if (!r.ok || !r.data) return { error: r.error };
  const d = r.data;
  if (d.outcome !== "CONFIRMED") return { ok: true, message: d.outcome === "WITHDRAWN" ? "Withdrawn. Nothing was changed." : "Refused. Nothing was changed, and the refusal is in the audit log." };
  return { ok: true, message: d.half
    ? `Confirmed. Second half of the one-time password for ${d.email}: ${d.half}  — copy it now, it will not be shown again. Give it to the person yourself; they type the first half and this half together.`
    : `Confirmed. Two-step sign-in is removed for ${d.email}. They sign in with their password and set it up again.` };
}
export async function verifyAuditAction(_?: S, fd?: FormData): Promise<S> {
  const receipt = fd ? String(fd.get("receipt") ?? "") : "";
  const r = await attempt((a) => admin.verifyAuditChain(a, receipt));
  if (!r.ok || !r.data) return { error: r.error };
  const d = r.data;
  if (!d.intact) return { error: `The audit log has been altered: entry ${d.brokenAt} does not match its fingerprint. ${d.checked} earlier entries are intact.` };
  if (d.kept === "unreadable") return { error: "That is not a receipt. A receipt looks like 1234:9f2c… (an entry number, a colon, and at least 16 characters of its fingerprint)." };
  if (d.kept === "missing") return { error: "The entry on your receipt is no longer in the log. Entries have been removed. Treat the log as altered and find out who had database access." };
  if (d.kept === "changed") return { error: "The entry on your receipt now has a different fingerprint. The log was rewritten after you took the receipt. Treat it as altered." };
  const legacy = d.legacy ? ` ${d.legacy} older entries were written before fingerprints existed and are not covered.` : "";
  const since = d.since ? `, fingerprinted since ${d.since.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}` : "";
  return { ok: true, message: `Intact: ${d.checked} entries verified${since}.${legacy}${d.kept === "ok" ? " Your receipt matches: nothing up to that entry was removed or rewritten." : ""} Receipt for today: ${d.headSeq}:${d.head?.slice(0, 32) ?? "none"}. Keep it outside this system (print it, or email it to yourself) and paste it here next time. A receipt proves the log up to its own entry, so take a new one often: entries written after your latest receipt are the ones whose removal it cannot show.` };
}

export async function changePasswordAction(_: S, fd: FormData): Promise<S> {
  if (fd.get("next") !== fd.get("confirm")) return { error: "The two new passwords do not match." };
  const r = await attempt((a) => admin.changeOwnPassword(a, fields(fd)));
  if (r.ok) redirect("/login?reason=password");
  return r;
}

// ─── Patient portal ───────────────────────────────────────────────────────────
export async function startThreadAction(_: S, fd: FormData): Promise<S<Triage>> {
  const r = await attempt((a) => messages.startThread(a, fields(fd)).then((t) => ({ ...t, userId: a.id })), { revalidate: "/portal" });
  if (!r.ok || !r.data) return { error: r.error };
  const { id, userId, triage } = r.data;
  // The model's second opinion runs after the response is sent, so the patient never waits for it.
  after(() => messages.escalateWithAi(id, userId).catch((e) => console.error("ai triage failed:", (e as Error).name)));
  return { ok: true, message: "Message sent. Your care team will reply here.", data: triage };
}
export async function portalReplyAction(threadId: string, _: S, fd: FormData): Promise<S<Triage | undefined>> {
  const no = refused(threadId);
  if (no) return no;
  const r = await attempt((a) => messages.reply(a, threadId, fd.get("body")), { revalidate: "/portal" });
  return r.ok ? { ok: true, message: "Message sent.", data: r.data?.triage } : { error: r.error };
}
export const requestAppointmentAction = async (_: S, fd: FormData): Promise<S> =>
  attempt((a) => appointments.requestAppointment(a, fields(fd)), { revalidate: "/portal", message: "Request sent. The clinic will confirm a time." });
export const cancelOwnAppointmentAction = async (appointmentId: string): Promise<S> =>
  refused(appointmentId) ?? attempt((a) => appointments.cancelOwnAppointment(a, appointmentId), { revalidate: "/portal" });
export const confirmPreparationReadAction = async (operationId: string, seen: string): Promise<S> =>
  refused(operationId, seen) ?? attempt((a) => theatre.confirmPreparationRead(a, operationId, { seen }), { revalidate: "/portal/appointments", message: "Thank you. The clinic can see that you have read this." });
export async function explainResultAction(labId: string): Promise<S<{ text: string; byAi: boolean }>> {
  const no = refused(labId);
  if (no) return no;
  return attempt((a) => portal.explainOwnResult(a, labId));
}

// ─── The clinic's medicine list ───────────────────────────────────────────────
export const saveMedicineNameAction = async (_: S, fd: FormData): Promise<S> =>
  attempt((a) => formulary.saveMedicineName(a, fields(fd)), { revalidate: "/pharmacy/medicines", message: "Saved. The name is now recognised on prescriptions and on the ward." });
export const removeMedicineNameAction = async (id: string): Promise<S> => refused(id) ?? attempt((a) => formulary.removeMedicineName(a, id), { revalidate: "/pharmacy/medicines" });
