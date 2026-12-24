import { formatDate } from "@/lib/utils";
import { REPORT_KINDS, SUSCEPTIBILITY, type Isolate, type ReportKind } from "@/lib/labReport";
import { ActionForm } from "@/components/action-form";
import { Pill } from "@/components/tone";
import { acknowledgeReportAction } from "@/app/actions";

export interface ReportView {
  id: string; kind: string; testName: string; specimen: string | null; status: string; text: string; isolates: Isolate[]; flagged: boolean;
  reportedAt: Date; performingLab: string | null; recordedByName: string; acknowledgedAt: Date | null; acknowledgedByName: string | null; acknowledgeNote: string | null;
}
const RESULT_TONE = { S: "green", I: "amber", SDD: "amber", R: "red", NS: "red" } as const;

/** One laboratory report in words, with its organisms and sensitivities as a table, and the physician's "read" step. */
export function LabReportCard({ report: r, canRead, children }: { report: ReportView; canRead: boolean; children?: React.ReactNode }) {
  return (
    <article className="space-y-2 rounded-md border p-3" aria-label={`${r.testName}, ${formatDate(r.reportedAt)}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-base font-semibold">{r.testName}</h3>
        <Pill tone="slate">{REPORT_KINDS[r.kind as ReportKind] ?? r.kind}</Pill>
        {r.status !== "FINAL" && <Pill tone="amber">{r.status === "PRELIMINARY" ? "preliminary: the final report follows" : "corrected report"}</Pill>}
        {r.flagged && <Pill tone="red">{r.isolates.length ? "organism reported" : "marked by the laboratory"}</Pill>}
      </div>
      {children}
      <p className="hint">{r.specimen ? `Specimen: ${r.specimen} · ` : ""}reported {formatDate(r.reportedAt)}{r.performingLab ? ` by ${r.performingLab}` : ""} · filed by {r.recordedByName}</p>
      <p className="whitespace-pre-wrap text-sm">{r.text}</p>
      {r.isolates.map((iso, k) => (
        <div key={k} className="overflow-x-auto">
          <table className="w-full max-w-xl text-sm">
            <caption className="py-1 text-left font-medium">{iso.organism}{iso.quantity ? <span className="hint font-normal"> · {iso.quantity}</span> : null}</caption>
            {iso.susceptibilities.length > 0 && <>
              <thead><tr className="border-b text-left"><th className="py-1 font-medium">Antibiotic</th><th className="font-medium">Laboratory&apos;s reading</th><th className="font-medium">MIC</th></tr></thead>
              <tbody className="divide-y">{iso.susceptibilities.map((s, j) => <tr key={j}><td className="py-1">{s.antibiotic}</td><td><Pill tone={RESULT_TONE[s.result]}>{s.result} · {SUSCEPTIBILITY[s.result]}</Pill></td><td className="hint">{s.mic ?? "–"}</td></tr>)}</tbody>
            </>}
          </table>
        </div>
      ))}
      {r.acknowledgedAt
        ? <p className="hint">Read by {r.acknowledgedByName} on {formatDate(r.acknowledgedAt)}{r.acknowledgeNote ? `: ${r.acknowledgeNote}` : ""}</p>
        : canRead
          ? <ActionForm action={acknowledgeReportAction.bind(null, r.id)} submit="I have read this report" variant="outline" className="flex flex-wrap items-end gap-2"><input name="note" maxLength={300} aria-label={`What was done about ${r.testName}`} className="field min-w-64 flex-1" placeholder="What was done (optional): treatment changed, no action needed, patient phoned" /></ActionForm>
          : <Pill tone="amber">waiting for a physician to read it</Pill>}
    </article>
  );
}
