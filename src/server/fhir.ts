// FHIR R4 read-only export. Hand-mapped from our tables; resources carry the same LOINC and
// ICD-10 codes the app stores, so another system can import them without translation.
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, ownPatientId, type Actor } from "@/lib/auth/session";
import { notFound } from "@/lib/errors";
import { BRAND } from "@/lib/brand";
import { LOCAL_SYSTEM } from "@/lib/clinical/catalog";
import { dayOf } from "@/lib/death";
import { fhirPlanStatus } from "@/lib/care-plan";
import { ANAESTHESIA, asaLabel, SIDES, type Anaesthesia, type Side } from "@/lib/theatre";
import { assertChartAccess } from "./access";
import { mustBeIds } from "@/lib/bound";

const LOINC = "http://loinc.org";
const ICD10 = "http://hl7.org/fhir/sid/icd-10";
const date = (d: Date) => d.toISOString().slice(0, 10);
const ref = (patientId: string) => ({ reference: `Patient/${patientId}` });
type Resource = { resourceType: string; id: string } & Record<string, unknown>;

async function everything(patientId: string): Promise<Resource[]> {
  const p = await db.patient.findFirst({
    where: { id: patientId, deletedAt: null },
    include: { telecoms: true, addresses: true, deathRecords: { where: { outcome: "CONFIRMED", diedAt: { not: null } }, orderBy: { decidedAt: "desc" }, take: 1, select: { timeKnown: true } }, observations: { where: { status: "FINAL" } }, conditions: true, allergies: true, medications: true, labResults: true, immunizations: true,
      encounters: true, admissions: { include: { bed: { include: { ward: { select: { name: true } } } } } }, labOrders: true, operations: { where: { signInAt: { not: null }, OR: [{ status: { in: ["IN_THEATRE", "DONE"] } }, { status: "CANCELLED", anaesthetic: { signedAt: { not: null } } }] }, include: { theatre: { select: { name: true } }, implants: { where: { voidedAt: null }, orderBy: { at: "asc" } }, opNote: { include: { addenda: { orderBy: { at: "asc" } } } }, anaesthetic: { include: { addenda: { orderBy: { at: "asc" } } } } } }, carePlan: { include: { reviews: { orderBy: { at: "desc" }, take: 1, select: { progress: true } } } },
      imagingStudies: { include: { images: { select: { id: true, sopInstanceUid: true, instanceNumber: true } } } } },
  });
  if (!p) throw notFound("Patient not found.");
  const subject = ref(p.id);
  const dispenses = await db.dispense.findMany({ where: { patientId: p.id }, include: { medicationRequest: { select: { medicationDisplay: true } } } });
  const doses = await db.medicationAdministration.findMany({ where: { patientId: p.id }, orderBy: { recordedAt: "asc" } });
  const act = (code: string, display: string) => ({ system: "http://terminology.hl7.org/CodeSystem/v3-ActCode", code, display });
  const modality = (m: string) => ({ system: "http://dicom.nema.org/resources/ontology/DCM", code: ({ XR: "DX" } as Record<string, string>)[m] ?? (m === "OTHER" ? "OT" : m) });
  return [
    {
      resourceType: "Patient", id: p.id,
      identifier: [{ system: `${LOCAL_SYSTEM.replace("/CodeSystem/observation", "")}/mrn`, value: p.mrn }, ...(p.abhaId ? [{ system: "https://healthid.ndhm.gov.in", value: p.abhaId }] : [])],
      name: [{ use: "official", family: p.lastName, given: [p.firstName] }],
      gender: p.gender.toLowerCase(), birthDate: date(p.dateOfBirth),
      // a confirmed death only; a day alone is given as a day, never as a time nobody recorded
      ...(p.dateOfDeath ? { deceasedDateTime: p.deathRecords[0]?.timeKnown === false ? dayOf(p.dateOfDeath) : p.dateOfDeath.toISOString() } : {}),
      telecom: p.telecoms.map((t) => ({ system: t.system.toLowerCase(), value: t.value })),
      address: p.addresses.map((a) => ({ line: [a.line1], city: a.city, state: a.state, postalCode: a.postalCode, country: a.country })),
      communication: [{ language: { coding: [{ system: "urn:ietf:bcp:47", code: p.preferredLanguage }] } }],
    },
    ...p.observations.map((o) => ({
      resourceType: "Observation", id: o.id, status: "final", subject, effectiveDateTime: o.effectiveDateTime.toISOString(),
      category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "vital-signs" }] }],
      code: { coding: [{ system: /^\d+-\d$/.test(o.code) ? LOINC : LOCAL_SYSTEM, code: o.code, display: o.codeDisplay }] },
      ...(o.valueQuantity !== null ? { valueQuantity: { value: Number(o.valueQuantity), unit: o.valueUnit ?? undefined } } : { valueString: o.valueString ?? undefined }),
    })),
    ...p.labResults.map((l) => ({
      resourceType: "Observation", id: l.id, status: "final", subject, effectiveDateTime: l.collectedAt.toISOString(), issued: l.reportedAt.toISOString(),
      category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "laboratory" }] }],
      code: { coding: l.loincCode ? [{ system: LOINC, code: l.loincCode, display: l.testName }] : [], text: l.testName },
      valueQuantity: { value: l.value, unit: l.unit },
      referenceRange: l.referenceLow !== null || l.referenceHigh !== null ? [{ low: l.referenceLow !== null ? { value: l.referenceLow } : undefined, high: l.referenceHigh !== null ? { value: l.referenceHigh } : undefined }] : undefined,
      interpretation: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation", code: { normal: "N", low: "L", high: "H", critical: "AA" }[l.interpretation] ?? "N" }] }],
    })),
    ...p.conditions.map((c) => ({
      resourceType: "Condition", id: c.id, subject, recordedDate: c.recordedDate.toISOString(), onsetDateTime: c.onsetDate?.toISOString(),
      clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: c.clinicalStatus.toLowerCase() }] },
      verificationStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: c.verificationStatus.toLowerCase().replace(/_/g, "-") }] },
      code: { coding: [{ system: ICD10, code: c.code, display: c.codeDisplay }] },
    })),
    ...p.allergies.map((a) => ({
      resourceType: "AllergyIntolerance", id: a.id, patient: subject,
      clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical", code: a.clinicalStatus.toLowerCase() }] },
      verificationStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification", code: a.verificationStatus.toLowerCase().replace(/_/g, "-") }] },
      criticality: a.criticality.toLowerCase(), code: { text: a.codeDisplay },
      reaction: a.reactionManifestation ? [{ manifestation: [{ text: a.reactionManifestation }], severity: a.reactionSeverity?.toLowerCase() }] : undefined,
    })),
    ...p.medications.map((m) => ({
      resourceType: "MedicationRequest", id: m.id, subject, intent: "order", authoredOn: m.authoredOn.toISOString(),
      status: m.status.toLowerCase().replace(/_/g, "-"), medicationCodeableConcept: { text: m.medicationDisplay },
      dosageInstruction: m.dosageInstruction ? [{ text: m.dosageInstruction }] : undefined,
    })),
    ...p.encounters.map((e) => ({
      resourceType: "Encounter", id: e.id, subject, status: e.status.toLowerCase().replace(/_/g, "-"), class: act("AMB", "ambulatory"),
      identifier: [{ value: e.identifier }], type: e.type ? [{ text: e.type }] : undefined, period: { start: e.periodStart.toISOString(), end: e.periodEnd?.toISOString() },
    })),
    // the nursing care plan of a stay: one CarePlan per need, in the nurse's own words
    // operations that took place or are under way; one only booked, or called off, is a plan and is not exported.
    // One called off after an anaesthetic was given and recorded is exported as not done, with why, so the drugs the patient had are in their record.
    ...p.operations.map((o) => ({
      resourceType: "Procedure", id: o.id, subject, status: o.status === "DONE" ? "completed" : o.status === "CANCELLED" ? "not-done" : "in-progress", code: { text: o.procedure },
      statusReason: o.status === "CANCELLED" && o.cancelReason ? { text: o.cancelReason } : undefined,
      bodySite: o.side === "NONE" ? undefined : [{ text: SIDES[o.side as Side] ?? o.side }],
      performedPeriod: { start: (o.timeOutAt ?? o.signInAt)!.toISOString(), end: (o.signOutAt ?? o.cancelledAt)?.toISOString() },
      performer: [{ actor: { display: o.surgeonName } }, ...(o.anaesthetistName ? [{ function: { text: "Anaesthetist" }, actor: { display: o.anaesthetistName } }] : [])], location: { display: o.theatre.name },
      // what was left in the patient: the maker, lot and serial number are what a recall is traced by
      focalDevice: o.implants.length ? o.implants.map((m) => ({ action: { text: "Implanted" }, manipulated: { display: `${m.description}${m.site ? ` (${m.site})` : ""}; ${m.manufacturer}${m.deviceId ? `; device identifier (GTIN) ${m.deviceId}` : ""}; lot ${m.lot}${m.serial ? `; serial ${m.serial}` : ""}${m.expiresOn ? `; expiry ${m.expiresOn.toISOString().slice(0, 10)}` : ""}` } })) : undefined,
      // the operation note and the anaesthetic record, each once signed: a draft is not part of the record
      ...signedDocs(o),
    })),
    ...p.carePlan.map((n) => {
      const stay = p.admissions.find((a) => a.id === n.admissionId);
      const as = fhirPlanStatus({ status: n.status, lastProgress: n.reviews[0]?.progress }, stay?.status ?? "DISCHARGED");
      return {
        resourceType: "CarePlan", id: n.id, subject, status: as.status, intent: "plan", category: [{ text: "Nursing care plan" }],
        title: n.problem, description: n.goal, encounter: { reference: `Encounter/${n.admissionId}` }, created: n.createdAt.toISOString(),
        period: { start: n.createdAt.toISOString(), end: (n.resolvedAt ?? stay?.dischargedAt ?? stay?.withdrawnAt)?.toISOString() }, // a need left open ended with its stay
        activity: [{ detail: { status: as.activity, description: n.interventions } }],
      };
    }),
    ...p.admissions.map((a) => ({
      resourceType: "Encounter", id: a.id, subject, status: a.status === "ADMITTED" ? "in-progress" : a.status === "WITHDRAWN" ? "entered-in-error" : "finished", class: act("IMP", "inpatient encounter"),
      period: { start: a.admittedAt.toISOString(), end: a.dischargedAt?.toISOString() }, reasonCode: [{ text: a.reason }],
      location: [{ location: { display: `${a.bed.ward.name}, bed ${a.bed.label}` } }],
      hospitalization: a.disposition ? { dischargeDisposition: { text: a.disposition.toLowerCase().replace(/_/g, " ") } } : undefined,
    })),
    ...p.labOrders.map((o) => ({
      resourceType: "ServiceRequest", id: o.id, subject, intent: "order", authoredOn: o.orderedAt.toISOString(), requester: { display: o.orderedByName },
      status: ({ ORDERED: "active", COLLECTED: "active", RESULTED: "completed", CANCELLED: "revoked" } as Record<string, string>)[o.status] ?? "unknown",
      priority: o.priority === "URGENT" ? "urgent" : "routine", category: [{ coding: [{ system: "http://snomed.info/sct", code: "108252007", display: "Laboratory procedure" }] }],
      code: { text: o.tests.join(", ") }, orderDetail: o.tests.map((t) => ({ text: t })), reasonCode: o.reason ? [{ text: o.reason }] : undefined,
    })),
    ...p.imagingStudies.map((s) => ({
      resourceType: "ImagingStudy", id: s.id, subject, status: "available", started: s.performedAt.toISOString(), modality: [modality(s.modality)], numberOfInstances: s.images.length,
      identifier: s.studyInstanceUid ? [{ system: "urn:dicom:uid", value: `urn:oid:${s.studyInstanceUid}` }] : undefined,
      description: s.bodyPart, reasonCode: s.indication ? [{ text: s.indication }] : undefined,
    })),
    ...p.imagingStudies.filter((s) => s.status === "REPORTED").map((s) => ({
      resourceType: "DiagnosticReport", id: `report-${s.id}`, subject, status: "final", issued: s.reportedAt?.toISOString(), effectiveDateTime: s.performedAt.toISOString(),
      category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/v2-0074", code: "RAD", display: "Radiology" }] }],
      code: { text: `${s.modality} ${s.bodyPart}` }, imagingStudy: [{ reference: `ImagingStudy/${s.id}` }], resultsInterpreter: [{ display: s.reportedByName }],
      conclusion: s.impression ?? undefined, presentedForm: s.findings ? [{ contentType: "text/plain", data: Buffer.from(s.findings).toString("base64"), title: "Findings" }] : undefined,
    })),
    ...dispenses.map((d) => ({
      resourceType: "MedicationDispense", id: d.id, subject, status: "completed", whenHandedOver: d.dispensedAt.toISOString(),
      medicationCodeableConcept: { text: d.medicationRequest.medicationDisplay }, authorizingPrescription: [{ reference: `MedicationRequest/${d.medicationRequestId}` }],
      quantity: d.units ? { value: d.units } : undefined, performer: [{ actor: { display: d.dispensedByName } }], note: [{ text: `Quantity as recorded: ${d.quantity}${d.batchNumber ? `; batch ${d.batchNumber}` : ""}` }],
    })),
    // A dose given is "completed"; a dose held or refused is "not-done" with the nurse's reason
    ...doses.map((d) => ({
      resourceType: "MedicationAdministration", id: d.id, subject, status: d.status === "GIVEN" ? "completed" : "not-done", effectiveDateTime: d.recordedAt.toISOString(),
      medicationCodeableConcept: { text: d.drug }, context: { reference: `Encounter/${d.admissionId}` }, request: { reference: `MedicationRequest/${d.medicationRequestId}` },
      performer: [{ actor: { display: d.recordedByName } }], dosage: d.instruction ? { text: d.instruction } : undefined,
      statusReason: d.status !== "GIVEN" ? [{ text: `${d.status === "HELD" ? "Held" : "Refused by the patient"}${d.reason ? `: ${d.reason}` : ""}` }] : undefined,
      note: d.status === "GIVEN" && d.reason ? [{ text: d.reason }] : undefined,
    })),
    ...p.immunizations.map((i) => ({
      resourceType: "Immunization", id: i.id, status: "completed", patient: subject, occurrenceDateTime: i.occurredAt.toISOString(),
      vaccineCode: { coding: i.cvxCode ? [{ system: "http://hl7.org/fhir/sid/cvx", code: i.cvxCode }] : [], text: i.vaccine }, lotNumber: i.lotNumber ?? undefined,
    })),
  ];
}

