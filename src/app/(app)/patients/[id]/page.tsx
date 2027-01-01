import { listStudies, MODALITIES, visionModel } from "@/server/imaging";
import { ImagingReport } from "@/components/chart/ImagingReport";
import Link from "next/link";
import { notFound } from "next/navigation";
import { can, requireUser, type Actor } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { BRAND } from "@/lib/brand";
import { LANGUAGES } from "@/lib/ai/languages";
import { ACVPU, LAB_TESTS, VITALS, type VitalKey } from "@/lib/clinical/catalog";
import { ckdStage } from "@/lib/clinical/scores";
import { cn, formatDate, formatDateTime } from "@/lib/utils";
import { ActionButton, ActionForm } from "@/components/action-form";
import { MessageConsent } from "@/components/message-consent";
import { DeathRecord } from "@/components/death-record";
import { Callout, Empty, NEWS_TONE, Pill, RESULT_TONE } from "@/components/tone";
import { PatientFields } from "@/components/patient-fields";
import { AbhaCheck } from "@/components/abha-check";
import { env } from "@/lib/env";
import { AiBrief } from "@/components/chart/ai-brief";
import { PrescribeForm } from "@/components/chart/prescribe-form";
import { ProblemPicker } from "@/components/chart/problem-picker";
import { ScribePanel } from "@/components/chart/scribe-panel";
import { TrendChart } from "@/components/chart/trend-chart";
import * as act from "@/app/actions";
import { LetterEditor } from "@/components/chart/letter-editor";
import { DicomViewer } from "@/components/chart/dicom-viewer";
import { speechReady } from "@/lib/ai/speech";
import { careTeam, NOT_ON_TEAM, RESTRICTED, TEAM_REASONS, TEAM_VISIT_MONTHS } from "@/server/access";
import { ROLE_LABEL } from "@/lib/auth/roles";
import { attendingChoices, freeBeds, staysOf } from "@/server/inpatient";
import { listPractitioners, REMINDER_OUTCOMES } from "@/server/appointments";
import { reportsFor, unfiledHistory, unfiledResults } from "@/server/lab";
import { REPORT_TESTS } from "@/lib/labReport";
import { LabReportCard } from "@/components/chart/lab-report";
import { referralsOf } from "@/server/referrals";
import { operationsOf, papersOf, surgeonChoices, theatres } from "@/server/theatre";
import { PreparationForm } from "@/components/chart/preparation-form";
import { AnaestheticRecordForm, OperationNoteForm } from "@/components/chart/operation-note";
import { CountSheet, ImplantList } from "@/components/chart/theatre-sheet";
import { ANAESTHESIA, ASA, asaLabel, canSignRecord, OP_STATUS, noneAsk, paperNote, paperState, plannedAs, saidAsk, SIDES, type Anaesthesia, type Side } from "@/lib/theatre";
import { dayOf } from "@/lib/death";
import { derive, loadChart, type Chart } from "@/server/chart";
import { getPatient } from "@/server/patients";
import { address } from "@/lib/bound";

const TABS = [["summary", "Summary"], ["vitals", "Vitals"], ["medications", "Medications"], ["results", "Results"], ["imaging", "Imaging"], ["notes", "Notes"], ["care", "Stays and referrals"], ["record", "Record"]] as const;
const isoDay = (d: Date) => d.toLocaleDateString("en-CA");
const phoneOf = (p: { telecoms: { system: string; value: string }[] }, system: string) => p.telecoms.find((t) => t.system === system)?.value;

function defaults(p: Awaited<ReturnType<typeof getPatient>> | Chart) {
  const a = p.addresses[0];
  return {
    firstName: p.firstName, lastName: p.lastName, dateOfBirth: p.dateOfBirth.toISOString().slice(0, 10), gender: p.gender, phone: phoneOf(p, "PHONE"), email: phoneOf(p, "EMAIL"),
    bloodGroup: p.bloodGroup ?? undefined, abhaId: p.abhaId ?? undefined, preferredLanguage: p.preferredLanguage, noReminders: p.noReminders, addressLine: a?.line1, city: a?.city, state: a?.state, postalCode: a?.postalCode,
  };
}

async function load<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof AppError && e.status === 404) notFound();
    throw e;
  }
}

/** The ABHA check under the registration form: shown when checks are switched on, or to say what an earlier check found. */
function Abha({ p }: { p: { id: string; abhaId: string | null; abhaVerifiedAt: Date | null; abhaVerifiedVia: string | null; abhaCheckNote: string | null } }) {
  const mode = env().ABDM_MODE;
  if (!p.abhaId || (mode === "off" && !p.abhaVerifiedAt)) return null;
  const status = !p.abhaVerifiedAt ? "This number has not been checked with ABDM."
    : p.abhaVerifiedVia === "practice" ? `Practice check on ${formatDate(p.abhaVerifiedAt)}. No real verification has been made.`
    : `Checked with ${p.abhaVerifiedVia} on ${formatDate(p.abhaVerifiedAt)}: the number belongs to the person who held the phone.${p.abhaCheckNote ? ` ABDM's record differed from the registration then: ${p.abhaCheckNote}` : ""}`;
  if (mode === "off") return <p className="mt-4 border-t pt-3 text-sm">{status}</p>;
  return <AbhaCheck key={p.abhaId} start={act.startAbhaCheckAction.bind(null, p.id)} finish={act.finishAbhaCheckAction.bind(null, p.id)} status={status} practice={mode === "mock"} />;
}

/** One line under the name, on every tab: nobody should miss that the patient has died, or is reported to have. */
const died = (p: { deceasedBoolean: boolean; dateOfDeath: Date | null }) =>
  p.deceasedBoolean && <p className="text-sm"><Pill tone={p.dateOfDeath ? "slate" : "amber"}>{p.dateOfDeath ? `died ${formatDate(p.dateOfDeath)}` : "reported as having died, not confirmed"}</Pill> <a href="?tab=record#death-record" className="font-medium text-primary hover:underline">Death record</a></p>;

export default async function ChartPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string }> }) {
  const [{ id }, { tab = "summary" }] = await Promise.all([params, address(searchParams)]);
  const actor = await requireUser();

  const me = { id: actor.id, clinical: can(actor, "death:confirm") };
  // Front desk and administrators see registration details only, never the clinical chart.
  if (!can(actor, "clinical:read")) {
    const p = await load(() => getPatient(actor, id));
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <Link href="/patients" className="text-sm font-medium text-primary hover:underline">← Patients</Link>
        <h1>{p.firstName} {p.lastName}</h1>
        {died(p)}
        <p className="hint">MRN {p.mrn} · Your role can see and update registration details. Clinical information is limited to the care team.</p>
        <div className="panel">
          {can(actor, "patients:write")
            ? <><ActionForm action={act.updatePatientAction.bind(null, id)} submit="Save details" keepValues><PatientFields d={defaults(p)} /></ActionForm><Abha p={p} /><MessageConsent patientId={id} phone={phoneOf(p, "PHONE")} dateOfBirth={p.dateOfBirth} answers={p.messageConsents} className="mt-4 space-y-3 border-t pt-3" /><div className="mt-4 border-t pt-3"><OwnPhysician actor={actor} patient={p} /></div></>
            : <Empty>You do not have permission to edit this record.</Empty>}
          <DeathRecord patient={p} steps={p.deathRecords} me={me} canWrite={can(actor, "patients:write")} className="mt-4 space-y-3 border-t pt-3" />
          {can(actor, "theatre:paper") && <DeskPapers actor={actor} patientId={id} />}

        </div>
        {can(actor, "users:manage") && <ActionButton action={act.archivePatientAction.bind(null, id)} variant="destructive" confirm="Archive this patient? The record is kept but hidden from lists and search.">Archive patient</ActionButton>}
      </div>
    );
  }

  let chart: Chart;
  try {
    chart = await load(() => loadChart(actor, id));
  } catch (e) {
    if (!(e instanceof AppError) || e.status !== RESTRICTED) throw e;
    const outside = e.message === NOT_ON_TEAM;
    return (
      <div className="mx-auto max-w-xl space-y-4">
        <Link href="/patients" className="text-sm font-medium text-primary hover:underline">← Patients</Link>
        <h1>{outside ? "Not on this patient’s care team" : "Restricted record"}</h1>
        <Callout tone="amber" title="Opening this record needs a reason">{outside ? "This clinic opens a chart to the patient’s care team, and you are not on it." : "The patient or the clinic has asked for extra privacy on this record."} You can open it for their care. Your name, the time and the reason you give are recorded, and the patient can see them.</Callout>
        <div className="panel">
          <ActionForm action={act.breakGlassAction.bind(null, id)} submit="Open the record">
            <div><label className="label" htmlFor="reason">Why do you need this record?</label><input id="reason" name="reason" required minLength={10} maxLength={300} className="field" placeholder="Seeing the patient in clinic today" /></div>
          </ActionForm>
        </div>
      </div>
    );
  }
  const d = derive(chart);
  const stay = chart.admissions[0];
  const tabs = TABS.filter(([t]) => t !== "imaging" || can(actor, "imaging:read"));
  const current = tabs.some(([t]) => t === tab) ? tab : "summary";

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <header className="panel space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h1>{chart.firstName} {chart.lastName}</h1>
          <p className="flex items-center gap-2 text-sm tabular-nums">{chart.restricted && <Pill tone="amber">restricted record</Pill>}MRN {chart.mrn}</p>
        </div>
        {died(chart)}
        {stay && <p className="text-sm"><Pill tone="blue">in hospital</Pill> {stay.bed.ward.name}, bed {stay.bed.label} since {formatDate(stay.admittedAt)} · {stay.reason}{can(actor, "inpatient:read") && <> · <Link href={`/wards/stay/${stay.id}`} className="font-medium text-primary hover:underline">Open stay</Link></>}</p>}
        <p className="text-sm">
          {d.age} years · {chart.gender.toLowerCase()} · born {formatDate(chart.dateOfBirth)}
          {chart.bloodGroup ? ` · blood group ${chart.bloodGroup}` : ""} · speaks {LANGUAGES[chart.preferredLanguage] ?? chart.preferredLanguage}
          {phoneOf(chart, "PHONE") ? ` · ${phoneOf(chart, "PHONE")}` : ""}
        </p>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-medium">Allergies:</span>
          {chart.allergies.length === 0 ? <span className="hint">none recorded (not the same as no known allergies; ask the patient)</span>
            : chart.allergies.map((a) => <Pill key={a.id} tone="red">{a.codeDisplay}{a.reactionManifestation ? ` → ${a.reactionManifestation}` : ""}</Pill>)}
        </div>
      </header>

      <nav aria-label="Chart sections" className="no-print flex gap-1 overflow-x-auto border-b">
        {tabs.map(([t, label]) => (
          <Link key={t} href={`/patients/${id}?tab=${t}`} aria-current={current === t ? "page" : undefined}
            className={cn("shrink-0 border-b-2 px-3 py-2 text-sm font-medium", current === t ? "border-primary text-primary" : "border-transparent text-foreground/70 hover:text-foreground")}>{label}</Link>
        ))}
      </nav>

      {current === "summary" && <Summary chart={chart} d={d} actor={actor} />}
      {current === "vitals" && <VitalsTab chart={chart} actor={actor} />}
      {current === "medications" && <MedicationsTab chart={chart} actor={actor} />}
      {current === "results" && <ResultsTab chart={chart} actor={actor} />}
      {current === "imaging" && <ImagingTab chart={chart} actor={actor} />}
      {current === "notes" && <NotesTab chart={chart} actor={actor} />}
      {current === "care" && <CareTab chart={chart} actor={actor} />}
      {current === "record" && <RecordTab chart={chart} actor={actor} />}
    </div>
  );
}

