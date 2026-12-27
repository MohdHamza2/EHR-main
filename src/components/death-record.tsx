import Link from "next/link";
import { ActionButton, ActionForm } from "@/components/action-form";
import { Callout } from "@/components/tone";
import { formatDate } from "@/lib/utils";
import { correctDeathAction, decideDeathAction, recordDeathAction } from "@/app/actions";
import { DEATH_KINDS, DEATH_OUTCOMES, dayOf, diedOn, whyNotDecide, whyNotRefuse, type DeathKind } from "@/lib/death";

export type DeathStep = {
  id: string; kind: string; diedAt: Date | null; timeKnown: boolean; note: string; openKey: string | null;
  requestedById: string; requestedByName: string; requestedByClinical: boolean; requestedAt: Date;
  decidedById: string | null; decidedByName: string | null; decidedAt: Date | null; outcome: string | null; closedUserIds: string[]; cancelledVisitIds: string[];
};
type Me = { id: string; clinical: boolean };
const DAY = 86_400_000;
const summary = "cursor-pointer text-sm font-medium text-primary";

export const stepLine = (s: DeathStep) =>
  `${DEATH_KINDS[s.kind as DeathKind] ?? s.kind}${s.diedAt ? `, ${diedOn({ diedAt: s.diedAt, timeKnown: s.timeKnown })}` : ""}${s.note ? ` · “${s.note}”` : ""} · recorded by ${s.requestedByName} on ${formatDate(s.requestedAt)}`;

/** The buttons this person may use on a waiting step, or why they may not decide it. */
export function DecideDeath({ step, me, name }: { step: DeathStep; me: Me; name: string }) {
  if (step.requestedById === me.id)
    return <ActionButton action={decideDeathAction.bind(null, step.id, "WITHDRAWN")} confirm={step.kind === "DEATH" ? "Withdraw this? Reminders for this patient start again." : "Withdraw this? The record stays as it is."}>Withdraw</ActionButton>;
  const why = whyNotDecide(step, me);
  if (why) return <p className="hint">{why}</p>;
  const ask = step.kind === "DEATH" ? `Confirm that ${name} has died? Their portal account is closed, and their booked visits and operations are cancelled.`
    : step.kind === "RETRACTION" ? `Confirm that ${name} has not died? The record is put back, and a portal account the death closed is reopened. Cancelled visits and operations are not booked again.`
    : `Confirm the new date of death for ${name}? If the record had no date until now, their portal account is closed, and their booked visits and operations are cancelled.`;
  return (
    <span className="flex flex-wrap items-start gap-2">
      <ActionButton action={decideDeathAction.bind(null, step.id, "CONFIRMED")} variant="default" confirm={ask}>Confirm</ActionButton>
      {whyNotRefuse(step, me)
        ? <span className="hint">{whyNotRefuse(step, me)}</span>
        : <ActionButton action={decideDeathAction.bind(null, step.id, "REFUSED")} confirm={step.kind === "DEATH" ? "Refuse this? Reminders for this patient start again." : "Refuse this? The record stays as it is."}>Refuse</ActionButton>}
    </span>
  );
}

