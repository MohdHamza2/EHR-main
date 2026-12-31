import { requireUser } from "@/lib/auth/session";
import { formatDate, formatDateTime } from "@/lib/utils";
import { ActionButton, ActionForm } from "@/components/action-form";
import { Empty, Pill } from "@/components/tone";
import { cancelOwnAppointmentAction, confirmPreparationReadAction, requestAppointmentAction, setOwnMessageConsentAction } from "@/app/actions";
import { ageOn, loadOwnChart } from "@/server/chart";
import { ownComingOperations } from "@/server/theatre";
import { ANAESTHESIA, type Anaesthesia } from "@/lib/theatre";
import { MESSAGE_CHANNELS, MESSAGE_NOTICE, consentState, coversRecall, mobileDigits, type MessageChannel } from "@/lib/patient-messages";

export const metadata = { title: "Appointments" };

const SIDE: Record<string, string> = { LEFT: ", left side", RIGHT: ", right side", BOTH: ", both sides" };

function tomorrowIso() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return d.toLocaleDateString("en-CA");
}

export default async function PortalAppointments() {
  const actor = await requireUser();
  const [chart, operations] = await Promise.all([loadOwnChart(actor), ownComingOperations(actor)]);
  const tomorrow = tomorrowIso();
  const mobile = mobileDigits(chart.telecoms.find((t) => t.system === "PHONE")?.value), child = ageOn(chart.dateOfBirth) < 18;
  return (
    <div className="space-y-4">
      <h1>Appointments</h1>
      <section className="panel" aria-labelledby="coming">
        <h2 id="coming" className="mb-2">Coming up</h2>
        {chart.appointments.length === 0 ? <Empty>You have no appointments booked.</Empty> : (
          <ul className="divide-y text-sm">
            {chart.appointments.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                <span>
                  <span className="font-medium">{a.status === "REQUESTED" ? `Requested for ${formatDate(a.start)}` : formatDateTime(a.start)}</span> · {a.reason}{a.type === "TELEHEALTH" ? " · video visit" : ""}{" "}
                  <Pill tone={a.status === "REQUESTED" ? "amber" : "green"}>{a.status === "REQUESTED" ? "waiting for the clinic to confirm" : a.status === "ARRIVED" ? "checked in" : "confirmed"}</Pill>
                </span>
                {a.status !== "ARRIVED" && <ActionButton action={cancelOwnAppointmentAction.bind(null, a.id)} confirm="Cancel this appointment?">Cancel</ActionButton>}
              </li>
            ))}
          </ul>
        )}
      </section>
      {operations.length > 0 && (
        <section className="panel space-y-2" aria-labelledby="operations">
          <h2 id="operations">My operation</h2>
          {operations.some((o) => o.status === "BOOKED") && <p className="text-sm">The time below is the planned start in theatre, not when to arrive. When to come and how to prepare is written under each operation once the clinic has added it.</p>}
          <ul className="divide-y text-sm">
            {operations.map((o) => (
              <li key={o.id} className="space-y-1 py-2">
                <p className="break-words">
                  <span className="font-medium">{o.status === "CANCELLED" ? "Was planned for" : "Planned start in theatre:"} {formatDateTime(o.start)}</span> · {o.procedure}{SIDE[o.side] ?? ""} · {o.theatre}{" "}
                  {o.status === "CANCELLED" ? <Pill tone="amber">called off</Pill> : <Pill tone="green">booked</Pill>}
                </p>
                <p className="hint break-words">Surgeon {o.surgeonName}{o.anaesthetistName ? ` · anaesthetist ${o.anaesthetistName}` : ""}{o.anaesthesia === "NONE" ? "" : ` · planned anaesthesia: ${(ANAESTHESIA[o.anaesthesia as Anaesthesia] ?? o.anaesthesia).toLowerCase()}`}</p>
                {o.status === "BOOKED" && (o.preparation ? (
                  <div className="space-y-2 rounded-md border p-3" role="group" aria-label={`How to prepare, ${o.procedure}`}>
                    <p className="font-medium">How to prepare</p>
                    {o.preparationMoved && <p role="note" className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">These instructions were written when the operation was planned {[o.preparationFor && `for ${formatDateTime(o.preparationFor)}`, o.preparationElsewhere && "in another theatre"].filter(Boolean).join(", ") || "differently"}. A time or place in them may now be wrong.{o.preparationFor ? " If the operation is now earlier, anything to be done by a certain time may need to be done earlier." : ""} Send the clinic a message or call before you rely on them.</p>}
                    <p className="whitespace-pre-wrap break-words [unicode-bidi:plaintext]">{o.preparation}</p>
                    <p className="hint">Written by the clinic{o.preparationAt ? ` on ${formatDateTime(o.preparationAt)}` : ""}. If anything is unclear, or you cannot do what it says, send the clinic a message or call.</p>
                    {!o.preparationMoved && (o.preparationReadAt
                      ? <p className="hint">{o.preparationReadByStaff ? `The clinic recorded on ${formatDateTime(o.preparationReadAt)} that you told them you have these instructions. If that is not right, send the clinic a message or call.` : `You told the clinic on ${formatDateTime(o.preparationReadAt)} that you have read this.`}</p>
                      : <div className="flex flex-wrap items-center gap-2"><ActionButton action={confirmPreparationReadAction.bind(null, o.id, o.preparationAt?.toISOString() ?? "")}>I have read this<span className="sr-only">: how to prepare for {o.procedure}</span></ActionButton><span className="hint">This tells the clinic that the instructions have reached you.</span></div>)}
                  </div>
                ) : <p className="hint">The clinic has not written here how to prepare. It tells you when to come and what to do before; if nobody has, send a message or call.</p>)}
                {o.status === "CANCELLED" && <p>This operation was called off{o.cancelledAt ? ` on ${formatDate(o.cancelledAt)}` : ""}. If nobody has told you why, or what happens next, send the clinic a message.</p>}
              </li>
            ))}
          </ul>
          <p className="hint">A planned start can change. An operation cannot be changed or cancelled here: send a message or call the clinic.</p>
        </section>
      )}
      <section className="panel space-y-2" aria-labelledby="reminders">
        <h2 id="reminders">Reminders on your phone</h2>
        <p className="text-sm">{MESSAGE_NOTICE.text}</p>
        {!mobile ? <p className="hint">The clinic has no mobile number for you, so reminders cannot be turned on here. Ask at the desk to add one.</p>
          : child ? <p className="hint">For a patient under 18, a parent or guardian turns reminders on at the clinic&apos;s desk.</p> : null}
        <ul className="divide-y text-sm">
          {(Object.keys(MESSAGE_CHANNELS) as MessageChannel[]).map((ch) => {
            const { state, current } = consentState(chart.messageConsents, ch), label = MESSAGE_CHANNELS[ch];
            return (
              <li key={ch} className="flex flex-wrap items-center justify-between gap-3 py-2">
                <span><span className="font-medium">{label}</span>{" "}{state === "agreed" ? <><Pill tone="green">on</Pill> to +{current!.number}, since {formatDate(current!.at)}{coversRecall(current!.notice) ? "" : " (appointment reminders only)"}</> : <><Pill tone="slate">off</Pill>{state === "ask-again" ? " Reminders stopped when the details the clinic holds for you changed." : ""}</>}</span>
                {state === "agreed" && !coversRecall(current!.notice) && mobile && !child && <ActionButton action={setOwnMessageConsentAction.bind(null, ch, "yes")}>Also tell me by {label} when a visit is due</ActionButton>}
                {state === "agreed" ? <ActionButton action={setOwnMessageConsentAction.bind(null, ch, "no")}>Stop {label} reminders</ActionButton>
                  : mobile && !child ? <ActionButton action={setOwnMessageConsentAction.bind(null, ch, "yes")}>Send me reminders by {label}</ActionButton> : null}
              </li>
            );
          })}
        </ul>
      </section>
      <section className="panel space-y-2" aria-labelledby="request">
        <h2 id="request">Ask for an appointment</h2>
        <ActionForm action={requestAppointmentAction} submit="Send request">
          <div className="grid gap-3 sm:grid-cols-2">
            <div><label className="label" htmlFor="date">Day you would prefer</label><input id="date" name="date" type="date" min={tomorrow} required className="field" /></div>
            <div><label className="label" htmlFor="type">Kind of visit</label><select id="type" name="type" className="field"><option value="IN_PERSON">At the clinic</option><option value="TELEHEALTH">Video visit</option></select></div>
          </div>
          <div><label className="label" htmlFor="reason">What is it about?</label><input id="reason" name="reason" required className="field" /></div>
        </ActionForm>
      </section>
    </div>
  );
}
