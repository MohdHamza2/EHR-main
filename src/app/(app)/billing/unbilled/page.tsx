import Link from "next/link";
import { requireUser } from "@/lib/auth/session";
import { invoiceNumber, rupees } from "@/lib/money";
import { formatDate } from "@/lib/utils";
import { ActionButton } from "@/components/action-form";
import { Empty } from "@/components/tone";
import { createInvoiceAction } from "@/app/actions";
import { unbilledPatients } from "@/server/billing";

export const metadata = { title: "Not yet billed" };
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export default async function UnbilledPage() {
  const actor = await requireUser();
  const { total, patients } = await unbilledPatients(actor);
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <header>
        <p className="text-sm"><Link href="/billing" className="font-medium text-primary hover:underline">← Billing</Link></p>
        <h1>Not yet billed</h1>
        <p className="hint">Patients who have had a visit, a test, a scan, a hospital stay, a medicine from stock or an operation in the last six months that is on no invoice, the longest waiting first. The list says how many services and what they come to at the price list, not what they were: open the bill to see them.</p>
      </header>
      <section className="panel space-y-3" aria-labelledby="owed">
        <h2 id="owed">{plural(total, "patient", "patients")}{total > patients.length ? `, the first ${patients.length} shown` : ""}</h2>
        {patients.length === 0 ? <Empty>Every finished service of the last six months is on an invoice.</Empty> : (
          <ul className="divide-y text-sm">
            {patients.map((r) => (
              <li key={r.patient.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="min-w-0 break-words">
                  <span className="font-medium">{r.patient.lastName}, {r.patient.firstName}</span> <span className="hint">· {r.patient.mrn}</span>
                  <br />
                  {plural(r.count, "service", "services")} since {formatDate(r.oldest)}
                  {r.paise > 0 && <> · <span className="tabular-nums">{rupees(r.paise)}</span> at list prices</>}
                  {r.unpriced > 0 && <> · {r.unpriced} with no price set</>}
                  {r.waiting > 0 && <> · {r.waiting} not offered yet (the bill says why)</>}
                </span>
                {r.draft
                  ? <Link href={`/billing/${r.draft.id}`} className="rounded-md border px-3 py-2 text-sm font-medium hover:bg-muted">Open draft {invoiceNumber(r.draft.seq)}</Link>
                  : <ActionButton action={createInvoiceAction.bind(null, r.patient.id)} variant="default">Start invoice</ActionButton>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
