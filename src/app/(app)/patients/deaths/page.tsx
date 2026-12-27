import Link from "next/link";
import { can, requireUser } from "@/lib/auth/session";
import { formatDate, formatDateTime } from "@/lib/utils";
import { Empty } from "@/components/tone";
import { DecideDeath, stepLine } from "@/components/death-record";
import { DEATH_OUTCOMES } from "@/lib/death";
import { deathSteps } from "@/server/deaths";

export const metadata = { title: "Death records" };
const link = "font-medium text-primary hover:underline";

export default async function DeathsPage() {
  const actor = await requireUser();
  const { waiting, decided } = await deathSteps(actor);
  const me = { id: actor.id, clinical: can(actor, "death:confirm") };
  const who = (p: { id: string; firstName: string; lastName: string; mrn: string }) => <><Link href={`/patients/${p.id}?tab=record#death-record`} className={link}>{p.firstName} {p.lastName}</Link> <span className="hint">{p.mrn}</span></>;

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <Link href="/patients" className="text-sm font-medium text-primary hover:underline">← Patients</Link>
      <h1>Death records</h1>
      <p className="hint">A death is recorded by one person and confirmed by a different one, and one of the two is a physician or a nurse. The same goes for taking a death back or changing its date. Recording one is done on the patient&apos;s own page.</p>

      <section className="panel space-y-2" aria-labelledby="waiting">
        <h2 id="waiting">Waiting for a second person ({waiting.length})</h2>
        {waiting.length === 0 ? <Empty>Nothing is waiting.</Empty> : (
          <ul className="divide-y">
            {waiting.map((s) => (
              <li key={s.id} className="space-y-2 py-3 text-sm">
                <p>{who(s.patient)}</p>
                <p>{stepLine(s)}</p>
                <DecideDeath step={s} me={me} name={`${s.patient.firstName} ${s.patient.lastName}`} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel space-y-2" aria-labelledby="decided">
        <h2 id="decided">Decided in the last 30 days ({decided.length})</h2>
        {decided.length === 0 ? <Empty>Nothing was decided in the last 30 days.</Empty> : (
          <ul className="divide-y">
            {decided.map((s) => (
              <li key={s.id} className="space-y-1 py-3 text-sm">
                <p>{who(s.patient)}</p>
                <p>{stepLine(s)}; {DEATH_OUTCOMES[s.outcome ?? ""] ?? s.outcome} by {s.decidedByName} on {formatDate(s.decidedAt)}</p>
                {s.outcome === "CONFIRMED" && s.operations > 0 && <p className="hint">{s.operations} operation{s.operations === 1 ? " was" : "s were"} called off when the death was confirmed{s.kind === "RETRACTION" ? `, and the correction did not put ${s.operations === 1 ? "it" : "them"} back: book again from the patient's chart` : ""}.</p>}
                {s.outcome === "CONFIRMED" && (s.kind === "RETRACTION" ? s.cancelled.length > 0 : !!s.diedAt &&  (s.closedUserIds.length > 0 || s.cancelledVisitIds.length > 0 || s.kind === "DEATH")) && (
                  <p className="hint">
                    {s.kind === "RETRACTION" ? "Cancelled by the death and still cancelled" : `${s.closedUserIds.length} portal account${s.closedUserIds.length === 1 ? "" : "s"} closed · ${s.cancelledVisitIds.length} visit${s.cancelledVisitIds.length === 1 ? "" : "s"} cancelled`}
                    {s.cancelled.length > 0 && <>{s.kind === "RETRACTION" ? ": " : "; still cancelled: "}{s.cancelled.map((v) => `${formatDateTime(v.start)}${v.practitioner ? ` with ${v.practitioner.firstName} ${v.practitioner.lastName}` : ""} (${v.reason})`).join("; ")}</>}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
