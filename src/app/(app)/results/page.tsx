import Link from "next/link";
import { can, requireUser } from "@/lib/auth/session";
import { formatDate } from "@/lib/utils";
import { Empty, Pill, RESULT_TONE } from "@/components/tone";
import { ActionButton } from "@/components/action-form";
import { acknowledgeLabAction } from "@/app/actions";
import { unacknowledgedResults } from "@/server/clinical";

export const metadata = { title: "Results to review" };

export default async function ResultsPage() {
  const actor = await requireUser();
  const results = await unacknowledgedResults(actor);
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
    </div>
  );
}
