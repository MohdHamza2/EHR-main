import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { authorize, ownPatientId, type Actor } from "@/lib/auth/session";
import { notFound } from "@/lib/errors";
import { assertChartAccess } from "./access";
import { ACVPU, CONSCIOUSNESS, ON_OXYGEN, VITALS, type VitalKey } from "@/lib/clinical/catalog";
import { careGaps } from "@/lib/clinical/careGaps";
import { findLabTest } from "@/lib/clinical/catalog";
import { sameUnit } from "@/lib/hl7";
import { bmi, egfrCkdEpi2021, egfrTrend, fib4, kfre, news2, qsofa, type Sex, type Vitals } from "@/lib/clinical/scores";
import { mustBeIds } from "@/lib/bound";

const DAY = 24 * 3600 * 1000;
const codeToKey = Object.fromEntries(Object.entries(VITALS).map(([k, v]) => [v.code, k])) as Record<string, VitalKey>;

export interface VitalSet {
  at: Date;
  values: Partial<Record<VitalKey, number>>;
  onOxygen?: boolean;
  consciousness?: string;
}

export const ageOn = (dob: Date, now = new Date()) => {
  const years = now.getFullYear() - dob.getFullYear();
  const hadBirthday = now.getMonth() > dob.getMonth() || (now.getMonth() === dob.getMonth() && now.getDate() >= dob.getDate());
  return hadBirthday ? years : years - 1;
};

type VitalRow = { code: string; effectiveDateTime: Date; valueQuantity: unknown; valueString: string | null };

/** Group vital-sign observations taken at the same moment into one set, newest first. */
export function toVitalSets(observations: VitalRow[]): VitalSet[] {
  const sets = new Map<number, VitalSet>();
  for (const o of observations) {
    const t = o.effectiveDateTime.getTime();
    const set = sets.get(t) ?? { at: o.effectiveDateTime, values: {} };
    if (o.code === ON_OXYGEN) set.onOxygen = o.valueString === "true";
    else if (o.code === CONSCIOUSNESS) set.consciousness = o.valueString ?? undefined;
    else if (codeToKey[o.code] && o.valueQuantity !== null) set.values[codeToKey[o.code]] = Number(o.valueQuantity);
    sets.set(t, set);
  }
  return [...sets.values()].sort((a, b) => b.at.getTime() - a.at.getTime());
}

/** NEWS2 input from one set of vitals. */
export const toScoreInput = (s: VitalSet): Vitals => ({ ...s.values, onOxygen: s.onOxygen, alert: s.consciousness === undefined ? undefined : s.consciousness === ACVPU[0] });

/** Everything in the record. No authorization here: callers below decide who may see it. */
async function readChart(patientId: string) {
  const patient = await db.patient.findFirst({
    where: { id: patientId, deletedAt: null },
    include: {
      telecoms: true,
      deathRecords: { orderBy: { requestedAt: "desc" }, take: 50 }, // shortcut: the 50 newest steps, read the step in force by itself if a record ever has more
      messageConsents: { orderBy: [{ replacedAt: { sort: "desc", nulls: "first" } }, { at: "desc" }], take: 20 }, // the current answers first, so they are never cut off
      addresses: { where: { isPrimary: true }, take: 1 },
      observations: { where: { category: "vital-signs", status: "FINAL" }, orderBy: { effectiveDateTime: "desc" }, take: 300 },
      conditions: { where: { verificationStatus: { not: "ENTERED_IN_ERROR" } }, orderBy: { recordedDate: "desc" } },
      allergies: { where: { clinicalStatus: "ACTIVE", verificationStatus: { not: "ENTERED_IN_ERROR" } } },
      medications: { where: { status: "ACTIVE" }, orderBy: { authoredOn: "desc" }, include: { dispenses: { orderBy: { dispensedAt: "desc" }, take: 1 } } },
      labOrders: { where: { status: { not: "CANCELLED" } }, orderBy: { orderedAt: "desc" }, take: 10 },
      labResults: { orderBy: { collectedAt: "desc" }, take: 150 },
      immunizations: { orderBy: { occurredAt: "desc" } },
      notes: { orderBy: { createdAt: "desc" }, take: 25 },
      admissions: { where: { status: "ADMITTED" }, take: 1, include: { bed: { include: { ward: { select: { name: true } } } } } },
      appointments: { where: { start: { gte: new Date(Date.now() - DAY) }, status: { in: ["REQUESTED", "BOOKED", "ARRIVED"] } }, orderBy: { start: "asc" }, take: 5 },
    },
  });
  if (!patient) throw notFound("Patient not found.");

  return { ...patient, vitals: toVitalSets(patient.observations) };
}