/** What the record says about a death, the step waiting for a second person, and the forms to record or correct one. */
export function DeathRecord({ patient, steps, me, canWrite, className }: {
  patient: { id: string; firstName: string; lastName: string; dateOfBirth: Date; deceasedBoolean: boolean; dateOfDeath: Date | null };
  steps: DeathStep[]; me: Me; canWrite: boolean; className: string;
}) {
  if (!patient.deceasedBoolean && !steps.length && !canWrite) return null;
  const name = `${patient.firstName} ${patient.lastName}`, now = new Date(), today = dayOf(now);
  const waiting = steps.find((s) => s.openKey), decided = steps.filter((s) => !s.openKey);
  const newest = decided.find((s) => s.outcome === "CONFIRMED"); // steps arrive newest first
  const inForce = decided.find((s) => s.outcome === "CONFIRMED" && s.diedAt); // the death, or the change of date, the record now shows
  const cancelled = newest?.kind === "RETRACTION" ? newest.cancelledVisitIds.length : 0; // the taking back carries the visits the death cancelled
  const carried = inForce?.requestedById === "upgrade" && !inForce.decidedById; // on the record before a second person confirmed deaths
  return (
    <section id="death-record" className={className} aria-labelledby="death-h">
      <h2 id="death-h">Death record</h2>
      {patient.dateOfDeath ? (
        <Callout tone="slate" title={`Died on ${diedOn({ diedAt: patient.dateOfDeath, timeKnown: inForce ? inForce.timeKnown : true })}`}>
          {carried ? "On the record from before version 1.12, when one person ending a hospital stay as died was enough. The upgrade closed the portal account and cancelled the visits still booked."
            : inForce ? `Recorded by ${inForce.requestedByName} and confirmed by ${inForce.decidedByName} on ${formatDate(inForce.decidedAt)}. The portal account is closed.`
            : "On the record with no step behind it. The portal account and booked visits may be as they were: check them."}{" "}
          Reminder calls and messages and the recall list have stopped, and a visit cannot be booked.
        </Callout>
      ) : patient.deceasedBoolean && waiting?.kind === "DEATH" ? (
        <Callout tone="amber" title="Reported as having died: not yet confirmed">Reminder calls and messages and the recall list have stopped. The portal account and booked visits stay as they are until a different person confirms.</Callout>
      ) : patient.deceasedBoolean ? (
        <Callout tone="slate" title="Marked as died, with no date on the record">Reminder calls and messages and the recall list have stopped. Ask for a correction to add the date, which also closes the portal account and cancels booked visits, or to take the mark off.</Callout>
      ) : newest?.kind === "RETRACTION" && now.getTime() - newest.decidedAt!.getTime() < 30 * DAY ? (
        <Callout tone="blue" title="A death recorded here was taken back">
          {newest.requestedByName} and {newest.decidedByName} corrected the record on {formatDate(newest.decidedAt)}.
          {cancelled > 0 && <> {cancelled} visit{cancelled === 1 ? " was" : "s were"} cancelled when the death was confirmed, and the correction did not book {cancelled === 1 ? "it" : "them"} again: <Link href="/patients/deaths" className="font-medium underline">see those still cancelled</Link> (listed there for 30 days).</>}
        </Callout>
      ) : null}

      {waiting && (
        <div className="space-y-2 text-sm">
          <p><span className="font-medium">Waiting for a second person:</span> {stepLine(waiting)}</p>
          {canWrite && <DecideDeath step={waiting} me={me} name={name} />}
        </div>
      )}

      {canWrite && !waiting && !patient.deceasedBoolean && (
        <details>
          <summary className={summary}>Record that this patient has died</summary>
          <ActionForm action={recordDeathAction.bind(null, patient.id)} submit="Record the death" variant="destructive" className="mt-2 grid items-end gap-2 sm:grid-cols-2">
            <div><label className="label" htmlFor="death-date">Date of death</label><input id="death-date" name="date" type="date" required max={today} className="field" /></div>
            <div><label className="label" htmlFor="death-time">Time, if known <span className="hint">(optional)</span></label><input id="death-time" name="time" type="time" className="field" /></div>
            <div className="sm:col-span-2"><label className="label" htmlFor="death-note">Who told the clinic, and how</label><input id="death-note" name="note" required minLength={5} maxLength={300} className="field" placeholder="Daughter, by telephone" /></div>
            <label className="flex items-start gap-2 text-sm sm:col-span-2"><input type="checkbox" name="checked" value="yes" required className="mt-1" /><span>I have checked that this is {name}, born {formatDate(patient.dateOfBirth)}.</span></label>
            <p className="hint sm:col-span-2">Reminder calls and messages and the recall list stop at once. The portal account is closed and booked visits are cancelled only when a different person confirms. One of the two of you has to be a physician or a nurse.</p>
          </ActionForm>
        </details>
      )}

      {canWrite && !waiting && patient.deceasedBoolean && (
        <details>
          <summary className={summary}>Correct this record</summary>
          <ActionForm action={correctDeathAction.bind(null, patient.id)} submit="Ask for the correction" className="mt-2 grid items-end gap-2 sm:grid-cols-2">
            <div className="sm:col-span-2"><label className="label" htmlFor="death-kind">What is wrong</label><select id="death-kind" name="kind" required defaultValue="" className="field"><option value="" disabled>Choose</option><option value="RETRACTION">The patient has not died</option><option value="DATE_CHANGE">The date or time of death is wrong</option></select></div>
            <div><label className="label" htmlFor="death-new-date">Right date of death <span className="hint">(for a wrong date)</span></label><input id="death-new-date" name="date" type="date" max={today} className="field" /></div>
            <div><label className="label" htmlFor="death-new-time">Time, if known <span className="hint">(optional)</span></label><input id="death-new-time" name="time" type="time" className="field" /></div>
            <div className="sm:col-span-2"><label className="label" htmlFor="death-why">Why the record is wrong</label><input id="death-why" name="note" required minLength={5} maxLength={300} className="field" placeholder="The wrong patient was chosen" /></div>
            <p className="hint sm:col-span-2">Nothing changes until a different person confirms. One of the two of you has to be a physician or a nurse.</p>
          </ActionForm>
        </details>
      )}

      {decided.length > 0 && (
        <details>
          <summary className={summary}>Earlier steps</summary>
          <ul className="mt-1 space-y-1 text-sm">{decided.map((s) => <li key={s.id}>{stepLine(s)}; {DEATH_OUTCOMES[s.outcome ?? ""] ?? s.outcome} by {s.decidedByName} on {formatDate(s.decidedAt)}</li>)}</ul>
        </details>
      )}
    </section>
  );
}
