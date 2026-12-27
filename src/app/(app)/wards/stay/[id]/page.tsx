import Link from "next/link";
import { notFound } from "next/navigation";
import { can, requireUser } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { BRAND } from "@/lib/brand";
import { formatDate, formatDateTime } from "@/lib/utils";
import { ActionForm } from "@/components/action-form";
import { Callout, Pill } from "@/components/tone";
import { LetterEditor } from "@/components/chart/letter-editor";
import { dischargeAction, draftDischargeAction, rateAiAction, setAttendingAction, transferAction, withdrawStayAction } from "@/app/actions";
import { attendingChoices, DISPOSITIONS, freeBeds, getStay, stayPatient } from "@/server/inpatient";
import { RESTRICTED } from "@/server/access";
import { nursingChart } from "@/server/nursing";
import { NursingPanel } from "@/components/chart/nursing-panel";

export const metadata = { title: "Hospital stay" };

export default async function StayPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireUser();
  const stay = await getStay(actor, id).catch((e) => {
    if (e instanceof AppError && e.status === 404) notFound();
    if (e instanceof AppError && e.status === RESTRICTED) return null;
    throw e;
  });
  if (!stay) return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Link href="/wards" className="text-sm font-medium text-primary hover:underline">← Wards</Link>
      <Callout tone="amber" title="This stay needs the chart opened first">A hospital stay is part of the patient’s record, and this record opens to you only with a stated reason. <Link href={`/patients/${await stayPatient(actor, id)}`} className="font-medium text-primary hover:underline">Open the patient’s chart</Link>, give the reason, and come back to this page.</Callout>
    </div>
  );
  const open = stay.status === "ADMITTED", withdrawn = stay.status === "WITHDRAWN";
  const beds = open && can(actor, "inpatient:manage") ? await freeBeds(actor) : [];
  const physicians = open && can(actor, "inpatient:manage") ? (await attendingChoices(actor)).filter((u) => u.id !== stay.attendingId) : [];
  const nursing = await nursingChart(actor, id);
  const p = stay.patient;
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <Link href="/wards" className="no-print text-sm font-medium text-primary hover:underline">← Wards</Link>
      <header className="panel space-y-1">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h1>{p.firstName} {p.lastName}</h1>
          {open ? <Pill tone="blue">in hospital · day {stay.days}</Pill> : withdrawn ? <Pill tone="amber">entered in error</Pill> : <Pill tone="slate">discharged {formatDate(stay.dischargedAt)}</Pill>}
        </div>
        <p className="text-sm">MRN {p.mrn} · born {formatDate(p.dateOfBirth)} · {p.gender.toLowerCase()}</p>
        <p className="text-sm">{stay.bed.ward.name}, bed {stay.bed.label} · admitted {formatDateTime(stay.admittedAt)} by {stay.admittedByName} · attending {stay.attendingName}</p>
        <p className="text-sm"><span className="font-medium">Reason:</span> {stay.reason}{stay.diagnosis ? ` · working diagnosis: ${stay.diagnosis}` : ""}</p>
        <p className="no-print flex flex-wrap gap-4 pt-1 text-sm">
          {can(actor, "clinical:read") && <Link href={`/patients/${p.id}`} className="font-medium text-primary hover:underline">Open chart</Link>}
          <a href={`/api/hl7/adt/${stay.id}`} download className="font-medium text-primary hover:underline">Download HL7 {open ? "admission" : withdrawn ? "cancellation" : "discharge"} message</a>
        </p>
      </header>

      {withdrawn && <Callout tone="amber" title="Entered for the wrong patient">Withdrawn on {formatDateTime(stay.withdrawnAt)} by {stay.withdrawnByName}: {stay.withdrawnReason}. It is kept here as a record of the mistake and is not counted as a hospital stay.</Callout>}

      {stay.transfers.length > 0 && (
        <section className="panel" aria-labelledby="moves">
          <h2 id="moves" className="mb-2">Bed moves</h2>
          <ul className="space-y-1 text-sm">{stay.transfers.map((t) => <li key={t.id}>{formatDateTime(t.movedAt)}: {t.fromLabel} → {t.toLabel}{t.reason ? ` (${t.reason})` : ""} · {t.movedByName}</li>)}</ul>
        </section>
      )}

      {(open || nursing.history.length > 0 || nursing.fluids.length > 0 || nursing.handovers.length > 0 || nursing.plan.length > 0) && <div className="no-print space-y-4"><NursingPanel stayId={stay.id} chart={nursing} canGive={can(actor, "meds:administer")} canChart={can(actor, "clinical:write")} canHandover={can(actor, "inpatient:manage")} canDraft={can(actor, "ai:use")} /></div>}

      {!open && stay.dischargeSummary && (
        <section className="panel space-y-3" aria-labelledby="summary">
          <div className="flex items-center justify-between gap-2"><h2 id="summary">Discharge summary</h2>{!withdrawn && <Link href={`/wards/stay/${stay.id}/summary`} className="no-print rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-muted">Print for the patient</Link>}</div>
          <p className="text-sm">Discharged {formatDateTime(stay.dischargedAt)} by {stay.dischargedByName} · {DISPOSITIONS[stay.disposition as keyof typeof DISPOSITIONS] ?? stay.disposition} · {stay.days} day{stay.days === 1 ? "" : "s"} in hospital</p>
          <p className="whitespace-pre-wrap text-sm">{stay.dischargeSummary}</p>
          {stay.followUp && <p className="text-sm"><span className="font-medium">Follow-up:</span> {stay.followUp}</p>}
          {stay.summaryAiDrafted && <p className="hint">Started from an AI draft, then reviewed and signed by {stay.dischargedByName}.</p>}
        </section>
      )}

      {physicians.length > 0 && (
        <section className="no-print panel space-y-3" aria-labelledby="handover">
          <h2 id="handover">Change the attending physician</h2>
          <ActionForm action={setAttendingAction.bind(null, stay.id)} submit="Change attending" variant="outline">
            <div><label className="label" htmlFor="attendingId">New attending physician</label><select id="attendingId" name="attendingId" required className="field">{physicians.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select><p className="hint">Now: {stay.attendingName}. The patient can see this change, and who made it.</p></div>
          </ActionForm>
        </section>
      )}

      {open && beds.length > 0 && (
        <section className="panel space-y-3" aria-labelledby="move">
          <h2 id="move">Move to another bed</h2>
          <ActionForm action={transferAction.bind(null, stay.id)} submit="Move patient" variant="outline">
            <div className="grid gap-3 sm:grid-cols-2">
              <div><label className="label" htmlFor="bedId">New bed</label><select id="bedId" name="bedId" required className="field">{beds.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}</select></div>
              <div><label className="label" htmlFor="move-reason">Reason <span className="hint">(optional)</span></label><input id="move-reason" name="reason" maxLength={200} className="field" /></div>
            </div>
          </ActionForm>
        </section>
      )}

      {open && (can(actor, "inpatient:discharge") ? (
        <section className="panel space-y-3" aria-labelledby="dc">
          <h2 id="dc">Discharge</h2>
          <p className="hint">Discharging signs the summary in your name, frees the bed for cleaning and cannot be undone. The patient can read the summary and the follow-up in their own portal.</p>
          <LetterEditor save={dischargeAction.bind(null, stay.id)} draft={can(actor, "ai:use") ? draftDischargeAction.bind(null, stay.id) : undefined} rate={rateAiAction} name="dischargeSummary" label="Discharge summary" submit="Sign summary and discharge" assistant={BRAND.assistant}>
            <div className="grid gap-3 sm:grid-cols-2">
              <div><label className="label" htmlFor="disposition">Leaving to</label><select id="disposition" name="disposition" required className="field">{Object.entries(DISPOSITIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
              <div><label className="label" htmlFor="followUp">Follow-up <span className="hint">(optional)</span></label><input id="followUp" name="followUp" maxLength={600} className="field" placeholder="Clinic review in 2 weeks" /></div>
              <div className="sm:col-span-2"><label className="label" htmlFor="diedAt">Time of death <span className="hint">(only if the patient died; left empty, it is taken as now)</span></label><input id="diedAt" name="diedAt" type="datetime-local" className="field max-w-xs" /><p className="hint mt-1">Ending a stay as died stops reminders and messages at once. A different person then confirms the death on the patient&apos;s record, which closes the portal account and cancels booked visits.</p></div>
            </div>
          </LetterEditor>
        </section>
      ) : <Callout tone="slate">A physician writes the discharge summary and ends the stay.</Callout>)}
      {!withdrawn && can(actor, open ? "inpatient:manage" : "inpatient:discharge") && nursing.history.length + nursing.fluids.length + nursing.handovers.length + nursing.plan.length === 0 && (
        <details className="panel no-print">
          <summary className="cursor-pointer text-sm font-medium text-primary">This stay was entered for the wrong patient</summary>
          <div className="mt-3 space-y-3">
            <p className="hint">Withdrawing keeps the stay on this record, marked as a mistake, and frees the bed at once. Then admit the right patient from their own record. It cannot be undone, and it is possible only while no dose, fluid or handover has been charted.</p>
            <ActionForm action={withdrawStayAction.bind(null, stay.id)} submit="Withdraw this stay" variant="outline">
              <div><label className="label" htmlFor="withdraw-reason">Why this stay is withdrawn</label><input id="withdraw-reason" name="reason" required minLength={5} maxLength={300} className="field" placeholder="For example: meant for the other Ramesh Iyer, born 1961" /></div>
            </ActionForm>
          </div>
        </details>
      )}
    </div>
  );
}
