import Link from "next/link";
import { can, requireUser } from "@/lib/auth/session";
import { formatDate, formatTime } from "@/lib/utils";
import { ActionButton, ActionForm } from "@/components/action-form";
import { Empty, Pill, type Tone } from "@/components/tone";
import { LANGUAGES } from "@/lib/ai/languages";
import { BRAND } from "@/lib/brand";
import { env } from "@/lib/env";
import { MESSAGE_CHANNELS, messageLink, mobileDigits, reminderText, type MessageChannel } from "@/lib/patient-messages";
import { VISIT_STEPS } from "@/lib/visit-status";
import { afterDeath } from "@/lib/death";
import { bookAppointmentAction, confirmRequestAction, recordReminderAction, setAppointmentStatusAction } from "@/app/actions";
import { CALL_OUTCOMES, listAppointments, listPractitioners, pendingRequests, remindersDue, REMINDED, REMINDER_OUTCOMES } from "@/server/appointments";
import { listPatients } from "@/server/patients";
import { address } from "@/lib/bound";

export const metadata = { title: "Schedule" };
const iso = (d: Date) => d.toLocaleDateString("en-CA");
const shift = (day: string, n: number) => iso(new Date(new Date(`${day}T12:00:00`).getTime() + n * 86_400_000));
const STATUS_TONE: Record<string, Tone> = { REQUESTED: "amber", BOOKED: "slate", ARRIVED: "green", FULFILLED: "blue", CANCELLED: "slate", NOSHOW: "red" };

