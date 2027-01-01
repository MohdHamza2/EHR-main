import Link from "next/link";
import { can, requireUser } from "@/lib/auth/session";
import { cn, formatDate } from "@/lib/utils";
import { Callout, Empty, Pill, RESULT_TONE } from "@/components/tone";
import { ActionButton, ActionForm } from "@/components/action-form";
import { LabReportCard } from "@/components/chart/lab-report";
import { acknowledgeLabAction, resolveUnfiledAction } from "@/app/actions";
import { reportsToReview, unfiledResults } from "@/server/lab";
import { unacknowledgedResults } from "@/server/clinical";
import { address, wholePage } from "@/lib/bound";

export const metadata = { title: "Results to review" };
const LISTS = ["abnormal", "reports", "unfiled"] as const;
/** The warning a reason opens with, then the rest. A row written by 1.40.0 has "reported" in lower case. */
const warning = (reason: string) => reason.split(/ (?=reported as )/i);
type List = (typeof LISTS)[number];
const days = (since: Date | null) => (since ? Math.floor((Date.now() - since.getTime()) / 86_400_000) : 0);

export default async function ResultsPage({ searchParams }: { searchParams: Promise<{ list?: string; page?: string }> }) {
  const actor = await requireUser();
  const sp = await address(searchParams);
  const list: List = LISTS.includes(sp.list as List) ? (sp.list as List) : "abnormal";
  const page = wholePage(sp.page);
  // Every list is counted on every visit, so a backlog in one is visible from the others
  const [results, reports, unfiled] = await Promise.all([unacknowledgedResults(actor, list === "abnormal" ? page : 1), reportsToReview(actor, list === "reports" ? page : 1), unfiledResults(actor, undefined, list === "unfiled" ? page : 1)]);
  const tabs: [List, string, number, Date | null][] = [["abnormal", "Abnormal numbers", results.total, results.oldest], ["reports", "Cultures and reports in words", reports.total, reports.oldest], ["unfiled", "Sent but not filed", unfiled.total, unfiled.oldest]];
  const pages = { abnormal: results.pages, reports: reports.pages, unfiled: unfiled.pages }[list];
  const link = (p: number) => `/results?list=${list}&page=${p}`;
  const mayAct = can(actor, "labs:acknowledge");
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <header>
        <h1>Results to review</h1>
        <p className="hint">Everything a laboratory has reported that a physician has not yet dealt with. Nothing leaves these lists until a physician acknowledges it, so none is lost between shifts. Each list shows 50 at a time, oldest first; a result that was not filed and would be critical comes before the others.</p>
      </header>
      {results.critical > 0 && <Callout tone="red" title={`${results.critical} critical result${results.critical === 1 ? "" : "s"} not yet acknowledged`}>They are at the top of “Abnormal numbers”.</Callout>}
      {unfiled.urgent > 0 && <Callout tone="red" title={`${unfiled.urgent} result${unfiled.urgent === 1 ? "" : "s"} a laboratory sent would be critical and ${unfiled.urgent === 1 ? "is" : "are"} not in the record`}>Nothing in the message confirmed which test and sample {unfiled.urgent === 1 ? "it is, so it was" : "they are, so they were"} not filed. <Link href="/results?list=unfiled" className="underline">At the top of “Sent but not filed”</Link>.</Callout>}
      <nav aria-label="Lists" className="flex flex-wrap gap-1 border-b">
        {tabs.map(([key, label, total, oldest]) => (
          <Link key={key} href={`/results?list=${key}`} aria-current={list === key ? "page" : undefined} className={cn("border-b-2 px-3 py-2 text-sm font-medium", list === key ? "border-primary text-primary" : "border-transparent text-foreground/70 hover:text-foreground")}>
            {label} <span className="tabular-nums">({total})</span>{total > 0 && days(oldest) > 0 && <span className="hint"> · oldest {days(oldest)} day{days(oldest) === 1 ? "" : "s"}</span>}
          </Link>
        ))}
      </nav>

      {list === "abnormal" && (
        <div className="panel">
          <p className="hint mb-2">Critical first, then oldest.</p>
          {results.rows.length === 0 ? <Empty>Every abnormal result has been acknowledged.</Empty> : (
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left"><th className="py-2 font-medium">Patient</th><th className="font-medium">Test</th><th className="font-medium">Result</th><th className="font-medium">Usual range</th><th className="font-medium">Collected</th><th /></tr></thead>
              <tbody className="divide-y">
                {results.rows.map((r) => (
                  <tr key={r.id}>
                    <td className="py-2"><Link href={`/patients/${r.patient.id}?tab=results`} className="font-medium text-primary hover:underline">{r.patient.firstName} {r.patient.lastName}</Link><div className="hint">{r.patient.mrn}</div></td>
                    <td>{r.hidden ? <span className="hint">Not shown: open the chart first, with a reason</span> : r.testName}</td>
                    <td>{!r.hidden && <strong>{r.value} {r.unit}</strong>} <Pill tone={RESULT_TONE[r.interpretation]}>{r.interpretation}</Pill></td>
                    <td className="hint">{r.referenceLow ?? "–"} to {r.referenceHigh ?? "–"}</td>
                    <td>{formatDate(r.collectedAt)}</td>
                    <td className="text-right">{mayAct && <ActionButton action={acknowledgeLabAction.bind(null, r.id)}>Acknowledge</ActionButton>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {list === "reports" && (
        <section className="panel space-y-3" aria-labelledby="reports">
          <h2 id="reports">Cultures, microscopy and reports in words</h2>
          <p className="hint">Filed in the chart exactly as the laboratory reported them. The system does not read a report or decide whether it is urgent: reports that name an organism, or that the laboratory marked, come first, then oldest.</p>
          {reports.rows.length === 0 ? <Empty>Every report has been read.</Empty> : reports.rows.map((r) => (
            r.hidden
              ? <p key={r.id} className="rounded-md border p-3 text-sm"><Link href={`/patients/${r.patient.id}?tab=results`} className="font-medium text-primary hover:underline">{r.patient.firstName} {r.patient.lastName}</Link> <span className="hint">{r.patient.mrn} · Restricted record: open the chart to see this report.</span></p>
              : <LabReportCard key={r.id} report={r} canRead={mayAct}><p className="text-sm"><Link href={`/patients/${r.patient.id}?tab=results`} className="font-medium text-primary hover:underline">{r.patient.firstName} {r.patient.lastName}</Link> <span className="hint">{r.patient.mrn}</span></p></LabReportCard>
          ))}
        </section>
      )}

      {list === "unfiled" && (
        <section className="panel space-y-3" aria-labelledby="unfiled">
          <h2 id="unfiled">Sent by a laboratory but not filed ({unfiled.total})</h2>
          <p className="hint">These results arrived from an outside laboratory and could not be put in the record: a unit this record does not use, or a result that is not final. They are not in the chart. Read the laboratory&apos;s report, enter the result by hand if it matters, then record what was done so it leaves this list. Only a physician can do that.</p>
          {unfiled.rows.length === 0 ? <Empty>Nothing is waiting.</Empty> : (
            <ul className="divide-y">
              {unfiled.rows.map((u) => (
                <li key={u.id} className="space-y-2 py-3">
                  <p><Link href={`/patients/${u.patient.id}?tab=results`} className="font-medium text-primary hover:underline">{u.patient.firstName} {u.patient.lastName}</Link> <span className="hint">{u.patient.mrn} · received {formatDate(u.receivedAt)}{u.facility ? ` from ${u.facility}` : ""}</span></p>
                  {u.hidden ? <p className="hint">Not shown: open the chart first, with a reason.{u.urgent && <strong className="text-red-800"> It would be critical.</strong>}</p> : <p><strong>{u.testName}</strong>: {u.urgent ? <><strong className="text-red-800">{warning(u.reason)[0]}</strong> {warning(u.reason).slice(1).join(" ")}</> : u.reason}</p>}
                  {mayAct && !u.hidden && (
                    <ActionForm action={resolveUnfiledAction.bind(null, u.id)} submit="Mark as dealt with" variant="outline" className="flex flex-wrap items-end gap-2">
                      <input name="resolution" required minLength={5} maxLength={300} aria-label={`What was done about ${u.testName} for ${u.patient.firstName} ${u.patient.lastName}`} className="field min-w-64 flex-1" placeholder="What was done: entered by hand, repeat requested, not needed" />
                    </ActionForm>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {pages > 1 && (
        <nav aria-label="Pages" className="flex justify-end gap-4 text-sm">
          {page > 1 && <Link href={link(page - 1)} className="font-medium text-primary hover:underline">Previous</Link>}
          <span className="hint">Page {Math.min(page, pages)} of {pages}</span>
          {page < pages && <Link href={link(page + 1)} className="font-medium text-primary hover:underline">Next</Link>}
        </nav>
      )}
    </div>
  );
}
