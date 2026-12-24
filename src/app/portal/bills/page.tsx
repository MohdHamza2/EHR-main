import Link from "next/link";
import { requireUser } from "@/lib/auth/session";
import { invoiceBalance, invoiceNumber, rupees } from "@/lib/money";
import { formatDate } from "@/lib/utils";
import { Empty, Pill } from "@/components/tone";
import { ownInvoices } from "@/server/billing";

export const metadata = { title: "My bills" };

export default async function BillsPage() {
  const invoices = await ownInvoices(await requireUser());
  return (
    <div className="space-y-4">
      <h1>My bills</h1>
      <p className="hint">Invoices from the clinic and what has been paid. Pay at the front desk; ask there if anything looks wrong.</p>
      {invoices.length === 0 ? <div className="panel"><Empty>You have no bills.</Empty></div> : invoices.map((i) => (
        <article key={i.id} className="panel space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2>{invoiceNumber(i.seq)} · {formatDate(i.issuedAt)} <Link href={`/portal/bills/${i.id}`} className="ml-2 text-sm font-medium text-primary hover:underline">Open to print</Link></h2>
            {i.status === "PAID" ? <Pill tone="green">paid</Pill> : <Pill tone="amber">{rupees(invoiceBalance(i).owed)} to pay</Pill>}
          </div>
          <ul className="text-sm">{i.lines.map((l) => <li key={l.id} className="flex justify-between gap-3 border-b py-1"><span>{l.description}{l.quantity > 1 ? ` × ${l.quantity}` : ""}</span><span className="tabular-nums">{rupees(l.amountPaise)}</span></li>)}</ul>
          <p className="flex justify-between text-sm font-semibold"><span>Total</span><span className="tabular-nums">{rupees(i.totalPaise)}</span></p>
          {i.creditedPaise > 0 && <p className="flex justify-between text-sm"><span>Taken off by the clinic (credit note)</span><span className="tabular-nums">−{rupees(i.creditedPaise)}</span></p>}
          {i.refundedPaise > 0 && <p className="hint">Refunded to you: {rupees(i.refundedPaise)}</p>}
          {invoiceBalance(i).refundable > 0 && <p className="text-sm font-medium">The clinic owes you {rupees(invoiceBalance(i).refundable)}. Ask at the front desk.</p>}
          {i.payments.length > 0 && <p className="hint">Paid: {i.payments.map((p) => `${rupees(p.amountPaise)} on ${formatDate(p.receivedAt)}`).join(", ")}</p>}
        </article>
      ))}
    </div>
  );
}