export type Chart = Awaited<ReturnType<typeof readChart>>;
/** Care that is due for one patient, for worklists. No audit row here: the list that calls it records its own view. */
export const careGapsOf = async (patientId: string, now = new Date()) => derive(await readChart(patientId), now).gaps;

const latestVital = (chart: Chart, key: VitalKey) => chart.vitals.find((s) => s.values[key] !== undefined);
/** True when a result is in the unit the catalogue (and so every formula here) expects. A creatinine typed in µmol/L read as mg/dL would give a wildly wrong kidney function. */
export const inCatalogueUnit = (l: { testName: string; unit: string }) => {
  const known = findLabTest(l.testName);
  return !known || !l.unit || sameUnit(l.unit, known.unit);
};
const latestLab = (chart: Chart, name: string) => chart.labResults.find((l) => l.testName.toLowerCase() === name && inCatalogueUnit(l));

/** Scores and care gaps computed from the chart. Pure, so it is unit-tested with plain objects. */
export function derive(chart: Chart, now = new Date()) {
  const age = ageOn(chart.dateOfBirth, now);
  const sex: Sex | undefined = chart.gender === "MALE" ? "male" : chart.gender === "FEMALE" ? "female" : undefined;
  const activeCodes = chart.conditions.filter((c) => ["ACTIVE", "RECURRENCE", "RELAPSE"].includes(c.clinicalStatus)).map((c) => c.code);

  // Early-warning scores describe the patient now, so only vitals from the last 24 hours count.
  const recent = chart.vitals[0] && now.getTime() - chart.vitals[0].at.getTime() < DAY ? chart.vitals[0] : undefined;
  const v = recent && toScoreInput(recent);

  const w = latestVital(chart, "weightKg")?.values.weightKg;
  const h = latestVital(chart, "heightCm")?.values.heightCm;
  const bodyMass = w && h ? bmi(w, h, true) : undefined;

  const egfrLab = latestLab(chart, "egfr");
  const creat = latestLab(chart, "creatinine");
  const egfr =
    egfrLab && (!creat || egfrLab.collectedAt >= creat.collectedAt) ? { value: Math.round(egfrLab.value), at: egfrLab.collectedAt, computed: false }
    : creat && sex && age >= 18 ? { value: egfrCkdEpi2021(creat.value, age, sex), at: creat.collectedAt, computed: true }
    : undefined;

  // The score before this one, when it was taken within a day and from the same set of measurements: a rising score matters more than a single value.
  const prior = recent && chart.vitals[1] && recent.at.getTime() - chart.vitals[1].at.getTime() < DAY ? news2(toScoreInput(chart.vitals[1])) : undefined;
  const now2 = v && news2(v);
  const news2Before = prior && now2 && prior.missing.join() === now2.missing.join() ? { score: prior.score, at: chart.vitals[1].at } : undefined;

  // Kidney trend: every eGFR on file, lab-reported or calculated from creatinine, one per day.
  const perDay = new Map<string, { at: Date; value: number }>();
  for (const l of [...chart.labResults].reverse()) {
    if (!inCatalogueUnit(l)) continue;
    const name = l.testName.toLowerCase(), key = l.collectedAt.toISOString().slice(0, 10);
    if (name === "egfr") perDay.set(key, { at: l.collectedAt, value: l.value });
    else if (name === "creatinine" && sex && l.value > 0 && ageOn(chart.dateOfBirth, l.collectedAt) >= 18 && !perDay.has(key)) perDay.set(key, { at: l.collectedAt, value: egfrCkdEpi2021(l.value, ageOn(chart.dateOfBirth, l.collectedAt), sex) });
  }
  const kidneyTrend = egfrTrend([...perDay.values()]);
  const acr = latestLab(chart, "urine acr");
  const kidneyFailure = egfr && egfr.value > 0 && egfr.value < 60 && acr && acr.value > 0 && sex && age >= 18 ? { ...kfre(age, sex, egfr.value, acr.value), acrAt: acr.collectedAt } : undefined;

  // Liver fibrosis index: only from AST, ALT and platelets taken within 30 days of each other.
  const [ast, alt, plt] = ["ast", "alt", "platelets"].map((n) => latestLab(chart, n));
  const liverTimes = [ast, alt, plt].map((l) => l?.collectedAt.getTime() ?? NaN);
  const liver = ast && alt && plt && age >= 35 && ast.value > 0 && alt.value > 0 && plt.value > 0 && Math.max(...liverTimes) - Math.min(...liverTimes) <= 30 * DAY
    ? { ...fib4(age, ast.value, alt.value, plt.value), at: new Date(Math.max(...liverTimes)) } : undefined;

  const lastDone: Record<string, Date | undefined> = {};
  for (const l of [...chart.labResults].reverse()) lastDone[l.testName.toLowerCase()] = l.collectedAt;
  lastDone["blood pressure"] = latestVital(chart, "systolicBp")?.at;
  for (const im of [...chart.immunizations].reverse()) {
    const n = im.vaccine.toLowerCase();
    const key = /influenza|flu\b/.test(n) ? "influenza vaccine" : /pneumo|pcv|ppsv/.test(n) ? "pneumococcal vaccine" : /tetanus|tdap|\btd\b/.test(n) ? "tetanus vaccine" : undefined;
    if (key) lastDone[key] = im.occurredAt;
  }
  const gaps = sex
    ? careGaps({ ageYears: age, sex, bmi: bodyMass?.value, conditionCodes: activeCodes, activeMedications: chart.medications.map((m) => m.medicationDisplay), lastDone, now })
    : [];

  return { age, sex, activeCodes, vitalsAt: recent?.at, news2: now2, news2Before, qsofa: v && qsofa(v), bmi: bodyMass, egfr, kidneyTrend, kidneyFailure, liver, gaps };
}

