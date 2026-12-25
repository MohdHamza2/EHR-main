import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { BRAND } from "@/lib/brand";
import { invoiceMatch, orderNumber, rupees } from "@/lib/money";
import { formatDate } from "@/lib/utils";
import { ActionButton, ActionForm } from "@/components/action-form";
import { Callout, Empty, Pill } from "@/components/tone";
import { addOrderLineAction, closePurchaseOrderAction, paySupplierInvoiceAction, receiveOrderLineAction, recordSupplierInvoiceAction, removeOrderLineAction, removeSupplierInvoiceAction, sendPurchaseOrderAction } from "@/app/actions";
import { ORDER_STATUS, purchaseOrder } from "@/server/purchasing";

export const metadata = { title: "Purchase order" };
const isoDay = (d: Date) => d.toLocaleDateString("en-CA");

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const o = await purchaseOrder(await requireUser(), id).catch((e) => {
    if (e instanceof AppError && e.status === 404) notFound();
    throw e;
  });
  const draft = o.status === "DRAFT", sent = o.status === "SENT";
  const total = o.lines.reduce((n, l) => n + l.quantity * l.unitPricePaise, 0);
  const billable = sent || o.status === "RECEIVED", m = invoiceMatch(o.lines, o.invoices), today = isoDay(new Date());
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <Link href="/pharmacy/orders" className="no-print text-sm font-medium text-primary hover:underline">← Purchase orders</Link>
      <article className="panel space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div><p className="text-sm font-semibold text-primary">{BRAND.name}</p><h1>Purchase order {orderNumber(o.seq)}</h1></div>
          <Pill tone={sent ? "amber" : o.status === "RECEIVED" ? "green" : "slate"}>{ORDER_STATUS[o.status as keyof typeof ORDER_STATUS] ?? o.status}</Pill>
        </div>
        <p className="text-sm">To: <span className="font-medium">{o.supplier}</span></p>
        <p className="hint">{o.sentAt ? `Sent ${formatDate(o.sentAt)}` : `Started ${formatDate(o.createdAt)}`} by {o.createdByName}{o.note ? ` · ${o.note}` : ""}{o.closeReason ? ` · closed ${formatDate(o.closedAt)}: ${o.closeReason}` : ""}</p>
        {o.lines.length === 0 ? <Empty>No lines yet.</Empty> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left"><th className="py-1 pr-3">Medicine</th><th className="pr-3 text-right">Ordered</th>{!draft && <th className="pr-3 text-right">Arrived</th>}<th className="pr-3 text-right">Cost each</th>{draft && <th className="no-print" />}</tr></thead>
              <tbody className="divide-y">
                {o.lines.map((l) => (
                  <tr key={l.id}>
                    <td className="py-2 pr-3">{l.name}</td><td className="pr-3 text-right tabular-nums">{l.quantity}</td>
                    {!draft && <td className="pr-3 text-right tabular-nums">{l.receivedQuantity}</td>}
                    <td className="pr-3 text-right tabular-nums">{l.unitPricePaise ? rupees(l.unitPricePaise) : "—"}</td>
                    {draft && <td className="no-print text-right"><ActionButton action={removeOrderLineAction.bind(null, o.id, l.id)}>Remove</ActionButton></td>}
                  </tr>
                ))}
              </tbody>
              {total > 0 && <tfoot className="border-t font-semibold"><tr><td colSpan={draft ? 2 : 3} className="py-2 pr-3 text-right">Order value</td><td className="pr-3 text-right tabular-nums">{rupees(total)}</td>{draft && <td />}</tr></tfoot>}
            </table>
          </div>
        )}
      </article>

      {draft && (
        <>
          <section className="no-print panel space-y-3" aria-labelledby="add">
            <h2 id="add">Add a line</h2>
            <ActionForm action={addOrderLineAction.bind(null, o.id)} submit="Add line" variant="outline">
              <div className="grid gap-3 sm:grid-cols-4">
                <div className="sm:col-span-2"><label className="label" htmlFor="pl-name">Medicine, strength and form</label><input id="pl-name" name="name" required minLength={3} maxLength={120} className="field" placeholder="Metformin 500 mg tablet" /></div>
                <div><label className="label" htmlFor="pl-qty">Units to order</label><input id="pl-qty" name="quantity" type="number" min={1} required className="field" /></div>
                <div><label className="label" htmlFor="pl-price">Cost per unit (₹) <span className="hint">(what the supplier charges; optional)</span></label><input id="pl-price" name="unitPrice" inputMode="decimal" className="field" /></div>
              </div>
            </ActionForm>
          </section>
          <section className="no-print panel flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm">Print this page for the supplier, then mark the order as sent. After that its lines are fixed and deliveries can be received against it.</p>
            <ActionButton action={sendPurchaseOrderAction.bind(null, o.id)} variant="default">Mark as sent</ActionButton>
          </section>
        </>
      )}

      {sent && (
        <section className="no-print panel space-y-3" aria-labelledby="receive">
          <h2 id="receive">Receive a delivery</h2>
          <p className="hint">Check each pack against the order. The batch goes on the shelf as it is received.</p>
          {o.lines.filter((l) => l.receivedQuantity < l.quantity).map((l) => (
            <div key={l.id} className="rounded-md border p-3">
              <p className="mb-2 text-sm font-medium">{l.name} · {l.quantity - l.receivedQuantity} still expected</p>
              <ActionForm action={receiveOrderLineAction.bind(null, o.id, l.id)} submit="Put on the shelf" variant="outline">
                <div className="grid gap-3 sm:grid-cols-3">
                  <div><label className="label" htmlFor={`b-${l.id}`}>Batch number of {l.name}</label><input id={`b-${l.id}`} name="batchNumber" required maxLength={40} className="field" /></div>
                  <div><label className="label" htmlFor={`e-${l.id}`}>Expiry date of {l.name}</label><input id={`e-${l.id}`} name="expiresOn" type="date" required min={isoDay(new Date())} className="field" /></div>
                  <div><label className="label" htmlFor={`q-${l.id}`}>Units of {l.name} received</label><input id={`q-${l.id}`} name="quantity" type="number" min={1} max={l.quantity - l.receivedQuantity} defaultValue={l.quantity - l.receivedQuantity} required className="field" /></div>
                  <div><label className="label" htmlFor={`p-${l.id}`}>Selling price of {l.name} per unit (₹) <span className="hint">(empty keeps the shelf&apos;s)</span></label><input id={`p-${l.id}`} name="unitPrice" inputMode="decimal" className="field" /></div>
                  <div><label className="label" htmlFor={`r-${l.id}`}>Reorder {l.name} at or below <span className="hint">(empty keeps the shelf&apos;s)</span></label><input id={`r-${l.id}`} name="reorderLevel" type="number" min={0} className="field" /></div>
                </div>
              </ActionForm>
            </div>
          ))}
        </section>
      )}

      {(billable || o.invoices.length > 0) && (
        <section className="no-print panel space-y-3" aria-labelledby="bills">
          <h2 id="bills">Supplier&apos;s invoices</h2>
          <p className="text-sm">What arrived, at this order&apos;s costs: <span className="font-semibold tabular-nums">{rupees(m.expected)}</span> · billed so far: <span className="font-semibold tabular-nums">{rupees(m.billed)}</span>{" "}
            {m.unpriced > 0 ? <Pill tone="amber">{m.unpriced} line{m.unpriced === 1 ? "" : "s"} that arrived {m.unpriced === 1 ? "has" : "have"} no cost: cannot be checked</Pill>
              : o.invoices.length === 0 ? <Pill tone="slate">no invoice recorded</Pill>
              : m.difference === 0 ? <Pill tone="green">matches what arrived</Pill>
              : m.difference > 0 ? <Pill tone="red">billed {rupees(m.difference)} more than arrived</Pill>
              : <Pill tone="amber">{rupees(-m.difference)} of what arrived is not billed yet</Pill>}
          </p>
          <p className="hint">Compare like with like: if the costs on this order are before tax, enter the invoice amount before tax. Marking an invoice paid is a record; no money is sent from here.</p>
          {m.unpriced === 0 && m.difference > 0 && <Callout tone="red" title="Billed for more than arrived">Check the delivery notes before paying. An invoice on this order can be marked paid only with a note saying why.</Callout>}
          {o.invoices.length > 0 && (
            <ul className="divide-y text-sm">
              {o.invoices.map((v) => (
                <li key={v.id} className="space-y-1 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span><span className="font-medium">Invoice {v.number}</span> · {formatDate(v.invoiceDate)} · <span className="tabular-nums">{rupees(v.amountPaise)}</span>{v.note ? ` · ${v.note}` : ""} <span className="text-muted-foreground">(recorded by {v.byName})</span></span>
                    {v.paidOn ? <Pill tone="green">paid {formatDate(v.paidOn)}, {v.paidReference}</Pill> : <Pill tone="amber">not paid</Pill>}
                  </div>
                  {v.paidOn && v.paidNote && <p className="hint">Paid by {v.paidByName}: {v.paidNote}</p>}
                  {!v.paidOn && (
                    <details>
                      <summary className="cursor-pointer text-xs font-medium text-primary">Record that invoice {v.number} was paid</summary>
                      <ActionForm action={paySupplierInvoiceAction.bind(null, o.id, v.id)} submit="Record as paid" variant="outline" className="mt-2">
                        <div className="grid gap-3 sm:grid-cols-3">
                          <div><label className="label" htmlFor={`pd-${v.id}`}>Date {v.number} was paid</label><input id={`pd-${v.id}`} name="paidOn" type="date" defaultValue={today} max={today} required className="field" /></div>
                          <div><label className="label" htmlFor={`pr-${v.id}`}>Payment reference for {v.number}</label><input id={`pr-${v.id}`} name="reference" required minLength={2} maxLength={80} className="field" placeholder="Cheque, UTR or receipt number" /></div>
                          <div><label className="label" htmlFor={`pn-${v.id}`}>Note for {v.number} <span className="hint">(needed when the bill does not match)</span></label><input id={`pn-${v.id}`} name="note" maxLength={300} className="field" /></div>
                        </div>
                      </ActionForm>
                    </details>
                  )}
                  {!v.paidOn && (
                    <details>
                      <summary className="cursor-pointer text-xs font-medium text-primary">Invoice {v.number} was entered by mistake</summary>
                      <ActionForm action={removeSupplierInvoiceAction.bind(null, o.id, v.id)} submit="Remove invoice" variant="destructive" className="mt-2">
                        <div><label className="label" htmlFor={`rr-${v.id}`}>Why {v.number} is being removed</label><input id={`rr-${v.id}`} name="reason" required minLength={5} maxLength={200} className="field" /></div>
                      </ActionForm>
                    </details>
                  )}
                </li>
              ))}
            </ul>
          )}
          {billable && <ActionForm action={recordSupplierInvoiceAction.bind(null, o.id)} submit="Record invoice" variant="outline">
            <div className="grid gap-3 sm:grid-cols-4">
              <div><label className="label" htmlFor="si-number">Supplier&apos;s invoice number</label><input id="si-number" name="number" required maxLength={60} className="field" /></div>
              <div><label className="label" htmlFor="si-date">Date on the invoice</label><input id="si-date" name="invoiceDate" type="date" defaultValue={today} max={today} required className="field" /></div>
              <div><label className="label" htmlFor="si-amount">Invoice amount (₹)</label><input id="si-amount" name="amount" inputMode="decimal" required className="field" /></div>
              <div><label className="label" htmlFor="si-note">Note <span className="hint">(optional)</span></label><input id="si-note" name="note" maxLength={300} className="field" /></div>
            </div>
          </ActionForm>}
        </section>
      )}

      {(draft || sent) && (
        <details className="no-print panel">
          <summary className="cursor-pointer text-sm font-medium text-primary">{sent ? "Close this order: the rest will not arrive" : "Cancel this order"}</summary>
          <ActionForm action={closePurchaseOrderAction.bind(null, o.id)} submit={sent ? "Close order" : "Cancel order"} variant="destructive" className="mt-3">
            <div><label className="label" htmlFor="po-reason">Reason</label><input id="po-reason" name="reason" required minLength={5} maxLength={300} className="field" /></div>
          </ActionForm>
        </details>
      )}
    </div>
  );
}