type TabProps = { chart: Chart; actor: Actor };

function Summary({ chart, d, actor }: TabProps & { d: ReturnType<typeof derive> }) {
  const write = can(actor, "clinical:write");
  const active = chart.conditions.filter((c) => c.clinicalStatus !== "RESOLVED" && c.clinicalStatus !== "INACTIVE");
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section className="panel space-y-3" aria-labelledby="scores">
        <h2 id="scores">Calculated from this chart</h2>
        {d.news2 ? (
          <Callout tone={NEWS_TONE[d.news2.risk]} title={`NEWS2 ${d.news2.score} · ${d.news2.risk} risk${d.news2Before ? (d.news2.score > d.news2Before.score ? ` · rising, was ${d.news2Before.score}` : d.news2.score < d.news2Before.score ? ` · falling, was ${d.news2Before.score}` : " · unchanged") : ""}`}>
            <p>{d.news2.action}</p>
            <p className="mt-1 text-xs opacity-80">From vitals at {formatDateTime(d.vitalsAt)}{d.news2.missing.length ? `. Not recorded, so not scored: ${d.news2.missing.join(", ")}` : ""}. Royal College of Physicians, 2017.</p>
          </Callout>
        ) : <p className="hint">No vitals in the last 24 hours, so no early-warning score.</p>}
        {d.qsofa?.positive && <Callout tone="red" title={`qSOFA ${d.qsofa.score} of 3: consider sepsis`}>Sepsis-3 bedside criteria met. Assess for infection and organ dysfunction.</Callout>}
        {d.kidneyTrend?.rapid && <Callout tone="amber" title={`Kidney function is falling fast: ${d.kidneyTrend.perYear} per year`}>A sustained fall of more than 5 mL/min/1.73 m² a year is rapid progression (KDIGO 2012). From {d.kidneyTrend.results} results over {d.kidneyTrend.days} days. Check for a reversible cause and consider referral.</Callout>}
        <dl className="grid grid-cols-2 gap-3 text-sm">
          {d.kidneyTrend && !d.kidneyTrend.rapid && <div><dt className="hint">Kidney trend</dt><dd>{d.kidneyTrend.perYear > 0 ? "+" : ""}{d.kidneyTrend.perYear} per year <span className="hint">({d.kidneyTrend.results} results, {d.kidneyTrend.days} days)</span></dd></div>}
          {d.kidneyFailure && <div><dt className="hint">Risk of kidney failure</dt><dd>{d.kidneyFailure.twoYear}% in 2 years · {d.kidneyFailure.fiveYear}% in 5 years <span className="hint">(KFRE, Tangri 2016, from eGFR and urine ACR of {formatDate(d.kidneyFailure.acrAt)}; a population estimate, not a certainty)</span></dd></div>}
          {d.liver && <div><dt className="hint">Liver fibrosis index (FIB-4)</dt><dd>{d.liver.value} · {d.liver.band === "low" ? "advanced fibrosis unlikely" : d.liver.band === "high" ? "advanced fibrosis likely: assess further" : "indeterminate: consider a second test"} <span className="hint">(Sterling 2006, cut-offs 1.3 and 2.67{d.age >= 65 ? "; less specific over 65" : ""}, {formatDate(d.liver.at)})</span></dd></div>}
          <div><dt className="hint">Body mass index</dt><dd>{d.bmi ? <>{d.bmi.value} kg/m² · {d.bmi.category} <span className="hint">(Asia-Pacific cut-offs)</span></> : "Needs weight and height"}</dd></div>
          <div><dt className="hint">Kidney function (eGFR)</dt><dd>{d.egfr ? <>{d.egfr.value} · stage {ckdStage(d.egfr.value)} <span className="hint">({d.egfr.computed ? "CKD-EPI 2021 from creatinine" : "lab-reported"}, {formatDate(d.egfr.at)})</span></> : "No creatinine on file"}</dd></div>
        </dl>
      </section>

      <section className="panel space-y-2" aria-labelledby="gaps">
        <h2 id="gaps">Care that is due ({d.gaps.length})</h2>
        {d.gaps.length === 0 ? <Empty>Nothing is overdue by the rules this system checks.</Empty> : (
          <ul className="divide-y text-sm">
            {d.gaps.map((g) => (
              <li key={g.id} className="py-2">
                <p className="font-medium">{g.title} {g.priority === "high" && <Pill tone="amber">high priority</Pill>}</p>
                <p>{g.why}</p>
                <p className="hint text-xs">{g.source}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      {can(actor, "ai:use") && (
        <section className="panel space-y-2 lg:col-span-2" aria-labelledby="brief">
          <h2 id="brief">Pre-visit brief</h2>
          <AiBrief action={act.briefAction.bind(null, chart.id)} assistant={BRAND.assistant} />
        </section>
      )}

      <section className="panel space-y-3" aria-labelledby="problems">
        <h2 id="problems">Problems</h2>
        {active.length === 0 ? <Empty>No active problems recorded.</Empty> : (
          <ul className="divide-y text-sm">
            {active.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-3 py-2">
                <span><span className="mr-2 font-medium tabular-nums">{c.code}</span>{c.codeDisplay}{c.onsetDate ? <span className="hint"> · since {formatDate(c.onsetDate, "MMM yyyy")}</span> : null}</span>
                {write && <ActionButton action={act.resolveConditionAction.bind(null, chart.id, c.id)}>Resolve</ActionButton>}
              </li>
            ))}
          </ul>
        )}
        {write && <details><summary className="cursor-pointer text-sm font-medium text-primary">Add a problem</summary><ActionForm action={act.addConditionAction.bind(null, chart.id)} submit="Add problem" className="mt-3"><ProblemPicker /></ActionForm></details>}
      </section>

      <section className="panel space-y-3" aria-labelledby="allergies">
        <h2 id="allergies">Allergies</h2>
        {chart.allergies.length === 0 ? <Empty>None recorded.</Empty> : (
          <ul className="divide-y text-sm">
            {chart.allergies.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-3 py-2">
                <span><span className="font-medium">{a.codeDisplay}</span>{a.reactionManifestation ? ` · ${a.reactionManifestation}` : ""}{a.reactionSeverity ? ` · ${a.reactionSeverity.toLowerCase()}` : ""}</span>
                {write && <ActionButton action={act.removeAllergyAction.bind(null, chart.id, a.id)} confirm="Mark this allergy as entered in error?">Entered in error</ActionButton>}
              </li>
            ))}
          </ul>
        )}
        {write && (
          <details><summary className="cursor-pointer text-sm font-medium text-primary">Add an allergy</summary>
            <ActionForm action={act.addAllergyAction.bind(null, chart.id)} submit="Add allergy" className="mt-3">
              <div className="grid gap-2 sm:grid-cols-3">
                <div><label className="label" htmlFor="substance">Substance</label><input id="substance" name="substance" required className="field" placeholder="e.g. Penicillin" /></div>
                <div><label className="label" htmlFor="reaction">Reaction</label><input id="reaction" name="reaction" className="field" placeholder="e.g. rash" /></div>
                <div><label className="label" htmlFor="severity">Severity</label><select id="severity" name="severity" className="field" defaultValue=""><option value="">Not known</option><option value="MILD">Mild</option><option value="MODERATE">Moderate</option><option value="SEVERE">Severe</option></select></div>
              </div>
            </ActionForm>
          </details>
        )}
      </section>

      <section className="panel space-y-2" aria-labelledby="meds">
        <h2 id="meds">Current medicines ({chart.medications.length})</h2>
        {chart.medications.length === 0 ? <Empty>None.</Empty> : <ul className="space-y-1 text-sm">{chart.medications.map((m) => <li key={m.id}><span className="font-medium">{m.medicationDisplay}</span>{m.dosageInstruction ? ` · ${m.dosageInstruction}` : ""}</li>)}</ul>}
      </section>

      <section className="panel space-y-2" aria-labelledby="next">
        <h2 id="next">Coming appointments</h2>
        {chart.appointments.length === 0 ? <Empty>None booked.</Empty> : <ul className="space-y-1 text-sm">{chart.appointments.map((a) => <li key={a.id}>{formatDateTime(a.start)} · {a.reason} <Pill>{a.status.toLowerCase()}</Pill></li>)}</ul>}
      </section>
    </div>
  );
}

