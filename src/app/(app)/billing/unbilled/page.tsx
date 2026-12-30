import Link from "next/link";
import { requireUser } from "@/lib/auth/session";
import { invoiceNumber, rupees } from "@/lib/money";
import { formatDate } from "@/lib/utils";
import { ActionButton } from "@/components/action-form";
import { Empty } from "@/components/tone";
import { createInvoiceAction } from "@/app/actions";
import { UNBILLED_PAGE, unbilledPatients } from "@/server/billing";
import { address } from "@/lib/bound";

export const metadata = { title: "Not yet billed" };
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const link = "font-medium text-primary hover:underline";

export default async function UnbilledPage({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  const actor = await requireUser();
  const { total, from, patients, marked } = await unbilledPatients(actor, (await address(searchParams)).from);
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <header>
        <p className="text-sm"><Link href="/billing" className={link}>← Billing</Link></p>
        <h1>Not yet billed</h1>
        <p className="hint">Patients who have had a visit, a test, a scan, a hospital stay, a medicine from stock or an operation in the last six months that has not been added to a bill from that bill&apos;s &ldquo;Not yet billed&rdquo; list, the longest waiting first. The list says how many services and what they come to at the clinic&apos;s prices, not what they were: open the bill to see them.</p>
        <p className="hint">A service you billed by typing a line, or by choosing one from the price list, still shows here, because the bill does not say which service that line was for. Look at the patient&apos;s invoices, linked on each row, before charging it again. A service that is not to be charged, or was charged that way, can be marked &ldquo;not to be billed&rdquo; with the reason on the patient&apos;s bill; it then leaves this list.</p>
      </header>
      <section className="panel space-y-3" aria-labelledby="owed">
        <h2 id="owed">{total > patients.length && patients.length > 0 ? `Patients ${from + 1} to ${from + patients.length} of ${total}` : plural(total, "patient", "patients")}</h2>
        {patients.length === 0 ? <Empty>{total > 0 ? "No more patients on this list." : "No finished service of the last six months is waiting to be added to a bill."}</Empty> : (
          <ul className="divide-y text-sm">
            {patients.map((r) => (
              <li key={r.patient.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="min-w-0 break-words">
                  <span className="font-medium">{r.patient.lastName}, {r.patient.firstName}</span> <span className="hint">· {r.patient.mrn}</span>
                  <br />
                  {plural(r.count, "service", "services")}, the oldest on {formatDate(r.oldest)}
                  {r.paise > 0 && <> · <span className="tabular-nums">{rupees(r.paise)}</span> at the clinic&apos;s prices</>}
                  {r.unpriced > 0 && <> · {r.unpriced} with no price set</>}
                  {r.waiting > 0 && <> · {r.waiting} not offered yet (the bill says why)</>}
                  <br />
                  <Link href={`/billing?patient=${r.patient.id}`} className={link}>Invoices of this patient</Link>
                </span>
                {r.draft
                  ? <Link href={`/billing/${r.draft.id}`} className="rounded-md border px-3 py-2 text-sm font-medium hover:bg-muted">Open draft {invoiceNumber(r.draft.seq)}</Link>
                  : <ActionButton action={createInvoiceAction.bind(null, r.patient.id)} variant="default">Start invoice</ActionButton>}
              </li>
            ))}
          </ul>
        )}
        {(from > 0 || from + patients.length < total) && (
          <nav aria-label="More of the list" className="flex gap-4 text-sm">
            {from > 0 && <Link href={from > UNBILLED_PAGE && patients.length > 0 ? `/billing/unbilled?from=${from - UNBILLED_PAGE}` : "/billing/unbilled"} className={link}>{patients.length > 0 ? "← Earlier on the list" : "← The top of the list"}</Link>}
            {from + patients.length < total && <Link href={`/billing/unbilled?from=${from + UNBILLED_PAGE}`} className={link}>Further down the list →</Link>}
          </nav>
        )}
      </section>
      {marked.count > 0 && (
        <section className="panel space-y-3" aria-labelledby="marked">
          <h2 id="marked">Marked as not to be billed</h2>
          <p className="hint">{plural(marked.count, "service", "services")} of the last six months{marked.paise > 0 && <>, <span className="tabular-nums">{rupees(marked.paise)}</span> at today&apos;s prices,</>} that the desk decided not to bill, the newest first{marked.count > marked.recent.length ? ` (the newest ${marked.recent.length} are shown)` : ""}. To offer one for billing again, open a draft bill of that patient, or start one: it is listed there.</p>
          <ul className="divide-y text-sm">
            {marked.recent.map((m) => (
              <li key={m.id} className="py-2">
                <span className="font-medium">{m.patient.lastName}, {m.patient.firstName}</span> <span className="hint">· {m.patient.mrn}</span>
                <br />
                <span className="tabular-nums">{m.paise > 0 ? rupees(m.paise) : "No price set"}</span> · {m.reason} <span className="hint">· {m.byName}, {formatDate(m.createdAt)}</span>
                <br />
                <Link href={`/billing?patient=${m.patient.id}`} className={link}>Invoices of this patient</Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
