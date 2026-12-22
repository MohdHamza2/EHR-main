import { requireUser } from "@/lib/auth/session";
import { formatDate, formatDateTime } from "@/lib/utils";
import { ActionButton, ActionForm } from "@/components/action-form";
import { Empty, Pill } from "@/components/tone";
import { cancelOwnAppointmentAction, requestAppointmentAction } from "@/app/actions";
import { loadOwnChart } from "@/server/chart";

export const metadata = { title: "Appointments" };

function tomorrowIso() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return d.toLocaleDateString("en-CA");
}

export default async function PortalAppointments() {
  const chart = await loadOwnChart(await requireUser());
  const tomorrow = tomorrowIso();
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