function VitalsTab({ chart, actor }: TabProps) {
  const keys = Object.keys(VITALS) as VitalKey[];
  const trend = [...chart.vitals].reverse().filter((s) => s.values.systolicBp || s.values.heartRate).map((s) => ({ label: formatDate(s.at, "d MMM"), systolicBp: s.values.systolicBp, diastolicBp: s.values.diastolicBp, heartRate: s.values.heartRate }));
  return (
    <div className="space-y-4">
      {can(actor, "clinical:write") && (
        <section className="panel" aria-labelledby="record-vitals">
          <h2 id="record-vitals" className="mb-3">Record vitals</h2>
          <ActionForm action={act.recordVitalsAction.bind(null, chart.id)} submit="Save vitals">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {keys.map((k) => (
                <div key={k}><label className="label" htmlFor={k}>{VITALS[k].label} <span className="hint">({VITALS[k].unit})</span></label><input id={k} name={k} type="number" step="any" min={VITALS[k].min} max={VITALS[k].max} inputMode="decimal" className="field" /></div>
              ))}
              <div><label className="label" htmlFor="consciousness">Consciousness</label><select id="consciousness" name="consciousness" defaultValue="" className="field"><option value="">Not assessed</option>{ACVPU.map((c) => <option key={c}>{c}</option>)}</select></div>
              <label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" name="onOxygen" className="h-4 w-4" /> On supplemental oxygen</label>
            </div>
          </ActionForm>
        </section>
      )}
      {trend.length > 1 && <section className="panel" aria-labelledby="trend"><h2 id="trend" className="mb-2">Blood pressure and heart rate</h2><TrendChart data={trend} /></section>}
      <section className="panel overflow-x-auto" aria-labelledby="history">
        <h2 id="history" className="mb-2">History</h2>
        {chart.vitals.length === 0 ? <Empty>No vitals recorded.</Empty> : (
          <table className="w-full text-sm">
            <thead><tr className="border-b text-left"><th className="py-2 font-medium">When</th><th className="font-medium">BP</th><th className="font-medium">Heart rate</th><th className="font-medium">Resp. rate</th><th className="font-medium">SpO₂</th><th className="font-medium">Temp</th><th className="font-medium">Weight</th><th className="font-medium">Consciousness</th></tr></thead>
            <tbody className="divide-y tabular-nums">
              {chart.vitals.slice(0, 20).map((s) => (
                <tr key={s.at.getTime()}>
                  <td className="py-2">{formatDateTime(s.at)}</td>
                  <td>{s.values.systolicBp ? `${s.values.systolicBp}/${s.values.diastolicBp ?? "–"}` : "–"}</td>
                  <td>{s.values.heartRate ?? "–"}</td><td>{s.values.respiratoryRate ?? "–"}</td>
                  <td>{s.values.spo2 ? `${s.values.spo2}%${s.onOxygen ? " on O₂" : ""}` : "–"}</td>
                  <td>{s.values.temperatureC ?? "–"}</td><td>{s.values.weightKg ?? "–"}</td><td>{s.consciousness ?? "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

function MedicationsTab({ chart, actor }: TabProps) {
  const prescriber = can(actor, "meds:prescribe");
  return (
    <div className="space-y-4">
      {prescriber && (
        <section className="panel" aria-labelledby="prescribe">
          <h2 id="prescribe">Prescribe</h2>
          <p className="hint mb-3">Checked against this patient&apos;s medicines, allergies, problems, age and kidney function before it is saved.</p>
          <PrescribeForm action={act.prescribeAction.bind(null, chart.id)} />
        </section>
      )}
      <section className="panel" aria-labelledby="active-meds">
        <div className="mb-2 flex items-center justify-between gap-2"><h2 id="active-meds">Current medicines</h2>{chart.medications.length > 0 && <Link href={`/patients/${chart.id}/prescription`} className="text-sm font-medium text-primary hover:underline">Print prescription</Link>}</div>
        {chart.medications.length === 0 ? <Empty>None.</Empty> : (
          <ul className="divide-y text-sm">
            {chart.medications.map((m) => (
              <li key={m.id} className="flex items-start justify-between gap-3 py-2">
                <div>
                  <p className="font-medium">{m.medicationDisplay}</p>
                  <p>{m.dosageInstruction}{m.duration ? ` · ${m.duration}` : ""}</p>
                  <p className="hint">Started {formatDate(m.authoredOn)} · {m.dispenses[0] ? `handed over by the pharmacy ${formatDate(m.dispenses[0].dispensedAt)} (${m.dispenses[0].quantity})` : "not yet collected from the pharmacy"}</p>
                  {m.note && <p className="mt-1 text-xs text-amber-900">{m.note}</p>}
                </div>
                {prescriber && <ActionButton action={act.stopMedicationAction.bind(null, chart.id, m.id)} confirm={`Stop ${m.medicationDisplay}?`}>Stop</ActionButton>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

async function ResultsTab({ chart, actor }: TabProps) {
  const [{ rows: unfiled }, dealtWith, reports] = await Promise.all([unfiledResults(actor, chart.id), unfiledHistory(actor, chart.id), reportsFor(actor, chart.id)]);
  return (
    <div className="space-y-4">
      {(can(actor, "labs:order") || chart.labOrders.length > 0) && (
        <section className="panel space-y-3" aria-labelledby="lab-orders">
          <h2 id="lab-orders">Tests ordered</h2>
          {chart.labOrders.length === 0 ? <Empty>None.</Empty> : (
            <ul className="divide-y text-sm">
              {chart.labOrders.map((o) => (
                <li key={o.id} className="flex items-start justify-between gap-3 py-2">
                  <div>
                    <p className="font-medium">{o.tests.join(", ")}</p>
                    <p className="hint">{o.orderedByName}, {formatDate(o.orderedAt)}{o.reason ? ` · ${o.reason}` : ""}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    {o.priority === "URGENT" && <Pill tone="red">urgent</Pill>}
                    <Pill tone={o.status === "RESULTED" ? "green" : o.status === "COLLECTED" ? "blue" : "slate"}>{o.status === "RESULTED" ? "results in" : o.status === "COLLECTED" ? "sample collected" : "awaiting sample"}</Pill>
                    {can(actor, "labs:order") && o.status !== "RESULTED" && <ActionButton action={act.cancelLabOrderAction.bind(null, chart.id, o.id)} confirm="Cancel this order?">Cancel</ActionButton>}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {can(actor, "labs:order") && (
            <ActionForm action={act.orderLabsAction.bind(null, chart.id)} submit="Order tests">
              <fieldset>
                <legend className="label">Order tests</legend>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
                  {[...LAB_TESTS.map((t) => t.name), ...REPORT_TESTS].map((t) => <label key={t} className="flex items-center gap-2"><input type="checkbox" name="tests" value={t} /> {t}</label>)}
                </div>
              </fieldset>
              <div className="grid gap-3 sm:grid-cols-3">
                <div><label className="label" htmlFor="priority">Priority</label><select id="priority" name="priority" className="field" defaultValue="ROUTINE"><option value="ROUTINE">Routine</option><option value="URGENT">Urgent</option></select></div>
                <div className="sm:col-span-2"><label className="label" htmlFor="reason">Reason <span className="hint">(optional)</span></label><input id="reason" name="reason" maxLength={300} className="field" /></div>
              </div>
            </ActionForm>
          )}
        </section>
      )}
      {can(actor, "labs:write") && (
        <section className="panel" aria-labelledby="add-result">
          <h2 id="add-result" className="mb-3">Add a result</h2>
          <ActionForm action={act.addLabAction.bind(null, chart.id)} submit="Add result">
            <div className="grid gap-3 sm:grid-cols-4">
              <div><label className="label" htmlFor="testName">Test</label><input id="testName" name="testName" list="lab-tests" required className="field" autoComplete="off" /><datalist id="lab-tests">{LAB_TESTS.map((t) => <option key={t.name} value={t.name} />)}</datalist></div>
              <div><label className="label" htmlFor="value">Value</label><input id="value" name="value" type="number" step="any" required className="field" /></div>
              <div><label className="label" htmlFor="unit">Unit <span className="hint">(blank for listed tests)</span></label><input id="unit" name="unit" className="field" /></div>
              <div><label className="label" htmlFor="collectedAt">Collected on</label><input id="collectedAt" name="collectedAt" type="date" required defaultValue={isoDay(new Date())} max={isoDay(new Date())} className="field" /></div>
            </div>
            <p className="hint">Listed tests are flagged against built-in reference ranges. For other tests add the range from the lab report.</p>
            <div className="grid max-w-sm grid-cols-2 gap-3">
              <div><label className="label" htmlFor="low">Range low</label><input id="low" name="low" type="number" step="any" className="field" /></div>
              <div><label className="label" htmlFor="high">Range high</label><input id="high" name="high" type="number" step="any" className="field" /></div>
            </div>
          </ActionForm>
        </section>
      )}
      {reports.length > 0 && (
        <section className="panel space-y-3" aria-labelledby="reports">
          <h2 id="reports">Cultures, microscopy and reports in words ({reports.length})</h2>
          <p className="hint">Shown as the laboratory reported them. Sensitive, intermediate and resistant are the laboratory&apos;s own reading; nothing here is interpreted by the system.</p>
          {reports.map((r) => <LabReportCard key={r.id} report={r} canRead={can(actor, "labs:acknowledge")} />)}
        </section>
      )}
      <section className="panel overflow-x-auto" aria-labelledby="all-results">
        <h2 id="all-results" className="mb-2">Results</h2>
        {unfiled.length > 0 && <Callout tone={unfiled.some((u) => u.urgent) ? "red" : "amber"} title="Not everything the laboratory sent is here">{unfiled.length === 1 ? "A result" : `${unfiled.length} results`} from an outside laboratory could not be filed and {unfiled.length === 1 ? "is" : "are"} not shown below: {unfiled.map((u) => u.testName).join(", ")}.{unfiled.some((u) => u.urgent) && <strong> Would be critical if it is this patient&apos;s: {unfiled.filter((u) => u.urgent).map((u) => u.testName).join(", ")}.</strong>} <Link href="/results?list=unfiled" className="underline">See Results to review</Link>.</Callout>}
        {dealtWith.length > 0 && (
          <details className="mb-2 text-sm">
            <summary className="cursor-pointer font-medium text-primary">Results a laboratory sent that could not be filed, and what was done ({dealtWith.length})</summary>
            <ul className="mt-2 space-y-1">{dealtWith.map((u) => <li key={u.id}><strong>{u.testName}</strong>: {u.reason} <span className="hint">· received {formatDate(u.receivedAt)}</span><br />{u.resolution} <span className="hint">· {u.resolvedByName}, {u.resolvedAt ? formatDate(u.resolvedAt) : ""}</span></li>)}</ul>
          </details>
        )}
        {chart.labResults.length === 0 ? <Empty>No results on file.</Empty> : (
          <table className="w-full text-sm">
            <thead><tr className="border-b text-left"><th className="py-2 font-medium">Collected</th><th className="font-medium">Test</th><th className="font-medium">Result</th><th className="font-medium">Usual range</th><th className="font-medium">Reviewed</th></tr></thead>
            <tbody className="divide-y">
              {chart.labResults.map((r) => (
                <tr key={r.id}>
                  <td className="py-2">{formatDate(r.collectedAt)}</td><td>{r.testName}</td>
                  <td><strong>{r.value} {r.unit}</strong> <Pill tone={RESULT_TONE[r.interpretation]}>{r.interpretation}</Pill>{r.notes && <span className="hint block">{r.notes}</span>}</td>
                  <td className="hint">{r.referenceLow ?? "–"} to {r.referenceHigh ?? "–"}</td>
                  <td>{!r.isAbnormal ? <span className="hint">Not needed</span> : r.acknowledgedAt ? <span className="hint">{r.acknowledgedByName} · {formatDate(r.acknowledgedAt)}</span>
                    : can(actor, "labs:acknowledge") ? <ActionButton action={act.acknowledgeLabAction.bind(null, r.id)}>Acknowledge</ActionButton> : <Pill tone="amber">waiting for a physician</Pill>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

async function ImagingTab({ chart, actor }: TabProps) {
  const studies = await listStudies(actor, chart.id);
  const model = visionModel();
  const draftable = !!model && can(actor, "ai:use");
  return (
    <div className="space-y-4">
      {studies.length === 0 && <div className="panel"><Empty>No imaging on file.</Empty></div>}
      {studies.map((s) => (
        <article key={s.id} className="panel space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2>{MODALITIES[s.modality as keyof typeof MODALITIES] ?? s.modality}: {s.bodyPart}</h2>
              <p className="hint">{formatDate(s.performedAt)}{s.indication ? ` · ${s.indication}` : ""}</p>
            </div>
            <div className="flex items-center gap-2">
              <Pill tone={s.status === "REPORTED" ? "green" : "amber"}>{s.status === "REPORTED" ? "reported" : "awaiting report"}</Pill>
              {s.status !== "REPORTED" && can(actor, "imaging:write") && <ActionButton action={act.removeImagingAction.bind(null, chart.id, s.id)} confirm="Remove this study and its pictures? Use this only when it was filed against the wrong patient.">Remove</ActionButton>}
            </div>
          </div>
          {s.source === "DICOM" ? <DicomViewer imageIds={s.images.map((im) => im.id)} label={`${MODALITIES[s.modality as keyof typeof MODALITIES] ?? s.modality} of ${s.bodyPart}`} ct={s.modality === "CT"} /> : <>
          <div className="flex flex-wrap gap-3">
            {s.images.map((im, i) => (
              <a key={im.id} href={`/api/imaging/${im.id}`} target="_blank" rel="noreferrer" className="block rounded border bg-black">
                {/* eslint-disable-next-line @next/next/no-img-element -- patient images are served by an authorized, audited route, not the public image pipeline */}
                <img src={`/api/imaging/${im.id}`} alt={`${MODALITIES[s.modality as keyof typeof MODALITIES] ?? s.modality} of ${s.bodyPart}, picture ${i + 1} of ${s.images.length}`} className="max-h-80 w-auto" />
              </a>
            ))}
          </div>
          <p className="hint">These are pictures, not diagnostic-quality originals. Report from the original study where one exists.</p>
          </>}
          {s.source === "DICOM" && <p className="hint">DICOM study, {s.images.length} image{s.images.length === 1 ? "" : "s"}{s.accessionNumber ? ` · accession ${s.accessionNumber}` : ""}.</p>}
          {s.status === "REPORTED" ? (
            <div className="space-y-2 text-sm">
              <div><h3 className="label">Findings</h3><p className="whitespace-pre-line">{s.findings}</p></div>
              <div><h3 className="label">Impression</h3><p className="whitespace-pre-line">{s.impression}</p></div>
              <p className="hint">Reported and signed by {s.reportedByName}, {formatDateTime(s.reportedAt)}.{s.aiDrafted ? " An AI draft was generated for this study; the physician reviewed and signed the final text." : ""}</p>
            </div>
          ) : can(actor, "imaging:report") ? (
            <ImagingReport save={act.saveImagingReportAction.bind(null, chart.id, s.id)} draft={draftable ? act.draftImagingAction.bind(null, s.id) : undefined} initial={{ findings: s.findings ?? "", impression: s.impression ?? "" }} assistant={BRAND.assistant} />
          ) : <p className="hint">Waiting for a physician&apos;s report.</p>}
        </article>
      ))}
      {can(actor, "imaging:report") && !model && <p className="hint">AI drafting is off: no image model is configured for this clinic.</p>}
      {can(actor, "imaging:write") && (
        <section className="panel" aria-labelledby="add-imaging">
          <h2 id="add-imaging" className="mb-3">File a study</h2>
          <ActionForm action={act.uploadImagingAction.bind(null, chart.id)} submit="File study">
            <div className="grid gap-3 sm:grid-cols-4">
              <div><label className="label" htmlFor="modality">Type</label><select id="modality" name="modality" className="field" defaultValue="XR">{Object.entries(MODALITIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
              <div><label className="label" htmlFor="bodyPart">Body part</label><input id="bodyPart" name="bodyPart" required minLength={2} maxLength={80} className="field" placeholder="Chest PA" /></div>
              <div><label className="label" htmlFor="performedAt">Done on</label><input id="performedAt" name="performedAt" type="date" required defaultValue={isoDay(new Date())} max={isoDay(new Date())} className="field" /></div>
              <div><label className="label" htmlFor="indication">Reason <span className="hint">(optional)</span></label><input id="indication" name="indication" maxLength={300} className="field" /></div>
            </div>
            <div><label className="label" htmlFor="images">Pictures</label><input id="images" name="images" type="file" accept="image/png,image/jpeg" multiple required className="field" aria-describedby="images-hint" /><p id="images-hint" className="hint mt-1">Up to 3 PNG or JPEG pictures, 5 MB each: an export from the viewer or a photograph of the film. Check the name on the film matches this patient.</p></div>
          </ActionForm>
          <h3 className="label mb-2 mt-6">Or upload the original DICOM files</h3>
          <ActionForm action={act.uploadDicomAction.bind(null, chart.id)} submit="Upload DICOM study" variant="outline">
            <div><label className="label" htmlFor="dicom-files">DICOM files of one study</label><input id="dicom-files" name="files" type="file" accept=".dcm,.dicom,application/dicom" multiple required className="field" aria-describedby="dicom-hint" /><p id="dicom-hint" className="hint mt-1">Single-image DICOM files (X-ray, CT, MRI, ultrasound stills), greyscale or colour: uncompressed, or packed with RLE, JPEG or JPEG Lossless. JPEG 2000, JPEG-LS and multi-frame clips are not read. Up to 8 MB a file and about 16 MB at a time; add the rest of a large series with further uploads. The type, body part and date are read from the files, and the patient number inside them must match this record ({chart.mrn}).</p></div>
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="confirmed" className="mt-1" /><span>If these files have had the patient number removed: I have checked that they belong to this patient.</span></label>
          </ActionForm>
        </section>
      )}
    </div>
  );
}

function NotesTab({ chart, actor }: TabProps) {
  return (
    <div className="space-y-4">
      {can(actor, "notes:write") && (
        <section className="panel" aria-labelledby="new-note">
          <h2 id="new-note" className="mb-3">New visit note</h2>
          <ScribePanel draftAction={act.draftNoteAction.bind(null, chart.id)} saveAction={act.saveNoteAction.bind(null, chart.id)} transcribe={can(actor, "ai:use") && speechReady() ? act.transcribeAction.bind(null, chart.id) : undefined} canDraft={can(actor, "ai:use")} canSign={can(actor, "notes:sign")} assistant={BRAND.assistant} />
        </section>
      )}
      <section className="panel" aria-labelledby="past-notes">
        <h2 id="past-notes" className="mb-2">Notes</h2>
        {chart.notes.length === 0 ? <Empty>No notes yet.</Empty> : (
          <ul className="divide-y">
            {chart.notes.map((n) => (
              <li key={n.id} className="py-3">
                <details>
                  <summary className="cursor-pointer text-sm">
                    <span className="font-medium">{formatDateTime(n.createdAt)}</span> · {n.authorName} <Pill tone={n.status === "SIGNED" ? "green" : "amber"}>{n.status === "SIGNED" ? `signed ${formatDate(n.signedAt)}` : "draft"}</Pill>
                    {n.aiModel && <Pill className="ml-1" tone="blue">AI-drafted, clinician-reviewed</Pill>}
                  </summary>
                  <dl className="mt-3 space-y-2 text-sm">
                    {(["subjective", "objective", "assessment", "plan"] as const).map((s) => n[s] && <div key={s}><dt className="font-medium capitalize">{s}</dt><dd className="whitespace-pre-wrap">{n[s]}</dd></div>)}
                    {n.patientSummary && <div><dt className="font-medium">Summary for the patient</dt><dd className="whitespace-pre-wrap">{n.patientSummary}</dd></div>}
                    {n.status === "SIGNED" && <div><Link href={`/patients/${chart.id}/visit/${n.id}`} className="font-medium text-primary hover:underline">Print the visit summary for the patient</Link></div>}
                  </dl>
                  {n.status === "DRAFT" && (
                    <div className="mt-3 flex gap-2">
                      {can(actor, "notes:sign") && <ActionButton action={act.signNoteAction.bind(null, chart.id, n.id)} variant="default" confirm="Sign this note? A signed note cannot be changed.">Sign</ActionButton>}
                      {n.authorId === actor.id && <ActionButton action={act.discardDraftAction.bind(null, chart.id, n.id)} confirm="Discard this draft?">Discard draft</ActionButton>}
                    </div>
                  )}
                </details>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

async function CareTab({ chart, actor }: TabProps) {
  const inpatient = can(actor, "inpatient:read");
  const [stays, referrals] = await Promise.all([inpatient ? staysOf(actor, chart.id) : [], referralsOf(actor, chart.id)]);
  const open = stays.find((s) => s.status === "ADMITTED");
  const beds = !open && can(actor, "inpatient:manage") ? await freeBeds(actor) : [];
  const physicians = !open && can(actor, "inpatient:manage") ? await attendingChoices(actor) : [];
  const theatre = can(actor, "theatre:read"), book = can(actor, "theatre:manage"), writes = can(actor, "theatre:note");
  const [operations, rooms, surgeons] = theatre ? await Promise.all([operationsOf(actor, chart.id), theatres(actor).then((t) => t.filter((r) => r.isActive)), book ? surgeonChoices(actor) : []]) : [[], [], []];
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {inpatient && (
        <section className="panel space-y-3" aria-labelledby="stays">
          <h2 id="stays">Hospital stays</h2>
          {stays.length === 0 ? <Empty>No admissions on record.</Empty> : (
            <ul className="divide-y text-sm">
              {stays.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span><span className="font-medium">{formatDate(s.admittedAt)}{s.dischargedAt ? ` to ${formatDate(s.dischargedAt)}` : ""}</span> · {s.bed.ward.name} · {s.reason}</span>
                  <span className="flex items-center gap-2">{s.status === "ADMITTED" ? <Pill tone="blue">in hospital</Pill> : s.status === "WITHDRAWN" ? <Pill tone="amber">entered in error</Pill> : <Pill tone="slate">discharged</Pill>}<Link href={`/wards/stay/${s.id}`} className="font-medium text-primary hover:underline">{s.status === "DISCHARGED" ? "Summary" : "Open"}</Link></span>
                </li>
              ))}
            </ul>
          )}
          {!open && can(actor, "inpatient:manage") && (beds.length === 0 ? <Callout tone="amber">No bed is free. Mark a cleaned bed as ready on the Wards page, or ask an administrator to add beds.</Callout> : (
            <ActionForm action={act.admitAction.bind(null, chart.id)} submit="Admit to hospital">
              <div className="grid gap-3 sm:grid-cols-2">
                <div><label className="label" htmlFor="bedId">Bed</label><select id="bedId" name="bedId" required className="field">{beds.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}</select></div>
                <div><label className="label" htmlFor="expectedDischarge">Expected to go home <span className="hint">(optional)</span></label><input id="expectedDischarge" name="expectedDischarge" type="date" min={isoDay(new Date())} className="field" /></div>
              </div>
              {physicians.length > 0 && <div><label className="label" htmlFor="attendingId">Attending physician</label><select id="attendingId" name="attendingId" defaultValue={actor.role === "PHYSICIAN" ? actor.id : ""} className="field"><option value="">Not chosen</option>{physicians.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></div>}
              <div><label className="label" htmlFor="adm-reason">Reason for admission</label><input id="adm-reason" name="reason" required maxLength={300} className="field" placeholder="Community-acquired pneumonia, needs IV antibiotics" /></div>
              <div><label className="label" htmlFor="adm-dx">Working diagnosis <span className="hint">(optional)</span></label><input id="adm-dx" name="diagnosis" maxLength={200} className="field" /></div>
            </ActionForm>
          ))}
        </section>
      )}

      {theatre && (
        <section className="panel space-y-3" aria-labelledby="ops">
          <div className="flex flex-wrap items-center justify-between gap-2"><h2 id="ops">Operations</h2>{operations.some((o) => o.implants.some((m) => !m.voidedAt)) && <Link href={`/patients/${chart.id}/implant-card`} className="text-sm font-medium text-primary hover:underline">Print the implant card</Link>}</div>
          {operations.length === 0 ? <Empty>No operations on record.</Empty> : (
            <ul className="divide-y text-sm">
              {operations.map((o) => (
                <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className="min-w-0 break-words"><span className="font-medium">{formatDateTime(o.start)}</span> · {o.theatre} · {o.procedure} · side: {SIDES[o.side as Side] ?? o.side} · surgeon {o.surgeonName}{o.anaesthetistName ? ` · anaesthetist ${o.anaesthetistName}` : ""}{o.status === "CANCELLED" && o.cancelReason ? ` · called off: ${o.cancelReason}` : ""}{o.bookedInError ? " · booked by mistake, not shown to the patient" : ""}</span>
                  <span className="flex items-center gap-2"><Pill tone={o.status === "DONE" ? "green" : o.status === "CANCELLED" ? "amber" : o.status === "IN_THEATRE" ? "blue" : "slate"}>{OP_STATUS[o.status] ?? o.status}</Pill><Link href={`/theatre?day=${dayOf(o.start)}`} className="font-medium text-primary hover:underline">Theatre list<span className="sr-only"> of {formatDate(o.start)}</span></Link>{(o.noteState === "SIGNED" || o.recordState === "SIGNED") && <Link href={`/theatre/operation/${o.id}`} className="font-medium text-primary hover:underline">Print<span className="sr-only"> the signed papers of {o.procedure}</span></Link>}</span>
                  {(o.preparation || (book && o.canPrepare)) && (
                    <div className="w-full space-y-2 rounded-md border p-3" role="group" aria-label={`How to prepare, ${o.procedure}`}>
                      <p className="font-medium">How the patient should prepare {o.canPrepare && (!o.preparation ? <Pill tone="slate">nothing written</Pill> : o.prepStale ? <Pill tone="amber">written before it was moved</Pill> : <Pill tone="green">for the portal</Pill>)}</p>
                      {o.preparation && <p className="hint">Written by {o.preparationByName} on {o.preparationAt ? formatDateTime(o.preparationAt) : "an unknown day"}{o.prepStale ? `, for ${[o.preparationFor?.getTime() !== o.start.getTime() && (o.preparationFor ? `a start of ${formatDateTime(o.preparationFor)}` : "an earlier plan"), o.preparationTheatreId !== o.theatreId && "another theatre"].filter(Boolean).join(" in ")}. The operation has been moved since, and the patient sees these with a warning: read them again and save, also if nothing needs changing` : ""}.</p>}
                      {o.prepPaperOld && (
                        <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                          <p>{paperNote(o.preparationHanded, formatDateTime(o.preparationPrintedAt), false, o.preparation && !o.prepStale ? "open the new sheet, hand it over and press \"The patient has this sheet\" there, or tell the patient" : "tell the patient", o.paperOpeners)} Opening a sheet does not clear this note.</p>
                          {book && <div className="flex flex-wrap gap-2"><ActionButton action={act.paperToldAction.bind(null, chart.id, o.id)} confirm="Record that the patient was told that the printed sheet no longer holds? This cannot be undone.">The patient was told</ActionButton>{o.preparationHanded ? <ActionButton action={act.paperMistakeAction.bind(null, chart.id, o.id, String(o.preparationPrintedAt?.getTime() ?? 0))} confirm="Record that 'The patient has this sheet' was pressed by mistake? What that answer replaced is put back as it was.">Hand-over recorded by mistake</ActionButton> : <ActionButton action={act.paperNoneAction.bind(null, chart.id, o.id, o.paperToken)} confirm={noneAsk(o.paperOpeners)}>No sheet was handed over</ActionButton>}</div>}
                        </div>
                      )}
                      {o.canPrepare && o.preparation && !o.prepStale && dayOf(o.start) >= dayOf(new Date()) && <p><Link prefetch={false} href={`/theatre/operation/${o.id}/preparation`} className="text-sm font-medium text-primary hover:underline">Print for a patient without the portal<span className="sr-only">: how to prepare for {o.procedure}</span></Link></p>}
                      {o.canPrepare && o.preparationPrintedAt && !o.prepPaperOld && <p className="hint">{paperState(o.preparationHanded, formatDateTime(o.preparationPrintedAt))}</p>}
                      <PrepCalls calls={o.calls} />
                      {o.canPrepare && o.preparation && !o.prepStale && o.preparationReadAt && (o.preparationReadByName ? (
                        <div className="flex flex-wrap items-center gap-2"><p className="hint">{o.preparationReadByName} recorded on {formatDateTime(o.preparationReadAt)} that the patient said, by phone or in person, that they have these instructions.</p>{book && <ActionButton action={act.preparationSaidAction.bind(null, chart.id, o.id, "mistake", String(o.preparationReadAt.getTime()))} confirm="Record that this was recorded by mistake? The patient is then no longer known to have these instructions.">Recorded by mistake<span className="sr-only">: that the patient confirmed how to prepare for {o.procedure}</span></ActionButton>}</div>
                      ) : <p className="hint">The patient said on the portal on {formatDateTime(o.preparationReadAt)} that they have read these instructions.</p>)}
                      {book && o.canPrepare && o.preparation && !o.prepStale && !o.preparationReadAt && !o.preparationHanded && dayOf(o.start) >= dayOf(new Date()) && <p><ActionButton action={act.preparationSaidAction.bind(null, chart.id, o.id, "said", o.preparationAt?.toISOString() ?? "")} confirm={saidAsk()}>The patient says they have the instructions<span className="sr-only">: how to prepare for {o.procedure}</span></ActionButton></p>}
                      {o.status === "CANCELLED" && o.preparationPrintedAt && (
                        <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                          <p>{paperNote(o.preparationHanded, formatDateTime(o.preparationPrintedAt), true, undefined, o.paperOpeners)}</p>
                          {book && <div className="flex flex-wrap gap-2"><ActionButton action={act.paperToldAction.bind(null, chart.id, o.id)} confirm="Record that the patient was told? This cannot be undone.">The patient was told</ActionButton>{o.preparationHanded ? <ActionButton action={act.paperMistakeAction.bind(null, chart.id, o.id, String(o.preparationPrintedAt?.getTime() ?? 0))} confirm="Record that 'The patient has this sheet' was pressed by mistake? What that answer replaced is put back as it was.">Hand-over recorded by mistake</ActionButton> : <ActionButton action={act.paperNoneAction.bind(null, chart.id, o.id, o.paperToken)} confirm={noneAsk(o.paperOpeners)}>No sheet was handed over</ActionButton>}</div>}
                        </div>
                      )}
                      {book && o.canPrepare ? (
                        <PreparationForm save={act.setPreparationAction.bind(null, chart.id, o.id)} id={o.id} words={o.preparation ?? ""} seen={o.preparationAt?.toISOString() ?? ""} planned={plannedAs(o)} />
                      ) : <p className="whitespace-pre-wrap break-words [unicode-bidi:plaintext]">{o.preparation}</p>}
                    </div>
                  )}
                  {(o.counts.length > 0 || o.implants.length > 0) && <div className="w-full space-y-2"><CountSheet op={o} who={o.procedure} manage={false} /><ImplantList op={o} who={o.procedure} manage={false} /><p className="hint">Counts and implants are entered and corrected on the theatre list of the day.</p></div>}
                  {o.noteState && (
                    <div className="w-full space-y-2 rounded-md border p-3" role="group" aria-label={`Operation note, ${o.procedure}`}>
                      {o.opNote?.signedAt && "findings" in o.opNote ? (
                        <>
                          <p className="font-medium">Operation note <Pill tone="green">signed</Pill></p>
                          <dl className="space-y-2 [&_dd]:whitespace-pre-wrap [&_dd]:break-words [&_dt]:text-xs [&_dt]:font-medium [&_dt]:text-muted-foreground">
                            <div><dt>Findings</dt><dd>{o.opNote.findings}</dd></div>
                            <div><dt>What was done</dt><dd>{o.opNote.performed}</dd></div>
                            <div><dt>Complications</dt><dd>{o.opNote.complications || "None recorded"}</dd></div>
                            {o.opNote.bloodLossMl != null && <div><dt>Blood loss</dt><dd>{o.opNote.bloodLossMl} ml</dd></div>}
                            {o.opNote.specimens && <div><dt>Specimens sent</dt><dd>{o.opNote.specimens}</dd></div>}
                            {o.opNote.team && <div><dt>Assistants and anaesthetist</dt><dd>{o.opNote.team}</dd></div>}
                            {o.opNote.plan && <div><dt>Care after the operation</dt><dd>{o.opNote.plan}</dd></div>}
                          </dl>
                          <p className="hint">Signed by {o.opNote.authorName} on {formatDateTime(o.opNote.signedAt)}. It cannot be changed, only added to.</p>
                          {o.opNote.addenda.length > 0 && <ul className="space-y-1 border-t pt-2">{o.opNote.addenda.map((a) => <li key={a.id} className="whitespace-pre-wrap break-words"><span className="hint">Added by {a.byName} on {formatDateTime(a.at)}:</span> {a.text}</li>)}</ul>}
                          {writes && (
                            <details>
                              <summary className="cursor-pointer font-medium text-primary">Add to this note<span className="sr-only"> ({o.procedure})</span></summary>
                              <ActionForm action={act.addToOperationNoteAction.bind(null, chart.id, o.id)} submit="Add to the note" variant="outline" className="mt-2">
                                <div><label className="label" htmlFor={`add-${o.id}`}>A correction, a late finding or a result</label><textarea id={`add-${o.id}`} name="text" required minLength={5} maxLength={4000} rows={2} className="field" /></div>
                              </ActionForm>
                            </details>
                          )}
                        </>
                      ) : writes ? (
                        <details open={o.noteState === "DRAFT"}>
                          <summary className="cursor-pointer font-medium text-primary">{o.opNote ? `Operation note: draft last saved by ${o.opNote.authorName}` : "Write the operation note"}<span className="sr-only"> ({o.procedure})</span></summary>
                          {o.status !== "DONE" && <p className="hint mt-2">The operation is still under way: save a draft now, and sign after the sign out.</p>}
                          <div className="mt-2"><OperationNoteForm save={act.saveOperationNoteAction.bind(null, chart.id, o.id)} id={o.id} canSign={o.status === "DONE"} initial={o.opNote && "findings" in o.opNote ? { findings: o.opNote.findings, performed: o.opNote.performed, complications: o.opNote.complications, bloodLossMl: o.opNote.bloodLossMl, specimens: o.opNote.specimens, team: o.opNote.team, plan: o.opNote.plan, seen: o.opNote.updatedAt.toISOString() } : undefined} /></div>
                        </details>
                      ) : <p className="hint">{o.opNote ? `Operation note: a draft by ${o.opNote.authorName}, not signed yet.` : "No operation note yet. The surgeon writes it."}</p>}
                    </div>
                  )}
                  {o.recordState && (
                    <div className="w-full space-y-2 rounded-md border p-3" role="group" aria-label={`Anaesthetic record, ${o.procedure}`}>
                      {o.anaesthetic?.signedAt && "drugs" in o.anaesthetic ? (
                        <>
                          <p className="font-medium">Anaesthetic record <Pill tone="green">signed</Pill></p>
                          <dl className="space-y-2 [&_dd]:whitespace-pre-wrap [&_dd]:break-words [&_dt]:text-xs [&_dt]:font-medium [&_dt]:text-muted-foreground">
                            {asaLabel(o.anaesthetic) && <div><dt>Physical status</dt><dd>{asaLabel(o.anaesthetic)}</dd></div>}
                            {o.anaesthetic.assessment && <div><dt>Assessment before the operation</dt><dd>{o.anaesthetic.assessment}</dd></div>}
                            <div><dt>Anaesthesia given</dt><dd>{ANAESTHESIA[o.anaesthetic.technique as Anaesthesia] ?? o.anaesthetic.technique}</dd></div>
                            {o.anaesthetic.airway && <div><dt>Airway</dt><dd>{o.anaesthetic.airway}</dd></div>}
                            <div><dt>Drugs and fluids given</dt><dd>{o.anaesthetic.drugs}</dd></div>
                            <div><dt>Events and complications</dt><dd>{o.anaesthetic.events || "None recorded"}</dd></div>
                            {(o.anaesthetic.startedAt || o.anaesthetic.endedAt) && <div><dt>Anaesthetic</dt><dd>{o.anaesthetic.startedAt ? `from ${formatDateTime(o.anaesthetic.startedAt)}` : ""}{o.anaesthetic.endedAt ? ` to ${formatDateTime(o.anaesthetic.endedAt)}` : ""}</dd></div>}
                            {o.anaesthetic.recovery && <div><dt>Care in recovery</dt><dd>{o.anaesthetic.recovery}</dd></div>}
                          </dl>
                          <p className="hint">Signed by {o.anaesthetic.authorName} on {formatDateTime(o.anaesthetic.signedAt)}. It cannot be changed, only added to.</p>
                          {o.anaesthetic.addenda.length > 0 && <ul className="space-y-1 border-t pt-2">{o.anaesthetic.addenda.map((a) => <li key={a.id} className="whitespace-pre-wrap break-words"><span className="hint">Added by {a.byName} on {formatDateTime(a.at)}:</span> {a.text}</li>)}</ul>}
                          {writes && (
                            <details>
                              <summary className="cursor-pointer font-medium text-primary">Add to this record<span className="sr-only"> ({o.procedure})</span></summary>
                              <ActionForm action={act.addToAnaestheticRecordAction.bind(null, chart.id, o.id)} submit="Add to the record" variant="outline" className="mt-2">
                                <div><label className="label" htmlFor={`an-add-${o.id}`}>A correction or something found later</label><textarea id={`an-add-${o.id}`} name="text" required minLength={5} maxLength={4000} rows={2} className="field" /></div>
                              </ActionForm>
                            </details>
                          )}
                        </>
                      ) : writes ? (
                        <details open={o.recordState === "DRAFT"}>
                          <summary className="cursor-pointer font-medium text-primary">{o.anaesthetic ? `Anaesthetic record: draft last saved by ${o.anaesthetic.authorName}` : "Write the anaesthetic record"}<span className="sr-only"> ({o.procedure})</span></summary>
                          {o.status === "IN_THEATRE" && <p className="hint mt-2">The operation is still under way: save a draft now, and sign after the sign out.</p>}{o.status === "CANCELLED" && <p className="hint mt-2">This operation was called off. Write what was given before that, and sign.</p>}
                          <div className="mt-2"><AnaestheticRecordForm save={act.saveAnaestheticRecordAction.bind(null, chart.id, o.id)} id={o.id} canSign={canSignRecord(o)} booked={o.anaesthesia ?? ""} techniques={ANAESTHESIA} asa={ASA}
                            initial={o.anaesthetic && "drugs" in o.anaesthetic ? { asaClass: o.anaesthetic.asaClass, asaEmergency: o.anaesthetic.asaEmergency, assessment: o.anaesthetic.assessment, technique: o.anaesthetic.technique, airway: o.anaesthetic.airway, drugs: o.anaesthetic.drugs, events: o.anaesthetic.events, recovery: o.anaesthetic.recovery, startedAt: o.anaesthetic.startedAt ? formatDate(o.anaesthetic.startedAt, "yyyy-MM-dd'T'HH:mm") : "", endedAt: o.anaesthetic.endedAt ? formatDate(o.anaesthetic.endedAt, "yyyy-MM-dd'T'HH:mm") : "", seen: o.anaesthetic.updatedAt.toISOString() } : undefined} /></div>
                        </details>
                      ) : <p className="hint">{o.anaesthetic ? `Anaesthetic record: a draft by ${o.anaesthetic.authorName}, not signed yet.` : "No anaesthetic record yet."}</p>}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          {book && (rooms.length === 0 ? <Callout tone="amber">No theatre is set up. An administrator adds theatres on the Theatre page.</Callout> : (
            <ActionForm action={act.bookOperationAction.bind(null, chart.id)} submit="Book operation">
              <div><label className="label" htmlFor="op-procedure">Operation</label><input id="op-procedure" name="procedure" required minLength={3} maxLength={200} className="field" placeholder="Repair of inguinal hernia" /><p className="hint">The patient reads these words on their portal.</p></div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div><label className="label" htmlFor="op-side">Side</label><select id="op-side" name="side" required defaultValue="" className="field"><option value="" disabled>Choose</option>{Object.entries(SIDES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
                <div><label className="label" htmlFor="op-anaesthesia">Anaesthesia</label><select id="op-anaesthesia" name="anaesthesia" required defaultValue="" className="field"><option value="" disabled>Choose</option>{Object.entries(ANAESTHESIA).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
                <div><label className="label" htmlFor="op-theatre">Theatre</label><select id="op-theatre" name="theatreId" required className="field">{rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></div>
                <div><label className="label" htmlFor="op-surgeon">Surgeon</label><select id="op-surgeon" name="surgeonId" required defaultValue={surgeons.some((s) => s.id === actor.id) ? actor.id : ""} className="field"><option value="" disabled>Choose</option>{surgeons.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
                <div><label className="label" htmlFor="op-start">Planned start</label><input id="op-start" name="start" type="datetime-local" required className="field" /></div>
                <div><label className="label" htmlFor="op-minutes">Minutes</label><input id="op-minutes" name="minutes" type="number" min={10} max={720} required defaultValue={60} className="field" /></div>
              </div>
              <div><label className="label" htmlFor="op-anaesthetist">Anaesthetist <span className="hint">(optional)</span></label><select id="op-anaesthetist" name="anaesthetistId" defaultValue="" className="field"><option value="">Not named yet</option>{surgeons.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select><p className="hint">The one named is reminded of the anaesthetic record. It can also be done from the theatre list.</p></div>
              <div><label className="label" htmlFor="op-note">Note for the theatre <span className="hint">(optional)</span></label><input id="op-note" name="note" maxLength={500} className="field" placeholder="Latex allergy; needs the image intensifier" /><p className="hint">The side and the anaesthesia are chosen each time; nothing is filled in for you.</p></div>
              <p className="hint">Once booked, the patient sees on their portal the planned start, the operation and its side, the planned anaesthesia, the theatre and the names of the surgeon and anaesthetist, and is shown if it is called off. They do not see the note for the theatre or the reason it was called off. A booking made by mistake is cancelled on the Theatre page with the booked-by-mistake box ticked, and is then not shown.</p>
            </ActionForm>
          ))}
        </section>
      )}

      <section className="panel space-y-3" aria-labelledby="refs">
        <h2 id="refs">Referrals</h2>
        {referrals.length === 0 ? <Empty>No referrals.</Empty> : (
          <ul className="divide-y text-sm">
            {referrals.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span><span className="font-medium">{r.specialty}</span>{r.toName ? ` · ${r.toName}` : ""} · {formatDate(r.createdAt)} · {r.referredByName}</span>
                <span className="flex items-center gap-2">{r.urgency === "URGENT" && <Pill tone="red">urgent</Pill>}<Pill tone={r.status === "SENT" ? "amber" : r.status === "COMPLETED" ? "green" : "slate"}>{r.status === "SENT" ? "awaiting an answer" : r.status.toLowerCase()}</Pill><Link href={`/referrals/${r.id}`} className="font-medium text-primary hover:underline">Open</Link></span>
              </li>
            ))}
          </ul>
        )}
        {can(actor, "referrals:write") && (
          <details>
            <summary className="cursor-pointer text-sm font-medium text-primary">New referral</summary>
            <div className="mt-3">
              <LetterEditor save={act.createReferralAction.bind(null, chart.id)} draft={can(actor, "ai:use") ? act.draftReferralAction.bind(null, chart.id) : undefined} rate={act.rateAiAction} name="letter" label="Letter" submit="Sign and save referral" assistant={BRAND.assistant} rows={9}>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div><label className="label" htmlFor="specialty">Specialty</label><input id="specialty" name="specialty" required maxLength={80} className="field" list="specialties" /><datalist id="specialties">{["Cardiology", "Nephrology", "Endocrinology", "Neurology", "Gastroenterology", "Pulmonology", "Orthopaedics", "Ophthalmology", "Psychiatry", "General surgery", "Obstetrics and gynaecology", "Oncology"].map((s) => <option key={s} value={s} />)}</datalist></div>
                  <div><label className="label" htmlFor="toName">To <span className="hint">(doctor or hospital, optional)</span></label><input id="toName" name="toName" maxLength={120} className="field" /></div>
                </div>
                <div><label className="label" htmlFor="ref-reason">What are you asking the specialist?</label><input id="ref-reason" name="reason" required minLength={10} maxLength={600} className="field" placeholder="Falling kidney function despite treatment; please advise on further management" /></div>
                <div><label className="label" htmlFor="urgency">Urgency</label><select id="urgency" name="urgency" className="field sm:w-48"><option value="ROUTINE">Routine</option><option value="URGENT">Urgent</option></select></div>
              </LetterEditor>
            </div>
          </details>
        )}
      </section>
    </div>
  );
}

/** Who usually looks after this patient. With care-team access on, that clinician opens the chart without giving a reason. */
async function OwnPhysician({ actor, patient }: { actor: Actor; patient: { id: string; primaryPhysicianId: string | null } }) {
  if (!can(actor, "patients:write")) return null;
  const clinicians = await listPractitioners(actor);
  return (
    <ActionForm action={act.setOwnPhysicianAction.bind(null, patient.id)} submit="Save own physician" keepValues>
      <div>
        <label className="label" htmlFor="ownPhysician">Own physician</label>
        <select id="ownPhysician" name="practitionerId" defaultValue={patient.primaryPhysicianId ?? ""} className="field">
          <option value="">None recorded</option>
          {clinicians.map((c) => <option key={c.id} value={c.id}>{c.prefix ? `${c.prefix} ` : ""}{c.firstName} {c.lastName}{c.specialty ? ` · ${c.specialty}` : ""}</option>)}
        </select>
        <p className="hint">The clinician who usually looks after this patient. The patient can see when this is changed, and by whom.</p>
      </div>
    </ActionForm>
  );
}

async function RecordTab({ chart, actor }: TabProps) {
  const team = await careTeam(actor, chart.id);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {can(actor, "patients:write") && <section className="panel space-y-3" aria-labelledby="own"><h2 id="own">Own physician</h2><OwnPhysician actor={actor} patient={chart} /></section>}
      <section className="panel space-y-3" aria-labelledby="imms">
        <h2 id="imms">Immunizations</h2>
        {chart.immunizations.length === 0 ? <Empty>None recorded.</Empty> : <ul className="space-y-1 text-sm">{chart.immunizations.map((i) => <li key={i.id}><span className="font-medium">{i.vaccine}</span> · {formatDate(i.occurredAt)}{i.lotNumber ? ` · lot ${i.lotNumber}` : ""}</li>)}</ul>}
        {can(actor, "clinical:write") && (
          <ActionForm action={act.addImmunizationAction.bind(null, chart.id)} submit="Add immunization">
            <div className="grid gap-2 sm:grid-cols-3">
              <div><label className="label" htmlFor="vaccine">Vaccine</label><input id="vaccine" name="vaccine" required className="field" list="vaccines" /><datalist id="vaccines">{["Influenza vaccine", "Pneumococcal vaccine", "Tetanus (Td/Tdap)", "Hepatitis B", "COVID-19", "MMR", "HPV"].map((v) => <option key={v} value={v} />)}</datalist></div>
              <div><label className="label" htmlFor="occurredAt">Given on</label><input id="occurredAt" name="occurredAt" type="date" required defaultValue={isoDay(new Date())} max={isoDay(new Date())} className="field" /></div>
              <div><label className="label" htmlFor="lotNumber">Lot (optional)</label><input id="lotNumber" name="lotNumber" className="field" /></div>
            </div>
          </ActionForm>
        )}
      </section>

      {can(actor, "patients:write") && <MessageConsent patientId={chart.id} phone={phoneOf(chart, "PHONE")} dateOfBirth={chart.dateOfBirth} answers={chart.messageConsents} className="panel space-y-3" />}

      <DeathRecord patient={chart} steps={chart.deathRecords} me={{ id: actor.id, clinical: can(actor, "death:confirm") }} canWrite={can(actor, "patients:write")} className="panel space-y-3" />

      {can(actor, "messages:staff") && (
        <section className="panel space-y-3" aria-labelledby="msg">
          <h2 id="msg">Message the patient</h2>
          <p className="hint">Delivered to their portal inbox. Do not use for emergencies.</p>
          <ActionForm action={act.messagePatientAction.bind(null, chart.id)} submit="Send message">
            <div><label className="label" htmlFor="subject">Subject</label><input id="subject" name="subject" required className="field" /></div>
            <div><label className="label" htmlFor="body">Message</label><textarea id="body" name="body" rows={4} required className="field" /></div>
          </ActionForm>
        </section>
      )}

      {can(actor, "patients:write") && (
        <section className="panel lg:col-span-2" aria-labelledby="details">
          <h2 id="details" className="mb-3">Registration details</h2>
          <ActionForm action={act.updatePatientAction.bind(null, chart.id)} submit="Save details" keepValues><PatientFields d={defaults(chart)} /></ActionForm>
          <Abha p={chart} />
        </section>
      )}

      {can(actor, "patients:restrict") && (
        <section className="panel space-y-2 lg:col-span-2" aria-labelledby="privacy">
          <h2 id="privacy">Extra privacy</h2>
          <p className="hint">{chart.restricted ? "This record is restricted: anyone opening it must give a reason, which is recorded and shown to the patient." : "Restrict this record for a staff member, a public figure or anyone who asks. It can still be opened for care, but only by giving a reason that is recorded and shown to the patient."}</p>
          <ActionButton action={act.setRestrictedAction.bind(null, chart.id, !chart.restricted)} confirm={chart.restricted ? "Remove the restriction from this record?" : "Restrict this record? You will be asked for a reason the next time you open it."}>{chart.restricted ? "Remove the restriction" : "Restrict this record"}</ActionButton>
        </section>
      )}

      {team && (
        <section className="panel space-y-3 lg:col-span-2" aria-labelledby="team">
          <h2 id="team">Care team</h2>
          <p className="text-sm">{team.mine ? `You open this record without giving a reason because ${TEAM_REASONS[team.mine]}.` : "You are not on this patient’s care team: you opened the record by giving a reason."}</p>
          {team.members.length === 0 ? <Empty>Nobody is named by hand.</Empty> : (
            <ul className="divide-y text-sm" aria-label="Named on the care team">
              {team.members.map((m) => (
                <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span><span className="font-medium">{m.user.name}</span> · {ROLE_LABEL[m.user.role]}{m.user.isActive ? "" : " · account closed"} <span className="hint">· added by {m.addedByName} on {formatDate(m.addedAt)}</span></span>
                  {team.manage && <ActionButton action={act.removeFromCareTeamAction.bind(null, chart.id, m.id)} confirm={`Take ${m.user.name} off this care team?`}>Take off</ActionButton>}
                </li>
              ))}
            </ul>
          )}
          {team.manage && team.staff.length > 0 && (
            <ActionForm action={act.addToCareTeamAction.bind(null, chart.id)} submit="Add to the care team">
              <div className="max-w-sm"><label className="label" htmlFor="team-person">Person</label><select id="team-person" name="userId" required defaultValue="" className="field"><option value="" disabled>Choose a person</option>{team.staff.filter((u) => u.id !== actor.id).map((u) => <option key={u.id} value={u.id}>{u.name} · {ROLE_LABEL[u.role]}</option>)}</select></div>
            </ActionForm>
          )}
          <p className="hint">On the team without being named: the patient’s own physician; the clinician of a visit in the last {TEAM_VISIT_MONTHS} months or coming up; nurses and medical assistants on the day of a visit; and, while the patient is in hospital, the nurses and the physician who admitted them or is attending. A visit you booked yourself does not count. Anyone else gives a reason to open the record, and the patient can see who did, when and why. Names are added and taken off by a physician or nurse who is on the team.</p>
        </section>
      )}

      {can(actor, "fhir:read") && (
        <section className="panel space-y-2 lg:col-span-2" aria-labelledby="export">
          <h2 id="export">Share this record</h2>
          <p className="hint">Download the whole chart as a FHIR R4 bundle that other hospital systems can import. The download is recorded in the audit log.</p>
          <a href={`/api/fhir/Patient/${chart.id}/$everything`} download={`${chart.mrn}-fhir.json`} className="text-sm font-medium text-primary hover:underline">Download FHIR record (JSON)</a>
        </section>
      )}
    </div>
  );
}

/** The telephone calls made to the patient about preparing for one operation: kept in view here after the operation has left the preparation list. */
function PrepCalls({ calls }: { calls: { outcome: string; note: string | null; byName: string; at: Date; earlier: boolean }[] }) {
  return <>{calls.map((c, i) => <p key={i} className="hint">Telephoned {formatDateTime(c.at)}: {REMINDER_OUTCOMES[c.outcome as keyof typeof REMINDER_OUTCOMES] ?? c.outcome} · {c.byName}{c.note ? ` · ${c.note}` : ""}{c.earlier ? " (before the instructions or the plan last changed)" : ""}</p>)}</>;
}

/** For the front desk, which does not open the chart: the sheets on how to prepare that can be handed over, and papers that are out of date. The list says when and where; the sheet is the patient's paper and names the operation. */
async function DeskPapers({ actor, patientId }: { actor: Actor; patientId: string }) {
  const { closed, rows } = await papersOf(actor, patientId);
  return (
    <section className="mt-4 space-y-3 border-t pt-3" aria-labelledby="papers">
      <h2 id="papers" className="text-base font-semibold">Sheets on how to prepare for an operation</h2>
      {closed ? <p className="hint">This record is restricted: its care team hands over any sheet.</p> : rows.length === 0 ? <p className="hint">No coming operation of this patient has instructions to print.</p> : (
        <ul className="space-y-3">
          <li className="hint">The sheet names the operation and what the patient is asked to do. Open it to print it: each opening is recorded, and the patient can see who opened it. Opening it does not say the patient has it: when you hand it over, press &quot;The patient has this sheet&quot; on it.</li>
          {rows.map((o) => (
            <li key={o.id} className="space-y-2 text-sm">
              <p className="font-medium">{o.calledOff ? "Called off: was planned for" : "Planned start in theatre:"} {formatDateTime(o.start)} · {o.theatre}</p>
              {o.calledOff ? <p className="text-amber-900">{paperNote(o.handed, formatDateTime(o.paperAt), true, undefined, o.openers)}</p>
                : o.paperOld ? <p className="text-amber-900">{paperNote(o.handed, formatDateTime(o.paperAt), false, o.printable ? "open the new sheet, hand it over and press \"The patient has this sheet\" there, or tell the patient" : "tell the patient; a new sheet can be printed once the theatre team has written the instructions for the planned time", o.openers)}</p>
                : o.paperAt ? <p className="hint">{paperState(o.handed, formatDateTime(o.paperAt))}</p>
                : !o.printable && <p className="hint">The instructions were written before this operation was moved. A sheet can be printed once the theatre team has saved them for the new time.</p>}
              <PrepCalls calls={o.calls} />
              {o.said && <p className="hint">{o.said.byName === null ? `The patient said on the portal on ${formatDateTime(o.said.at)} that they have read these instructions.` : `${o.said.mine ? "You" : o.said.byName} recorded on ${formatDateTime(o.said.at)} that the patient said, by phone or in person, that they have these instructions.${o.said.mine ? "" : " If that is wrong, a nurse or physician takes it back on the chart."}`}</p>}
              <div className="flex flex-wrap items-center gap-3">
                {o.printable && <Link prefetch={false} href={`/theatre/operation/${o.id}/preparation`} className="font-medium text-primary hover:underline">Print the sheet on how to prepare<span className="sr-only"> for the operation of {formatDateTime(o.start)}</span></Link>}
                {o.sayable && <ActionButton action={act.preparationSaidAction.bind(null, patientId, o.id, "said", o.seen)} confirm={saidAsk()}>The patient says they have the instructions<span className="sr-only"> for the operation of {formatDateTime(o.start)}</span></ActionButton>}
                {o.said?.mine && <ActionButton action={act.preparationSaidAction.bind(null, patientId, o.id, "mistake", String(o.said.at.getTime()))} confirm="Take back your record that the patient said they have these instructions? They are then no longer recorded as having said so.">Recorded by mistake<span className="sr-only">: that the patient has the instructions for the operation of {formatDateTime(o.start)}</span></ActionButton>}
                {(o.calledOff || o.paperOld) && <ActionButton action={act.paperToldAction.bind(null, patientId, o.id)} confirm="Record that the patient was told? This cannot be undone.">The patient was told</ActionButton>}
                {(o.calledOff || o.paperOld) && !o.handed && <ActionButton action={act.paperNoneAction.bind(null, patientId, o.id, o.token)} confirm={noneAsk(o.openers)}>No sheet was handed over</ActionButton>}
                {(o.calledOff || o.paperOld) && o.handed && <ActionButton action={act.paperMistakeAction.bind(null, patientId, o.id, String(o.paperAt?.getTime() ?? 0))} confirm="Record that 'The patient has this sheet' was pressed by mistake? What that answer replaced is put back as it was.">Hand-over recorded by mistake</ActionButton>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
