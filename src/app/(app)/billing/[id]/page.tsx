import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { BRAND } from "@/lib/brand";
import { adjustmentNumber, invoiceBalance, invoiceNumber, rupees } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/utils";
import { ActionButton, ActionForm } from "@/components/action-form";
import { Callout, Empty, INVOICE_LABEL as STATUS_LABEL, INVOICE_TONE as STATUS_TONE, Pill } from "@/components/tone";
import { addLineAction, addPricedLineAction, addSuggestedLineAction, creditInvoiceAction, issueInvoiceAction, recordPaymentAction, refundInvoiceAction, removeLineAction, unwaiveServiceAction, voidInvoiceAction, waiveServiceAction } from "@/app/actions";
import { getInvoice, METHODS, priceList } from "@/server/billing";

export const metadata = { title: "Invoice" };

export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireUser();
  const inv = await getInvoice(actor, id).catch((e) => {
    if (e instanceof AppError && e.status === 404) notFound();
    throw e;
  });
  const draft = inv.status === "DRAFT", { net, owed, refundable } = invoiceBalance(inv), final = inv.status === "ISSUED" || inv.status === "PAID";
  const prices = draft ? (await priceList(actor)).filter((c) => c.isActive) : [];
  const p = inv.patient;
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <Link href="/billing" className="no-print text-sm font-medium text-primary hover:underline">← Billing</Link>
      <article className="panel space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div><p className="text-sm font-semibold text-primary">{BRAND.name}</p><h1>Invoice {invoiceNumber(inv.seq)}</h1></div>
          <span className="flex items-center gap-2"><Pill tone={STATUS_TONE[inv.status]}>{STATUS_LABEL[inv.status]}</Pill>{!draft && <Link href={`/billing/${inv.id}/print`} className="no-print rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-muted">{inv.status === "PAID" ? "Print receipt" : "Print bill"}</Link>}</span>
        </div>
        <p className="text-sm">{p.firstName} {p.lastName} · MRN {p.mrn} · born {formatDate(p.dateOfBirth)}</p>
        <p className="hint">{inv.issuedAt ? `Issued ${formatDate(inv.issuedAt)}` : `Started ${formatDate(inv.createdAt)}`} by {inv.createdByName}{inv.status === "VOID" ? ` · cancelled ${formatDate(inv.voidedAt)}: ${inv.voidReason}` : ""}</p>
        {inv.lines.length === 0 ? <Empty>No lines yet.</Empty> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left"><th className="py-1 pr-3">Service</th><th className="pr-3 text-right">Qty</th><th className="pr-3 text-right">Each</th><th className="pr-3 text-right">Amount</th>{draft && <th className="no-print" />}</tr></thead>
              <tbody className="divide-y">
                {inv.lines.map((l) => (
                  <tr key={l.id}>
                    <td className="py-2 pr-3">{l.description}</td><td className="pr-3 text-right tabular-nums">{l.quantity}</td><td className="pr-3 text-right tabular-nums">{rupees(l.unitPaise)}</td><td className="pr-3 text-right tabular-nums">{rupees(l.amountPaise)}</td>
                    {draft && <td className="no-print text-right"><ActionButton action={removeLineAction.bind(null, inv.id, l.id)}>Remove</ActionButton></td>}
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t font-semibold">
                <tr><td colSpan={3} className="py-2 pr-3 text-right">Total</td><td className="pr-3 text-right tabular-nums">{rupees(inv.totalPaise)}</td>{draft && <td />}</tr>
                {inv.creditedPaise > 0 && <tr><td colSpan={3} className="pr-3 text-right font-normal">Credit notes</td><td className="pr-3 text-right font-normal tabular-nums">−{rupees(inv.creditedPaise)}</td></tr>}
                {!draft && <tr><td colSpan={3} className="pr-3 text-right font-normal">Paid</td><td className="pr-3 text-right font-normal tabular-nums">{rupees(inv.paidPaise)}</td></tr>}
                {inv.refundedPaise > 0 && <tr><td colSpan={3} className="pr-3 text-right font-normal">Refunded</td><td className="pr-3 text-right font-normal tabular-nums">−{rupees(inv.refundedPaise)}</td></tr>}
                {refundable > 0 && <tr><td colSpan={3} className="py-1 pr-3 text-right">To refund</td><td className="pr-3 text-right tabular-nums">{rupees(refundable)}</td></tr>}
                {inv.status === "ISSUED" && <tr><td colSpan={3} className="py-1 pr-3 text-right">Owed</td><td className="pr-3 text-right tabular-nums">{rupees(owed)}</td></tr>}
              </tfoot>
            </table>
          </div>
        )}
        {inv.withdrawn.length > 0 && <div className="no-print"><Callout tone="red" title="An implant on this bill was withdrawn from the operation's record">{inv.withdrawn.join("; ")}. {draft ? "Remove the line: the bill cannot be issued with it." : "It was billed before it was withdrawn. If no credit note has been given for it yet, give one, or cancel the invoice if nothing has been paid and nothing else is on it."}</Callout></div>}
        {inv.payments.length > 0 && (
          <div>
            <h2 className="mb-1 text-sm">Payments</h2>
            <ul className="space-y-1 text-sm">{inv.payments.map((x) => <li key={x.id}>{formatDateTime(x.receivedAt)} · {rupees(x.amountPaise)} by {METHODS[x.method as keyof typeof METHODS] ?? x.method}{x.reference ? ` (${x.reference})` : ""} · received by {x.receivedByName}</li>)}</ul>
          </div>
        )}
        {inv.adjustments.length > 0 && (
          <div>
            <h2 className="mb-1 text-sm">Credit notes and refunds</h2>
            <ul className="space-y-1 text-sm">{inv.adjustments.map((x) => <li key={x.id}>{adjustmentNumber(x.kind, x.seq)} · {formatDateTime(x.createdAt)} · {x.kind === "REFUND" ? `${rupees(x.amountPaise)} refunded by ${METHODS[x.method as keyof typeof METHODS] ?? x.method}${x.reference ? ` (${x.reference})` : ""}` : `${rupees(x.amountPaise)} credited`} · {x.reason} · {x.createdByName}</li>)}</ul>
          </div>
        )}
      </article>

      {draft && (
        <>
          {(inv.suggestions.ready.length > 0 || inv.suggestions.unpriced.length > 0 || inv.suggestions.held.length > 0) && (
            <section className="panel space-y-3" aria-labelledby="unbilled">
              <h2 id="unbilled">Not yet billed</h2>
              <p className="hint">Services this patient has had in the last six months that are on no invoice, including a finished operation, its anaesthesia and its implants. Each can be added once. One that is not to be charged (a free review visit, or one you already billed by typing a line) can be marked &ldquo;not to be billed&rdquo; with the reason, and leaves this list.</p>
              {inv.suggestions.general && <p className="hint">This record is restricted. This list, and lines added from it, say only that there was a test, a scan, a stay, a medicine, an operation, anaesthesia or an implant, not which. The price is still the right one for what was done. Lines already on the bill, and lines you type or choose from the price list, are not changed.</p>}
              <ul className="divide-y text-sm">
                {inv.suggestions.ready.map((s) => (
                  <li key={s.sourceRef} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span className="min-w-0 break-words">{s.description}{s.quantity > 1 ? ` × ${s.quantity}` : ""} · <span className="tabular-nums">{rupees(s.unitPaise * s.quantity)}</span>{s.chargeCode && s.chargeCode !== "PHARMACY" && !inv.suggestions.general && <span className="hint"> · price code {s.chargeCode}</span>}</span>
                    <ActionButton action={addSuggestedLineAction.bind(null, inv.id, s.sourceRef)}>Add</ActionButton>
                    <Waive invoiceId={inv.id} s={s} />
                  </li>
                ))}
              </ul>
              {inv.suggestions.unpriced.length > 0 && (
                <div className="space-y-1">
                  <Callout tone="amber" title="No price is set for these">Type the price to add one now, or ask an administrator to put it on the price list. Each can be added once.{inv.suggestions.general && " This record is restricted, so this page does not say which service each is: ask the patient's doctor what to charge."}</Callout>
                  <ul className="divide-y text-sm">
                    {inv.suggestions.unpriced.map((s) => (
                      <li key={s.sourceRef} className="py-2">
                        <ActionForm action={addPricedLineAction.bind(null, inv.id, s.sourceRef)} submit="Add at this price" variant="outline" className="flex flex-wrap items-end gap-2 space-y-0">
                          <span className="min-w-0 flex-1 basis-full break-words sm:basis-0">{s.description}{s.quantity > 1 ? ` × ${s.quantity}` : ""}{s.wanted && <span className="hint"> · price code {s.wanted}</span>}</span>
                          <div><label className="label" htmlFor={`p-${s.sourceRef}`}>{s.quantity > 1 ? "Price for one (₹)" : "Its price (₹)"}</label><input id={`p-${s.sourceRef}`} name="price" inputMode="decimal" required maxLength={12} className="field w-32" aria-describedby={`d-${s.sourceRef}`} /><span id={`d-${s.sourceRef}`} className="sr-only">{s.description}</span></div>
                        </ActionForm>
                        <Waive invoiceId={inv.id} s={s} />
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {inv.suggestions.held.length > 0 && <Callout tone="amber" title="Not offered yet"><ul className="list-disc space-y-1 pl-5">{inv.suggestions.held.map((h) => <li key={h} className="break-words">{h}.</li>)}</ul></Callout>}
            </section>
          )}
          {inv.suggestions.waived.length > 0 && (
            <section className="panel space-y-3" aria-labelledby="waived">
              <h2 id="waived">Marked as not to be billed</h2>
              <p className="hint">These are on no invoice, are not offered on this bill, and are not counted among the patients not yet billed; that page lists what was marked among the services of the last six months. The administrator reads each amount and reason in the audit trail.</p>
              <ul className="divide-y text-sm">
                {inv.suggestions.waived.map((w) => (
                  <li key={w.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span className="min-w-0 break-words">{w.description}{w.quantity > 1 ? ` × ${w.quantity}` : ""} · {w.reason} <span className="hint">· {w.byName}, {formatDate(w.createdAt)}</span></span>
                    <ActionButton action={unwaiveServiceAction.bind(null, inv.id, w.id)}>Offer it for billing again<span className="sr-only">: {w.description}</span></ActionButton>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section className="panel space-y-3" aria-labelledby="add">
            <h2 id="add">Add a line</h2>
            <ActionForm action={addLineAction.bind(null, inv.id)} submit="Add line" variant="outline">
              <div className="grid gap-3 sm:grid-cols-4">
                <div className="sm:col-span-3"><label className="label" htmlFor="chargeCode">From the price list</label><select id="chargeCode" name="chargeCode" className="field"><option value="">— or type a line below —</option>{prices.map((c) => <option key={c.code} value={c.code}>{c.name} · {rupees(c.pricePaise)}</option>)}</select></div>
                <div><label className="label" htmlFor="quantity">Quantity</label><input id="quantity" name="quantity" type="number" min={1} max={999} defaultValue={1} className="field" /></div>
                <div className="sm:col-span-3"><label className="label" htmlFor="description">Description <span className="hint">(when not on the list)</span></label><input id="description" name="description" maxLength={160} className="field" /></div>
                <div><label className="label" htmlFor="line-price">Price each (₹)</label><input id="line-price" name="price" inputMode="decimal" className="field" /></div>
              </div>
            </ActionForm>
          </section>
          <section className="panel flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm">Issuing makes the invoice final. Lines can no longer be changed and payments can be taken.</p>
            <ActionButton action={issueInvoiceAction.bind(null, inv.id)} variant="default" confirm={`Issue this invoice for ${rupees(inv.totalPaise)}?`}>Issue invoice</ActionButton>
          </section>
        </>
      )}

      {inv.status === "ISSUED" && (
        <section className="no-print panel space-y-3" aria-labelledby="pay">
          <h2 id="pay">Take a payment</h2>
          <ActionForm action={recordPaymentAction.bind(null, inv.id)} submit="Record payment">
            <div className="grid gap-3 sm:grid-cols-3">
              <div><label className="label" htmlFor="amount">Amount (₹)</label><input id="amount" name="amount" required inputMode="decimal" defaultValue={(owed / 100).toFixed(2)} className="field" /></div>
              <div><label className="label" htmlFor="method">Paid by</label><select id="method" name="method" className="field">{Object.entries(METHODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
              <div><label className="label" htmlFor="reference">Reference <span className="hint">(optional)</span></label><input id="reference" name="reference" maxLength={80} className="field" placeholder="UPI or card slip number" /></div>
            </div>
          </ActionForm>
        </section>
      )}

      {final && net > 0 && (
        <details className="no-print panel">
          <summary className="cursor-pointer text-sm font-medium text-primary">Write a credit note</summary>
          <p className="hint mt-2">For a service that was not given or was charged wrongly. It takes the amount off this invoice; the lines stay as issued. Up to {rupees(net)} can be credited.</p>
          <ActionForm action={creditInvoiceAction.bind(null, inv.id)} submit="Write credit note" variant="outline" className="mt-3">
            <div className="grid gap-3 sm:grid-cols-3">
              <div><label className="label" htmlFor="credit-amount">Amount to take off (₹)</label><input id="credit-amount" name="amount" required inputMode="decimal" className="field" /></div>
              <div className="sm:col-span-2"><label className="label" htmlFor="credit-reason">Reason for the credit note</label><input id="credit-reason" name="reason" required minLength={5} maxLength={300} className="field" placeholder="For example: X-ray cancelled before it was taken" /></div>
            </div>
          </ActionForm>
        </details>
      )}

      {final && refundable > 0 && (
        <section className="no-print panel space-y-3" aria-labelledby="refund">
          <h2 id="refund">Refund {rupees(refundable)}</h2>
          <p className="hint">More has been paid on this invoice than is now due. Record the refund when the money has gone back.</p>
          <ActionForm action={refundInvoiceAction.bind(null, inv.id)} submit="Record refund">
            <div className="grid gap-3 sm:grid-cols-3">
              <div><label className="label" htmlFor="refund-amount">Amount returned (₹)</label><input id="refund-amount" name="amount" required inputMode="decimal" defaultValue={(refundable / 100).toFixed(2)} className="field" /></div>
              <div><label className="label" htmlFor="refund-method">Returned by</label><select id="refund-method" name="method" className="field">{Object.entries(METHODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
              <div><label className="label" htmlFor="refund-reference">Refund reference <span className="hint">(optional)</span></label><input id="refund-reference" name="reference" maxLength={80} className="field" /></div>
              <div className="sm:col-span-3"><label className="label" htmlFor="refund-reason">Reason for the refund</label><input id="refund-reason" name="reason" required minLength={5} maxLength={300} className="field" /></div>
            </div>
          </ActionForm>
        </section>
      )}

      {(draft || inv.status === "ISSUED") && inv.paidPaise === 0 && (
        <details className="no-print panel">
          <summary className="cursor-pointer text-sm font-medium text-primary">Cancel this invoice</summary>
          <ActionForm action={voidInvoiceAction.bind(null, inv.id)} submit="Cancel invoice" variant="destructive" className="mt-3">
            <div><label className="label" htmlFor="reason">Reason</label><input id="reason" name="reason" required minLength={5} maxLength={300} className="field" /></div>
          </ActionForm>
        </details>
      )}
    </div>
  );
}

/** Under one offered service: say why it is not to be billed. Closed until asked for, so the list stays short. */
function Waive({ invoiceId, s }: { invoiceId: string; s: { sourceRef: string; description: string } }) {
  return (
    <details className="basis-full">
      <summary className="hint cursor-pointer underline">Not to be billed<span className="sr-only">: {s.description}</span></summary>
      <ActionForm action={waiveServiceAction.bind(null, invoiceId, s.sourceRef)} submit="Mark as not to be billed" variant="outline" className="mt-2 flex flex-wrap items-end gap-2 space-y-0">
        <div className="min-w-0 flex-1 basis-64"><label className="label" htmlFor={`w-${s.sourceRef}`}>Why it is not to be billed</label><input id={`w-${s.sourceRef}`} name="reason" required minLength={5} maxLength={200} className="field w-full" aria-describedby={`wd-${s.sourceRef} wh-${s.sourceRef}`} /><span id={`wd-${s.sourceRef}`} className="sr-only">{s.description}</span></div>
        <p id={`wh-${s.sourceRef}`} className="hint basis-full">Say why, not which test or treatment it was: the administrator reads this reason.</p>
      </ActionForm>
    </details>
  );
}
