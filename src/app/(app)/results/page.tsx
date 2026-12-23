import Link from "next/link";
import { can, requireUser } from "@/lib/auth/session";
import { formatDate } from "@/lib/utils";
import { Empty, Pill, RESULT_TONE } from "@/components/tone";
import { ActionButton, ActionForm } from "@/components/action-form";
import { acknowledgeLabAction, resolveUnfiledAction } from "@/app/actions";
import { unfiledResults } from "@/server/lab";
import { unacknowledgedResults } from "@/server/clinical";

export const metadata = { title: "Results to review" };

export default async function ResultsPage() {
  const actor = await requireUser();
  const [results, unfiled] = await Promise.all([unacknowledgedResults(actor), unfiledResults(actor)]);
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <header>
        <h1>Results to review</h1>
        <p className="hint">Abnormal results stay on this list until a physician acknowledges them, so none is lost between shifts.</p>
      </header>
      <div className="panel">
        {results.length === 0 ? <Empty>Every abnormal result has been acknowledged.</Empty> : (
          <table className="w-full text-sm">
            <thead><tr className="border-b text-left"><th className="py-2 font-medium">Patient</th><th className="font-medium">Test</th><th className="font-medium">Result</th><th className="font-medium">Usual range</th><th className="font-medium">Collected</th><th /></tr></thead>
            <tbody className="divide-y">
              {results.map((r) => (
                <tr key={r.id}>
                  <td className="py-2"><Link href={`/patients/${r.patient.id}?tab=results`} className="font-medium text-primary hover:underline">{r.patient.firstName} {r.patient.lastName}</Link><div className="hint">{r.patient.mrn}</div></td>
                  <td>{r.hidden ? <span className="hint">Restricted record: open the chart to see this result</span> : r.testName}</td>
                  <td>{!r.hidden && <strong>{r.value} {r.unit}</strong>} <Pill tone={RESULT_TONE[r.interpretation]}>{r.interpretation}</Pill></td>
                  <td className="hint">{r.referenceLow ?? "–"} to {r.referenceHigh ?? "–"}</td>
                  <td>{formatDate(r.collectedAt)}</td>
                  <td className="text-right">{can(actor, "labs:acknowledge") && <ActionButton action={acknowledgeLabAction.bind(null, r.id)}>Acknowledge</ActionButton>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {unfiled.length > 0 && (
        <section className="panel space-y-3" aria-labelledby="unfiled">
          <h2 id="unfiled">Sent by a laboratory but not filed ({unfiled.length}{unfiled.length === 100 ? " or more" : ""})</h2>
          <p className="hint">These results arrived from an outside laboratory and could not be put in the record: a result in words, a unit this record does not use, or a result that is not final. They are not in the chart. Read the laboratory&apos;s report, enter the result by hand if it is needed, and a physician notes here what was done.{unfiled.length === 100 ? " Only the 100 oldest are shown: more are waiting behind them." : ""}</p>
          <ul className="divide-y">
            {unfiled.map((u) => (
              <li key={u.id} className="space-y-2 py-3">
                <p><Link href={`/patients/${u.patient.id}?tab=results`} className="font-medium text-primary hover:underline">{u.patient.firstName} {u.patient.lastName}</Link> <span className="hint">{u.patient.mrn} · received {formatDate(u.receivedAt)}{u.facility ? ` from ${u.facility}` : ""}</span></p>
                {u.hidden ? <p className="hint">Restricted record: open the chart to see what is waiting.</p> : <p><strong>{u.testName}</strong>: {u.reason}</p>}
                {can(actor, "labs:acknowledge") && !u.hidden && (
                  <ActionForm action={resolveUnfiledAction.bind(null, u.id)} submit="Mark as dealt with" variant="outline" className="flex flex-wrap items-end gap-2">
                    <input name="resolution" required minLength={5} maxLength={300} aria-label={`What was done about ${u.testName} for ${u.patient.firstName} ${u.patient.lastName}`} className="field min-w-64 flex-1" placeholder="What was done: entered by hand, repeat requested, not needed" />
                  </ActionForm>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
