import { requireUser } from "@/lib/auth/session";
import { formatDate, formatDateTime } from "@/lib/utils";
import { ActionButton, ActionForm } from "@/components/action-form";
import { Empty, Pill } from "@/components/tone";
import { cancelOwnAppointmentAction, requestAppointmentAction, setOwnMessageConsentAction } from "@/app/actions";
import { ageOn, loadOwnChart } from "@/server/chart";
import { MESSAGE_CHANNELS, MESSAGE_NOTICE, consentState, coversRecall, mobileDigits, type MessageChannel } from "@/lib/patient-messages";

export const metadata = { title: "Appointments" };

function tomorrowIso() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return d.toLocaleDateString("en-CA");
}

export default async function PortalAppointments() {
  const chart = await loadOwnChart(await requireUser());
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
