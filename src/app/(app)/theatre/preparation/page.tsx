import Link from "next/link";
import { requireUser } from "@/lib/auth/session";
import { formatDate, formatDateTime } from "@/lib/utils";
import { PREP_NEEDS, saidAsk, saidSettles } from "@/lib/theatre";
import { ActionButton, ActionForm } from "@/components/action-form";
import { preparationCallAction, preparationSaidOnListAction } from "@/app/actions";
import { CALL_OUTCOMES, REMINDER_OUTCOMES } from "@/server/appointments";
import { Empty } from "@/components/tone";
import { preparationWorklist } from "@/server/theatre";

export const metadata = { title: "Preparation list" };
const link = "font-medium text-primary hover:underline";

export default async function PreparationListPage() {
  const actor = await requireUser();
  const { team, days, more, rows } = await preparationWorklist(actor);
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <header>
        <h1>Preparation list</h1>
        <p className="hint">Operations booked for the next {days} days whose patient is not yet known to have how to prepare, the soonest first. One leaves this list when its instructions are written for the planned time, no printed sheet is out of date, and the patient either has said that they have them, on the portal or to staff, or is recorded as holding the printed sheet. If that was recorded for the wrong patient, whoever recorded it takes it back on that patient&apos;s page, as can a nurse or physician. <Link href={team ? "/theatre" : "/schedule"} className={link}>{team ? "Back to the theatre list" : "Back to the schedule"}</Link></p>
      </header>
      <section className="panel space-y-2" aria-labelledby="todo">
        <h2 id="todo">{rows.length}{more && rows.length ? " or more" : ""} to see to</h2>
        {!team && <p className="hint">An operation with no instructions written yet is with the theatre team and is not listed here.</p>}
        <p className="hint">If you telephone a patient about preparing, record the call here, so nobody rings twice and a patient who was not reached is seen. The calls stay on the patient&apos;s page after the operation leaves this list. Then, if they have the instructions, record that too. To a relative or an answering machine, say only that the clinic asks the patient to ring back, not that an operation is planned. The note is read by everyone who sees this list or the patient&apos;s page, the front desk included. No SMS or WhatsApp is offered: what patients agreed to for messages covers appointments, not an operation.</p>
        {more && <p className="hint">Only the first 500 booked operations of these days were looked at.</p>}
        {rows.length === 0 ? <Empty>{more ? "Nothing is known to be missing for the operations looked at." : `Nothing is known to be missing for the operations of the next ${days} days.`}</Empty> : (
          <ul className="divide-y text-sm">
            {rows.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="min-w-0 break-words">
                  <span className="font-medium">{o.patient.firstName} {o.patient.lastName}</span> <span className="hint">· {o.patient.mrn}</span> · {formatDate(o.start, "EEE d MMM, h:mm a")} · {o.theatre}{o.procedure && !o.closed ? ` · ${o.procedure}` : ""}
                  <span className="block">{o.closed ? "Something is missing. This record is not open to you without a reason: open the chart to see what." : o.needs.map((n) => PREP_NEEDS[n]).join(" ")}</span>
                </span>
                <span className="flex flex-wrap items-center gap-3">
                  {saidSettles(o.needs) && <ActionButton action={preparationSaidOnListAction.bind(null, o.id, o.seen)} confirm={saidAsk(`${o.patient.firstName} ${o.patient.lastName} (${o.patient.mrn}, operation on ${formatDate(o.start, "EEE d MMM")})`)}>The patient says they have the instructions<span className="sr-only">, {o.patient.firstName} {o.patient.lastName}</span></ActionButton>}
                  {o.printable && <Link href={`/theatre/operation/${o.id}/preparation`} className={link}>Sheet to print<span className="sr-only">, {o.patient.firstName} {o.patient.lastName}</span></Link>}
                  <Link href={team ? `/patients/${o.patientId}?tab=care#ops` : `/patients/${o.patientId}`} className={link}>{o.closed ? "Open chart, with a reason" : team ? "Open chart" : "Open patient"}<span className="sr-only">, {o.patient.firstName} {o.patient.lastName}</span></Link>
                </span>
                {(o.call || o.calls.length > 0) && (
                  <div className="w-full space-y-1">
                    {o.calls.map((c) => <p key={c.at.toISOString()} className="hint">Telephoned {formatDateTime(c.at)}: {REMINDER_OUTCOMES[c.outcome as keyof typeof REMINDER_OUTCOMES] ?? c.outcome} · {c.byName}{c.note ? ` · ${c.note}` : ""}</p>)}
                    {o.call && (o.call.allowed ? (
                      <ActionForm action={preparationCallAction.bind(null, o.id, o.since)} submit="Record call" variant="outline" className="flex flex-wrap items-end gap-2 space-y-0">
                        <span className="hint self-center">Telephone {o.call.phone}</span>
                        <select name="outcome" aria-label={`Outcome of the call to ${o.patient.firstName} ${o.patient.lastName}`} required defaultValue="" className="field w-auto"><option value="" disabled>What happened?</option>{CALL_OUTCOMES.map((k) => <option key={k} value={k}>{REMINDER_OUTCOMES[k]}</option>)}</select>
                        <input name="note" maxLength={200} aria-label={`Note on the call to ${o.patient.firstName} ${o.patient.lastName}`} placeholder="Note (no clinical detail)" className="field w-56 max-w-full" />
                      </ActionForm>
                    ) : <p className="hint">{o.call.noCalls ? "This patient asked not to be telephoned." : "There is no telephone number on the record."}</p>)}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
