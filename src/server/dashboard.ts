import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, can, type Actor } from "@/lib/auth/session";
import { news2 } from "@/lib/clinical/scores";
import { toScoreInput, toVitalSets } from "./chart";

const DAY = 24 * 3600 * 1000;

/**
 * Patients whose most recent vitals (last 24 h) score NEWS2 5 or more, or 3 in a single parameter.
 * Every clinician sees every name here, also for a restricted record or a patient outside their care teams: the list carries a name and
 * the early-warning score and nothing else, and its whole purpose is that a sick patient is not missed. The vitals need the chart.
 */
export async function deterioratingPatients(actor: Actor) {
  authorize(actor, "clinical:read");
  await audit(actor, { type: "read", action: "deterioration.worklist.view", resourceType: "Observation" });
  const vitals = { category: "vital-signs", status: "FINAL" } as const;
  // Each patient's latest set is found first, so a busy day can neither drop a patient nor split a set.
  const latest = await db.observation.groupBy({
    by: ["patientId"],
    where: { ...vitals, effectiveDateTime: { gte: new Date(Date.now() - DAY) }, patient: { deletedAt: null } },
    _max: { effectiveDateTime: true },
  });
  if (latest.length === 0) return [];
  // shortcut: one OR clause per patient with vitals today, batch the query beyond about 15,000 such patients
  const rows = await db.observation.findMany({
    where: { ...vitals, OR: latest.map((l) => ({ patientId: l.patientId, effectiveDateTime: l._max.effectiveDateTime! })) },
    select: { patientId: true, code: true, effectiveDateTime: true, valueQuantity: true, valueString: true, patient: { select: { firstName: true, lastName: true, mrn: true } } },
  });
  const byPatient = new Map<string, typeof rows>();
  for (const r of rows) byPatient.set(r.patientId, [...(byPatient.get(r.patientId) ?? []), r]);
  const flagged = [...byPatient.entries()]
    .map(([patientId, obs]) => {
      const latest = toVitalSets(obs)[0];
      return { patientId, patient: obs[0].patient, at: latest.at, news2: news2(toScoreInput(latest)) };
    })
    .filter((p) => p.news2.risk === "medium" || p.news2.risk === "high" || p.news2.risk === "low-medium")
    .sort((a, b) => b.news2.score - a.news2.score);
  if (flagged.length === 0) return [];
  // Was the score lower before? Compared only with an earlier set today that measured the same things.
  const earlier = await db.observation.findMany({
    where: { ...vitals, patientId: { in: flagged.map((p) => p.patientId) }, effectiveDateTime: { gte: new Date(Date.now() - DAY) } },
    select: { patientId: true, code: true, effectiveDateTime: true, valueQuantity: true, valueString: true },
  });
  return flagged.map((p) => {
    const before = toVitalSets(earlier.filter((o) => o.patientId === p.patientId))[1];
    const was = before && news2(toScoreInput(before));
    return { ...p, was: was && was.missing.join() === p.news2.missing.join() ? was.score : undefined };
  });
}

/** Counts for the home screen. Each number is only computed for people allowed to act on it. */
export async function workCounts(actor: Actor) {
  const startOfDay = new Date(new Date().toDateString());
  const [deathSteps, accountRequests, appointmentsToday, requests, openThreads, urgentThreads, abnormal, unfiled, draftNotes] = await Promise.all([
    can(actor, "patients:write") ? db.deathRecord.count({ where: { openKey: { not: null }, requestedById: { not: actor.id }, patient: { deletedAt: null }, ...(can(actor, "death:confirm") ? {} : { requestedByClinical: true }) } }) : null, // steps on a death record that this person may decide
    can(actor, "users:approve") ? db.accountRequest.count({ where: { decidedAt: null, requestedById: { not: actor.id }, userId: { not: actor.id } } }) : null,
    can(actor, "schedule:read") ? db.appointment.count({ where: { start: { gte: startOfDay, lt: new Date(startOfDay.getTime() + DAY) }, status: { in: ["BOOKED", "ARRIVED"] } } }) : null,
    can(actor, "schedule:read") ? db.appointment.count({ where: { status: "REQUESTED" } }) : null,
    can(actor, "messages:staff") ? db.messageThread.count({ where: { status: "OPEN" } }) : null,
    can(actor, "messages:staff") ? db.messageThread.count({ where: { status: "OPEN", priority: { in: ["URGENT", "EMERGENCY"] } } }) : null,
    can(actor, "clinical:read") ? db.labResult.count({ where: { isAbnormal: true, acknowledgedAt: null, patient: { deletedAt: null } } }) : null,
    can(actor, "clinical:read") ? Promise.all([db.unfiledResult.count({ where: { resolvedAt: null, patient: { deletedAt: null } } }), db.labReport.count({ where: { acknowledgedAt: null, patient: { deletedAt: null } } })]).then(([u, r]) => u + r) : null,
    can(actor, "notes:write") ? db.clinicalNote.count({ where: { status: "DRAFT", authorId: actor.id } }) : null,
  ]);
  const unackResults = abnormal === null ? null : abnormal + (unfiled ?? 0); // one number in the menu: results waiting for a person, filed or not
  return { appointmentsToday, requests, openThreads, urgentThreads, unackResults, draftNotes, accountRequests, deathSteps };
}
