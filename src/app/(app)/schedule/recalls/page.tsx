import Link from "next/link";
import { can, requireUser } from "@/lib/auth/session";
import { formatDate } from "@/lib/utils";
import { ActionForm } from "@/components/action-form";
import { Empty, Pill } from "@/components/tone";
import { LANGUAGES } from "@/lib/ai/languages";
import { BRAND } from "@/lib/brand";
import { env } from "@/lib/env";
import { MESSAGE_CHANNELS, messageLink, recallText, type MessageChannel } from "@/lib/patient-messages";
import { RECONTACT_DAYS } from "@/lib/recall";
import { recordRecallAction } from "@/app/actions";
import { CALL_OUTCOMES, REMINDER_OUTCOMES } from "@/server/appointments";
import { RECALL_REASONS, recallList } from "@/server/recall";

export const metadata = { title: "Recall list" };
const link = "font-medium text-primary hover:underline";
const said = (o: string) => { const v: string = REMINDER_OUTCOMES[o as keyof typeof REMINDER_OUTCOMES] ?? o; return v[0].toLowerCase() + v.slice(1); };

export default async function RecallsPage() {
  const actor = await requireUser();
  const { toContact, contacted, capped } = await recallList(actor);
  const registrar = can(actor, "patients:write"), now = new Date(), text = recallText({ name: BRAND.name, phone: env().CLINIC_PHONE || undefined });

  const row = (r: (typeof toContact)[number]) => {
    const who = `${r.patient.firstName} ${r.patient.lastName}`;
    return (
      <li key={r.patient.id} className="space-y-1 py-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <Link href={`/patients/${r.patient.id}`} className={link}>{who}</Link>
          <span className="hint">{r.patient.mrn}</span>
          {r.reasons ? r.reasons.map((k) => <Pill key={k} tone={k === "REFILL" ? "amber" : "blue"}>{RECALL_REASONS[k]}</Pill>) : <Pill tone="amber">A visit is due</Pill>}
          {r.runsOut && <span className="hint">{r.runsOut < now ? "ran out" : "runs out"} {formatDate(r.runsOut)}</span>}
          <Link href={`/schedule?patient=${encodeURIComponent(r.patient.mrn)}`} className={`${link} ml-auto`} aria-label={`Book a visit for ${who}`}>Book a visit</Link>
        </div>
        {r.detail && <p className="hint">{r.detail.join("; ")}</p>}
        {r.contacts.length > 0 && <p className="hint">Contact so far: {r.contacts.map((c) => `${said(c.outcome)} (${c.byName}, ${formatDate(c.at)}${c.note ? `: ${c.note}` : ""})`).join("; ")}</p>}
        {!r.done && r.mobile && r.messages.map((ch) => {
          const label = MESSAGE_CHANNELS[ch as MessageChannel];
          return (
            <ActionForm key={ch} action={recordRecallAction.bind(null, r.patient.id)} submit={`Record ${label} sent`} variant="outline" className="flex flex-wrap items-end gap-2 space-y-0">
              <input type="hidden" name="outcome" value={ch} />
              <span className="pb-2">Agreed to {label}: <a href={messageLink(ch as MessageChannel, r.mobile!, text)} target="_blank" rel="noopener noreferrer" className={link}>open {label} with the message for {who}</a>, send it, then record it.</span>
            </ActionForm>
          );
        })}
        {!r.done && r.phone && r.messages.length === 0 && (
          <p className="hint">Has not agreed to messages about a visit that is due at this number.{registrar && <> <Link href={`/patients/${r.patient.id}?tab=record#reminders-by-message`} className={link}>Record an answer for {who}</Link></>}</p>
        )}
        {r.done ? null
          : !r.phone ? <p className="hint">No telephone number on the record.{registrar && <> <Link href={`/patients/${r.patient.id}`} className={link}>Add one for {who}</Link></>}</p>
          : r.noCalls ? <p className="hint">Asked not to be telephoned.</p>
          : (
            <ActionForm action={recordRecallAction.bind(null, r.patient.id)} submit="Record call" variant="outline" className="flex flex-wrap items-end gap-2 space-y-0">
              <span className="pb-2">Call: <a href={`tel:${r.phone.replace(/[^+\d]/g, "")}`} className={link}>{r.phone}</a>{r.patient.preferredLanguage !== "en" ? ` · speaks ${LANGUAGES[r.patient.preferredLanguage] ?? r.patient.preferredLanguage}` : ""}</span>
              <select name="outcome" aria-label={`Outcome of the call to ${who}`} required defaultValue="" className="field w-auto"><option value="" disabled>What happened?</option>{CALL_OUTCOMES.map((k) => <option key={k} value={k}>{REMINDER_OUTCOMES[k]}</option>)}</select>
              <input name="note" maxLength={200} aria-label={`Note on the call to ${who}`} placeholder="Note (no clinical detail)" className="field w-56 max-w-full" />
            </ActionForm>
          )}
      </li>
    );
  };

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1>Recall list</h1>
        <Link href="/schedule" className={link}>Back to the schedule</Link>
      </header>
      <p className="hint">Patients whose continuing medicine is about to run out, or who are overdue for a diabetes or blood pressure check, and who have no visit in the next 30 days. Ring or message them and record what happened. Booking a visit takes a patient off the list; someone reached or messaged leaves it for {RECONTACT_DAYS} days.</p>
      {capped && <p className="hint">Overdue care was worked out for the 200 longest-registered patients with a long-term condition only.</p>}
      <section className="panel space-y-2" aria-labelledby="to-contact">
        <h2 id="to-contact">To contact ({toContact.length})</h2>
        {toContact.length === 0 ? <Empty>Nobody is due a visit without one booked.</Empty> : <ul className="divide-y">{toContact.map(row)}</ul>}
      </section>
      {contacted.length > 0 && (
        <section className="panel space-y-2" aria-labelledby="contacted">
          <h2 id="contacted">Contacted in the last {RECONTACT_DAYS} days, no visit booked yet ({contacted.length})</h2>
          <ul className="divide-y">{contacted.map(row)}</ul>
        </section>
      )}
    </div>
  );
}