const bundle = (resources: Resource[]) => ({
  resourceType: "Bundle", type: "collection", timestamp: new Date().toISOString(), total: resources.length,
  entry: resources.map((resource) => ({ fullUrl: `urn:uuid:${resource.id}`, resource })),
});

/** Patient/$everything for clinicians. `type` narrows the bundle to one resource type. */
export async function fhirEverything(actor: Actor, patientId: string, type?: string) {
  authorize(actor, "fhir:read");
  mustBeIds(patientId);
  await assertChartAccess(actor, patientId);
  const resources = (await everything(patientId)).filter((r) => !type || r.resourceType === type);
  await audit(actor, { type: "export", action: "fhir.export", resourceType: "Patient", resourceId: patientId, patientId, detail: type ?? "everything" });
  return bundle(resources);
}

/** A patient's right of access: their whole record as a portable FHIR file. */
export async function fhirOwnRecord(actor: Actor) {
  const patientId = ownPatientId(actor);
  const resources = await everything(patientId);
  await audit(actor, { type: "export", action: "portal.record.download", resourceType: "Patient", resourceId: patientId, patientId });
  return bundle(resources);
}

/** Resource types served under Patient/{id}/{type}. The route and the capability statement both read this list. */
type Added = { byName: string; at: Date; text: string };
type SignedNote = { signedAt: Date | null; authorName: string; findings: string; performed: string; complications: string; bloodLossMl: number | null; specimens: string; team: string; plan: string; addenda: Added[] };
type SignedRecord = { signedAt: Date | null; authorName: string; asaClass: number | null; asaEmergency: boolean; assessment: string; technique: string; airway: string; drugs: string; events: string; startedAt: Date | null; endedAt: Date | null; recovery: string; addenda: Added[] };
/** What a FHIR Procedure carries of the two signed papers of an operation. */
function signedDocs(o: { opNote: SignedNote | null; anaesthetic: SignedRecord | null }) {
  const n = o.opNote?.signedAt ? o.opNote : null, r = o.anaesthetic?.signedAt ? o.anaesthetic : null;
  if (!n && !r) return {};
  const lines = (parts: (string | false | null)[]) => parts.filter(Boolean).join("\n");
  return {
    complication: n?.complications ? [{ text: n.complications }] : undefined,
    followUp: n?.plan ? [{ text: n.plan }] : undefined,
    note: [
      ...(n ? [
        { authorString: n.authorName, time: n.signedAt!.toISOString(), text: lines([`Findings: ${n.findings}`, `What was done: ${n.performed}`, n.bloodLossMl != null && `Blood loss: ${n.bloodLossMl} ml`, n.specimens && `Specimens: ${n.specimens}`, n.team && `Team: ${n.team}`]) },
        ...n.addenda.map((a) => ({ authorString: a.byName, time: a.at.toISOString(), text: `Added: ${a.text}` })),
      ] : []),
      ...(r ? [
        { authorString: r.authorName, time: r.signedAt!.toISOString(), text: lines(["Anaesthetic record", asaLabel(r), r.assessment && `Assessment: ${r.assessment}`, `Anaesthesia given: ${ANAESTHESIA[r.technique as Anaesthesia] ?? r.technique}`, r.airway && `Airway: ${r.airway}`, `Drugs and fluids: ${r.drugs}`, r.events && `Events: ${r.events}`, r.startedAt && `Anaesthetic started: ${r.startedAt.toISOString()}`, r.endedAt && `Anaesthetic ended: ${r.endedAt.toISOString()}`, r.recovery && `Care in recovery: ${r.recovery}`]) },
        ...r.addenda.map((a) => ({ authorString: a.byName, time: a.at.toISOString(), text: `Added to the anaesthetic record: ${a.text}` })),
      ] : []),
    ],
  };
}

export const FHIR_TYPES = ["Observation", "Condition", "AllergyIntolerance", "MedicationRequest", "MedicationDispense", "MedicationAdministration", "Immunization", "Encounter", "Procedure", "CarePlan", "ServiceRequest", "ImagingStudy", "DiagnosticReport"];

export const capabilityStatement = () => ({
  resourceType: "CapabilityStatement", status: "active", kind: "instance", fhirVersion: "4.0.1", format: ["json"], date: "2026-12-22",
  software: { name: BRAND.product },
  rest: [{
    mode: "server", security: { description: "Session cookie; clinician accounts with the fhir:read permission." },
    // Only what the routes implement: no read or search by id, so no `interaction` is advertised.
    resource: [
      { type: "Patient", documentation: "GET Patient/{id}/$everything returns the whole record as a Bundle.", operation: [{ name: "everything", definition: "http://hl7.org/fhir/OperationDefinition/Patient-everything" }] },
      ...FHIR_TYPES.map((type) => ({ type, documentation: `Returned by GET Patient/{id}/${type} and inside Patient/{id}/$everything. No read or search by id.` })),
    ],
  }],
});