const day = (d: Date) => d.toISOString().slice(0, 10);

/**
 * The chart as numbered, self-contained facts. This is the only patient text a model sees,
 * and each fact id is what an AI statement must cite to be considered grounded.
 */
export function chartFacts(chart: Chart, now = new Date()): { id: string; text: string }[] {
  const d = derive(chart, now);
  const facts: { id: string; text: string }[] = [{ id: "P1", text: `Patient: ${d.age}-year-old ${d.sex ?? "person"}${chart.bloodGroup ? `, blood group ${chart.bloodGroup}` : ""}` }];
  chart.conditions.forEach((c, i) => facts.push({ id: `C${i + 1}`, text: `Problem: ${c.codeDisplay} (${c.code}), ${c.clinicalStatus.toLowerCase()}${c.onsetDate ? `, since ${day(c.onsetDate)}` : ""}` }));
  chart.allergies.forEach((a, i) => facts.push({ id: `A${i + 1}`, text: `Allergy: ${a.codeDisplay}${a.reactionManifestation ? `, reaction ${a.reactionManifestation}` : ""}${a.reactionSeverity ? ` (${a.reactionSeverity.toLowerCase()})` : ""}` }));
  chart.medications.forEach((m, i) => facts.push({ id: `M${i + 1}`, text: `Medication: ${m.medicationDisplay}${m.dosageInstruction ? `, ${m.dosageInstruction}` : ""}, started ${day(m.authoredOn)}` }));
  chart.vitals.slice(0, 3).forEach((s, i) => {
    const x = s.values;
    const parts = [x.systolicBp && x.diastolicBp ? `BP ${x.systolicBp}/${x.diastolicBp} mmHg` : "", x.heartRate ? `HR ${x.heartRate}/min` : "", x.respiratoryRate ? `RR ${x.respiratoryRate}/min` : "", x.spo2 ? `SpO2 ${x.spo2}%` : "", x.temperatureC ? `Temp ${x.temperatureC} C` : "", x.weightKg ? `Weight ${x.weightKg} kg` : ""].filter(Boolean);
    if (parts.length) facts.push({ id: `V${i + 1}`, text: `Vitals on ${day(s.at)}: ${parts.join(", ")}` });
  });
  const perTest = new Map<string, number>();
  let n = 0;
  for (const l of chart.labResults) {
    const seen = perTest.get(l.testName) ?? 0;
    if (seen >= 2) continue; // latest two per test: enough to describe a trend
    perTest.set(l.testName, seen + 1);
    facts.push({ id: `L${++n}`, text: `Lab on ${day(l.collectedAt)}: ${l.testName} ${l.value} ${l.unit} (${l.interpretation})${l.isAbnormal && !l.acknowledgedAt ? ", not yet acknowledged" : ""}` });
  }
  chart.immunizations.slice(0, 8).forEach((im, i) => facts.push({ id: `I${i + 1}`, text: `Immunization: ${im.vaccine} on ${day(im.occurredAt)}` }));
  if (d.kidneyTrend) facts.push({ id: "E2", text: `eGFR is changing by ${d.kidneyTrend.perYear} mL/min/1.73m2 per year over ${d.kidneyTrend.results} results in ${d.kidneyTrend.days} days${d.kidneyTrend.rapid ? " (rapid progression by KDIGO 2012)" : ""}` });
  if (d.kidneyFailure) facts.push({ id: "K1", text: `Kidney Failure Risk Equation: ${d.kidneyFailure.twoYear}% chance of kidney failure in 2 years, ${d.kidneyFailure.fiveYear}% in 5 years` });
  if (d.liver) facts.push({ id: "F1", text: `FIB-4 liver fibrosis index ${d.liver.value} (${d.liver.band} likelihood of advanced fibrosis)` });
  if (d.egfr?.computed) facts.push({ id: "E1", text: `Calculated eGFR ${d.egfr.value} mL/min/1.73m2 (CKD-EPI 2021) from creatinine on ${day(d.egfr.at)}` });
  return facts;
}

/** Clinician view of a chart. */
export async function loadChart(actor: Actor, patientId: string) {
  authorize(actor, "clinical:read");
  mustBeIds(patientId);
  await assertChartAccess(actor, patientId);
  const chart = await readChart(patientId);
  await audit(actor, { type: "read", action: "chart.view", resourceType: "Patient", resourceId: patientId, patientId });
  return chart;
}

/** A patient's view of their own chart. The id comes from the session, never from the request. */
export async function loadOwnChart(actor: Actor) {
  const patientId = ownPatientId(actor);
  const chart = await readChart(patientId);
  await audit(actor, { type: "read", action: "portal.chart.view", resourceType: "Patient", resourceId: patientId, patientId });
  // Draft notes are the clinician's working copy and are not part of what the patient sees.
  return { ...chart, deathRecords: [], notes: chart.notes.filter((n) => n.status === "SIGNED") }; // the death record is the staff's: none of it travels to the portal
}

/** Chart read for a write path or AI task that has already authorized and will write its own audit row. */
export const chartForTask = readChart;
