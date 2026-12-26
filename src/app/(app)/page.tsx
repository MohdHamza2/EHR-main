import { redirect } from "next/navigation";
import Link from "next/link";
import { can, requireUser } from "@/lib/auth/session";
import { formatTime } from "@/lib/utils";
import { Empty, NEWS_TONE, Pill, PRIORITY_TONE, RESULT_TONE } from "@/components/tone";
import { ActionButton } from "@/components/action-form";
import { acknowledgeLabAction } from "@/app/actions";
import { listAppointments } from "@/server/appointments";
import { unacknowledgedResults } from "@/server/clinical";
import { deterioratingPatients } from "@/server/dashboard";
import { inbox } from "@/server/messages";
import { NOT_SHOWN } from "@/server/access";

export const metadata = { title: "Today" };
const today = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD in the clinic's time zone

export default async function TodayPage() {
  const actor = await requireUser();
  if (!can(actor, "schedule:read") && can(actor, "users:manage")) redirect("/admin"); // administrators have no clinical worklist
  if (can(actor, "labs:process")) redirect("/lab"); // the bench and the counter work from their own queues
  if (can(actor, "pharmacy:dispense")) redirect("/pharmacy");
  const clinical = can(actor, "clinical:read");
  const [appointments, sick, results, threads] = await Promise.all([
    can(actor, "schedule:read") ? listAppointments(actor, today()) : [],
    clinical ? deterioratingPatients(actor) : [],
    clinical ? unacknowledgedResults(actor).then((r) => ({ rows: r.rows, total: r.total })) : { rows: [], total: 0 },
    can(actor, "messages:staff") ? inbox(actor) : [],
  ]);
  const urgent = threads.filter((t) => t.priority === "EMERGENCY" || t.priority === "URGENT");
  const live = appointments.filter((a) => a.status !== "CANCELLED" && a.status !== "NOSHOW");

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header>
        <h1>Good {new Date().getHours() < 12 ? "morning" : new Date().getHours() < 17 ? "afternoon" : "evening"}, {actor.name.split(" ").slice(0, 2).join(" ")}</h1>
        <p className="hint">{new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</p>
      </header>

      {clinical && (
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="panel" aria-labelledby="sick">
            <h2 id="sick">Patients who may be deteriorating</h2>
            <p className="hint mb-3">NEWS2 from vitals recorded in the last 24 hours.</p>
            {sick.length === 0 ? <Empty>No patient has a raised early-warning score.</Empty> : (
              <ul className="divide-y">
                {sick.map((p) => (
                  <li key={p.patientId} className="flex items-start justify-between gap-3 py-2">
                    <div>
                      <Link href={`/patients/${p.patientId}`} className="font-medium text-primary hover:underline">{p.patient.firstName} {p.patient.lastName}</Link>
                      <p className="text-sm">{p.news2.action}</p>
                      <p className="hint">Recorded {formatTime(p.at)}{p.was !== undefined && p.was !== p.news2.score ? ` · ${p.news2.score > p.was ? "rising" : "falling"}, was ${p.was}` : ""}{p.news2.missing.length ? ` · not recorded: ${p.news2.missing.length} of 7 values` : ""}</p>
                    </div>
                    <Pill tone={NEWS_TONE[p.news2.risk]}>NEWS2 {p.news2.score} · {p.news2.risk} risk</Pill>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="panel" aria-labelledby="results">
            <h2 id="results">Abnormal results nobody has acknowledged</h2>
            <p className="hint mb-3">Critical first, then oldest. A result stays here until a physician acknowledges it.</p>
            {results.rows.length === 0 ? <Empty>Every abnormal result has been acknowledged.</Empty> : (
              <ul className="divide-y">
                {results.rows.slice(0, 6).map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-3 py-2">
                    <div>
                      <Link href={`/patients/${r.patient.id}?tab=results`} className="font-medium text-primary hover:underline">{r.patient.firstName} {r.patient.lastName}</Link>
                      <p className="text-sm">{r.hidden ? <span className="hint">Not shown: open the chart first, with a reason</span> : <>{r.testName} <strong>{r.value} {r.unit}</strong></>} <Pill tone={RESULT_TONE[r.interpretation]}>{r.interpretation}</Pill></p>
                    </div>
                    {can(actor, "labs:acknowledge") && <ActionButton action={acknowledgeLabAction.bind(null, r.id)}>Acknowledge</ActionButton>}
                  </li>
                ))}
              </ul>
            )}
            {results.total > 6 && <Link href="/results" className="mt-2 inline-block text-sm font-medium text-primary hover:underline">See all {results.total}</Link>}
          </section>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {can(actor, "schedule:read") && (
          <section className="panel" aria-labelledby="schedule">
            <h2 id="schedule" className="mb-3">Today&apos;s appointments ({live.length})</h2>
            {live.length === 0 ? <Empty>Nothing booked today.</Empty> : (
              <ul className="divide-y">
                {live.map((a) => (
                  <li key={a.id} className="flex items-center justify-between gap-3 py-2">
                    <div>
                      <span className="mr-3 tabular-nums text-sm font-medium">{formatTime(a.start)}</span>
                      <Link href={`/patients/${a.patient.id}`} className="font-medium text-primary hover:underline">{a.patient.firstName} {a.patient.lastName}</Link>
                      <p className="hint">{a.reason}{a.type === "TELEHEALTH" ? " · video visit" : ""}</p>
                    </div>
                    <Pill tone={a.status === "ARRIVED" ? "green" : a.status === "REQUESTED" ? "amber" : "slate"}>{a.status.toLowerCase()}</Pill>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {can(actor, "messages:staff") && (
          <section className="panel" aria-labelledby="urgent">
            <h2 id="urgent" className="mb-3">Urgent patient messages ({urgent.length})</h2>
            {urgent.length === 0 ? <Empty>No urgent messages. {threads.length} open in the inbox.</Empty> : (
              <ul className="divide-y">
                {urgent.map((t) => (
                  <li key={t.id} className="flex items-start justify-between gap-3 py-2">
                    <div>
                      <Link href={t.hidden ? `/patients/${t.patient.id}` : `/inbox/${t.id}`} className="font-medium text-primary hover:underline">{t.patient.firstName} {t.patient.lastName}{t.hidden ? "" : `: ${t.subject}`}</Link>
                      <p className="hint">{t.hidden ? `${t.priority === "EMERGENCY" ? "Possible emergency: open the chart now and phone the patient. " : ""}${NOT_SHOWN}` : t.triageReason}</p>
                    </div>
                    <Pill tone={PRIORITY_TONE[t.priority]}>{t.priority.toLowerCase()}</Pill>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