export default async function SchedulePage({ searchParams }: { searchParams: Promise<{ day?: string; patient?: string }> }) {
  const actor = await requireUser();
  const sp = await address(searchParams);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(sp.day ?? "") ? sp.day! : iso(new Date());
  const write = can(actor, "schedule:write"), registrar = can(actor, "patients:write"), now = new Date(), clinic = { name: BRAND.name, phone: env().CLINIC_PHONE || undefined };
  const [appointments, requests, practitioners, due, found] = await Promise.all([
    listAppointments(actor, day), pendingRequests(actor), listPractitioners(actor), remindersDue(actor),
    sp.patient && write ? listPatients(actor, sp.patient) : null,
  ]);
  const clinicians = practitioners.map((p) => <option key={p.id} value={p.id}>{p.prefix ? `${p.prefix} ` : ""}{p.firstName} {p.lastName}{p.specialty ? ` · ${p.specialty}` : ""}</option>);

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div><h1>Schedule</h1>{write && <p className="hint"><Link href="/schedule/recalls" className="font-medium text-primary hover:underline">Recall list</Link>: patients due a visit with none booked.</p>}{can(actor, "theatre:paper") && <p className="hint"><Link href="/theatre/preparation" className="font-medium text-primary hover:underline">Preparation list</Link>: coming operations whose patient still needs how to prepare.</p>}</div>
        <nav aria-label="Day" className="flex flex-wrap items-center gap-3 text-sm">
          <Link href={`/schedule?day=${shift(day, -1)}`} className="font-medium text-primary hover:underline">← Previous</Link>
          <span className="font-medium">{formatDate(`${day}T12:00:00`, "EEEE d MMMM yyyy")}</span>
          <Link href={`/schedule?day=${shift(day, 1)}`} className="font-medium text-primary hover:underline">Next →</Link>
          <Link href="/schedule" className="font-medium text-primary hover:underline">Today</Link>
        </nav>
      </header>

      {due.count > 0 && day !== due.day && <p className="text-sm"><Link href={`/schedule?day=${due.day}`} className="font-medium text-primary hover:underline">{due.count} reminder{due.count === 1 ? "" : "s"} to make for tomorrow →</Link></p>}

      {requests.length > 0 && (
        <section className="panel" aria-labelledby="requests">
          <h2 id="requests" className="mb-2">Requests from the patient portal ({requests.length})</h2>
          <ul className="divide-y">
            {requests.map((r) => (
              <li key={r.id} className="py-3">
                <p className="text-sm"><Link href={`/patients/${r.patient.id}`} className="font-medium text-primary hover:underline">{r.patient.firstName} {r.patient.lastName}</Link> would like {r.type === "TELEHEALTH" ? "a video visit" : "to come in"} on {formatDate(r.start)}: {r.reason}</p>
                {write && (
                  <ActionForm action={confirmRequestAction.bind(null, r.id)} submit="Confirm" className="mt-2 flex flex-wrap items-end gap-2 space-y-0">
                    <div><label className="label" htmlFor={`d-${r.id}`}>Date</label><input id={`d-${r.id}`} name="date" type="date" defaultValue={iso(r.start)} required className="field" /></div>
                    <div><label className="label" htmlFor={`t-${r.id}`}>Time</label><input id={`t-${r.id}`} name="time" type="time" required className="field" /></div>
                    <div><label className="label" htmlFor={`p-${r.id}`}>Clinician</label><select id={`p-${r.id}`} name="practitionerId" required className="field">{clinicians}</select></div>
                  </ActionForm>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="panel" aria-labelledby="list">
        <h2 id="list" className="mb-2">Appointments ({appointments.length})</h2>
        {appointments.length === 0 ? <Empty>Nothing booked on this day.</Empty> : (
          <ul className="divide-y">
            {appointments.map((a) => (
              <li key={a.id} className="py-2">
               <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-sm">
                  <span className="mr-3 font-medium tabular-nums">{formatTime(a.start)}</span>
                  <Link href={`/patients/${a.patient.id}`} className="font-medium text-primary hover:underline">{a.patient.firstName} {a.patient.lastName}</Link>
                  <p className="hint">{a.reason} · {a.durationMin} min{a.type === "TELEHEALTH" ? " · video visit" : ""}{a.practitioner ? ` · ${a.practitioner.prefix ?? ""} ${a.practitioner.lastName}` : ""}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Pill tone={STATUS_TONE[a.status]}>{a.status === "NOSHOW" ? "no-show" : a.status.toLowerCase()}</Pill>
                  {write && a.status !== "REQUESTED" && VISIT_STEPS[a.status]?.filter(([status]) => (status !== "BOOKED" || a.practitionerId) && !((status === "ARRIVED" || status === "FULFILLED") && a.patient.dateOfDeath && afterDeath(a.start, a.patient.dateOfDeath, false))).map(([status, label]) => <ActionButton key={status} action={setAppointmentStatusAction.bind(null, a.id, status)}>{label}</ActionButton>)}
                </div>
               </div>
                {a.status === "BOOKED" && a.start > now && !a.patient.deceasedBoolean && (() => {
                  const reminded = a.reminders.some((r) => REMINDED.includes(r.outcome)), phone = a.patient.telecoms[0]?.value, mobile = mobileDigits(phone);
                  const agreed = mobile ? a.patient.messageConsents.filter((c) => c.granted && c.number === mobile) : []; // an agreement is for one number
                  const saidNo = a.patient.messageConsents.length === Object.keys(MESSAGE_CHANNELS).length && a.patient.messageConsents.every((c) => !c.granted);
                  const who = `${a.patient.firstName} ${a.patient.lastName}`, said = (o: string) => { const v: string = REMINDER_OUTCOMES[o as keyof typeof REMINDER_OUTCOMES] ?? o; return v[0].toLowerCase() + v.slice(1); };
                  return (
                    <div className="mt-1 space-y-1 text-sm">
                      {a.reminders.length > 0 && <p className="hint">Reminders: {a.reminders.map((r) => `${said(r.outcome)} (${r.byName}, ${formatTime(r.at)}${r.note ? `: ${r.note}` : ""})`).join("; ")}</p>}
                      {!reminded && write && agreed.map((c) => {
                        const label = MESSAGE_CHANNELS[c.channel as MessageChannel];
                        return (
                          <ActionForm key={c.channel} action={recordReminderAction.bind(null, a.id)} submit={`Record ${label} sent`} variant="outline" className="flex flex-wrap items-end gap-2 space-y-0">
                            <input type="hidden" name="outcome" value={c.channel} />
                            <span className="pb-2">Agreed to {label}: <a href={messageLink(c.channel as MessageChannel, mobile!, reminderText(a.start, clinic))} target="_blank" rel="noopener noreferrer" className="font-medium text-primary hover:underline">open {label} with the reminder for {who}</a>, send it, then record it.</span>
                          </ActionForm>
                        );
                      })}
                      {!reminded && write && phone && agreed.length === 0 && (saidNo ? <p className="hint">Said no to reminders by SMS and WhatsApp.</p>
                        : <p className="hint">Has not agreed to reminders by SMS or WhatsApp at this number.{registrar && <> <Link href={`/patients/${a.patient.id}?tab=record#reminders-by-message`} className="font-medium text-primary hover:underline">Record an answer for {who}</Link></>}</p>)}
                      {a.patient.noReminders ? <p className="hint">Asked not to be telephoned about appointments.</p>
                        : reminded ? null
                        : !phone ? <p className="hint">No mobile number on the record, so no reminder call.</p>
                        : write && (
                          <ActionForm action={recordReminderAction.bind(null, a.id)} submit="Record call" variant="outline" className="flex flex-wrap items-end gap-2 space-y-0">
                            <span className="pb-2">Reminder call: <a href={`tel:${phone.replace(/[^+\d]/g, "")}`} className="font-medium text-primary hover:underline">{phone}</a>{a.patient.preferredLanguage !== "en" ? ` · speaks ${LANGUAGES[a.patient.preferredLanguage] ?? a.patient.preferredLanguage}` : ""}</span>
                            <select name="outcome" aria-label={`Outcome of the call to ${a.patient.firstName} ${a.patient.lastName}`} required defaultValue="" className="field w-auto"><option value="" disabled>What happened?</option>{CALL_OUTCOMES.map((k) => <option key={k} value={k}>{REMINDER_OUTCOMES[k]}</option>)}</select>
                            <input name="note" maxLength={200} aria-label={`Note on the call to ${a.patient.firstName} ${a.patient.lastName}`} placeholder="Note (optional)" className="field w-56 max-w-full" />
                          </ActionForm>
                        )}
                    </div>
                  );
                })()}
              </li>
            ))}
          </ul>
        )}
      </section>

      {write && (
        <section className="panel space-y-3" aria-labelledby="book">
          <h2 id="book">Book an appointment</h2>
          <form className="flex flex-wrap items-end gap-2" role="search">
            <input type="hidden" name="day" value={day} />
            <div><label className="label" htmlFor="patient">Find the patient</label><input id="patient" name="patient" defaultValue={sp.patient ?? ""} placeholder="Name, MRN or phone" className="field w-72 max-w-full" /></div>
            <button type="submit" className="h-10 rounded-md border border-input bg-white px-4 text-sm font-medium hover:bg-accent">Search</button>
          </form>
          {found && found.patients.length === 0 && <Empty>No patient matches “{sp.patient}”. <Link href="/patients/new" className="font-medium text-primary hover:underline">Register a new patient</Link></Empty>}
          {found && found.patients.length > 0 && (
            <ActionForm action={bookAppointmentAction} submit="Book appointment">
              <div className="grid gap-3 sm:grid-cols-3">
                <div><label className="label" htmlFor="patientId">Patient</label><select id="patientId" name="patientId" required className="field">{found.patients.map((p) => <option key={p.id} value={p.id}>{p.lastName}, {p.firstName} · {p.mrn}</option>)}</select></div>
                <div><label className="label" htmlFor="practitionerId">Clinician</label><select id="practitionerId" name="practitionerId" required className="field">{clinicians}</select></div>
                <div><label className="label" htmlFor="type">Visit type</label><select id="type" name="type" className="field"><option value="IN_PERSON">In person</option><option value="TELEHEALTH">Video visit</option></select></div>
                <div><label className="label" htmlFor="date">Date</label><input id="date" name="date" type="date" defaultValue={day} required className="field" /></div>
                <div><label className="label" htmlFor="time">Time</label><input id="time" name="time" type="time" required className="field" /></div>
                <div><label className="label" htmlFor="durationMin">Minutes</label><input id="durationMin" name="durationMin" type="number" min={5} max={240} step={5} defaultValue={15} className="field" /></div>
              </div>
              <div><label className="label" htmlFor="reason">Reason for visit</label><input id="reason" name="reason" required className="field" /></div>
            </ActionForm>
          )}
        </section>
      )}
    </div>
  );
}
