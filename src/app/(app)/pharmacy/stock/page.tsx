import Link from "next/link";
import { can, requireUser } from "@/lib/auth/session";
import { rupees } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/utils";
import { ActionForm } from "@/components/action-form";
import { Callout, Empty, Pill } from "@/components/tone";
import { adjustStockAction, receiveStockAction, recordSupplierCreditAction } from "@/app/actions";
import { EXPIRY_WARNING_DAYS, stockList, supplierReturns } from "@/server/pharmacy";

export const metadata = { title: "Pharmacy stock" };
const isoDay = (d: Date) => d.toLocaleDateString("en-CA");

export default async function StockPage() {
  const actor = await requireUser();
  const items = await stockList(actor);
  const manage = can(actor, "stock:manage");
  const returns = manage ? await supplierReturns(actor) : [];
  const expired = items.filter((i) => i.expired && i.quantity > 0), soon = items.filter((i) => i.expiringSoon && i.quantity > 0), low = [...new Set(items.filter((i) => i.low).map((i) => i.name))];
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header>
        <Link href="/pharmacy" className="text-sm font-medium text-primary hover:underline">← Pharmacy</Link>
        <h1>Stock on the shelf</h1>
        <p className="hint">{manage && <><Link href="/pharmacy/orders" className="font-medium text-primary hover:underline">Purchase orders</Link> track what was asked of each supplier. </>}<Link href="/pharmacy/medicines" className="font-medium text-primary hover:underline">Medicine names</Link> is the clinic&apos;s list of brand names and what they contain. Each batch with its expiry date. Handing a prescription over from a batch lowers its count; an expired batch cannot be handed over.</p>
      </header>
      {expired.length > 0 && <Callout tone="red" title={`${expired.length} expired batch${expired.length === 1 ? "" : "es"} still on the shelf`}>Remove them and write them off below: {expired.map((i) => `${i.name} (${i.batchNumber})`).join(", ")}.</Callout>}
      {soon.length > 0 && <Callout tone="amber" title={`Expiring within ${EXPIRY_WARNING_DAYS} days`}>{soon.map((i) => `${i.name} (${i.batchNumber}, ${formatDate(i.expiresOn)})`).join(", ")}.</Callout>}
      {low.length > 0 && <Callout tone="amber" title="At or below the reorder level">{low.join(", ")}.</Callout>}

      <section className="panel space-y-3" aria-labelledby="shelf">
        <h2 id="shelf">Batches</h2>
        {items.length === 0 ? <Empty>Nothing has been put on the shelf yet.</Empty> : (
          <ul className="divide-y text-sm">
            {items.map((i) => (
              <li key={i.id} className="space-y-2 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span><span className="font-medium">{i.name}</span> · batch {i.batchNumber} · expires {formatDate(i.expiresOn)}{i.unitPricePaise ? ` · ${rupees(i.unitPricePaise)} each` : ""}{i.supplier ? ` · ${i.supplier}` : ""}</span>
                  <span className="flex items-center gap-1"><span className="font-semibold tabular-nums">{i.quantity}</span> left{i.expired && <Pill tone="red">expired</Pill>}{i.expiringSoon && <Pill tone="amber">expiring soon</Pill>}{i.low && <Pill tone="amber">reorder</Pill>}</span>
                </div>
                {manage && (
                  <details>
                    <summary className="cursor-pointer text-xs font-medium text-primary">Correct the count, write off or return to the supplier</summary>
                    <ActionForm action={adjustStockAction.bind(null, i.id)} submit="Update count" variant="outline" className="mt-2">
                      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                        <div><label className="label" htmlFor={`c-${i.id}`}>Change <span className="hint">(for example -10 or 5)</span></label><input id={`c-${i.id}`} name="change" type="number" required className="field" /></div>
                        <div><label className="label" htmlFor={`r-${i.id}`}>Why</label><select id={`r-${i.id}`} name="reason" className="field"><option value="ADJUSTED">Stock-take correction or damage</option><option value="EXPIRED">Expired, removed from the shelf</option><option value="RETURNED">Returned to the supplier</option></select></div>
                        <div><label className="label" htmlFor={`n-${i.id}`}>Note</label><input id={`n-${i.id}`} name="note" required minLength={3} maxLength={200} className="field" /></div>
                        <div><label className="label" htmlFor={`t-${i.id}`}>Returned to <span className="hint">(for a return only)</span></label><input id={`t-${i.id}`} name="returnedTo" defaultValue={i.supplier ?? ""} maxLength={120} className="field" /></div>
                      </div>
                    </ActionForm>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {returns.length > 0 && (
        <section className="panel space-y-3" aria-labelledby="returns">
          <h2 id="returns">Returned to suppliers</h2>
          <p className="hint">Every return still waiting for a credit note and the latest 50 credited, newest first. Record the supplier&apos;s credit note against a return when it arrives.</p>
          <ul className="divide-y divide-border text-sm">
            {returns.map((r) => (
              <li key={r.id} className="space-y-1 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>{-r.change} × <span className="font-medium">{r.stockItem.name}</span> · batch {r.stockItem.batchNumber}{r.returnedTo ? ` · to ${r.returnedTo}` : ""} · {r.note} <span className="text-muted-foreground">({r.byName}, {formatDateTime(r.at)})</span></span>
                  {r.credit ? <Pill tone="green">credit {r.credit.number}: {rupees(r.credit.amountPaise)}, {formatDate(r.credit.receivedOn)}</Pill> : <Pill tone="amber">credit awaited</Pill>}
                </div>
                {!r.credit && (
                  <details>
                    <summary className="cursor-pointer text-xs font-medium text-primary">Record the supplier&apos;s credit note</summary>
                    <ActionForm action={recordSupplierCreditAction.bind(null, r.id)} submit="Record credit note" variant="outline" className="mt-2">
                      <div className="grid gap-3 sm:grid-cols-3">
                        <div><label className="label" htmlFor={`cn-${r.id}`}>Credit note number</label><input id={`cn-${r.id}`} name="number" required maxLength={60} className="field" /></div>
                        <div><label className="label" htmlFor={`ca-${r.id}`}>Amount credited (₹)</label><input id={`ca-${r.id}`} name="amount" inputMode="decimal" required className="field" /></div>
                        <div><label className="label" htmlFor={`cd-${r.id}`}>Date on the credit note</label><input id={`cd-${r.id}`} name="receivedOn" type="date" defaultValue={isoDay(new Date())} max={isoDay(new Date())} required className="field" /></div>
                      </div>
                    </ActionForm>
                  </details>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {manage && (
        <section className="panel space-y-3" aria-labelledby="receive">
          <h2 id="receive">Receive a delivery</h2>
          <ActionForm action={receiveStockAction} submit="Add to the shelf">
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="sm:col-span-2"><label className="label" htmlFor="st-name">Medicine, strength and form</label><input id="st-name" name="name" required maxLength={120} className="field" placeholder="Metformin 500 mg tablet" /></div>
              <div><label className="label" htmlFor="st-batch">Batch number</label><input id="st-batch" name="batchNumber" required maxLength={40} className="field" /></div>
              <div><label className="label" htmlFor="st-exp">Expiry date</label><input id="st-exp" name="expiresOn" type="date" required min={isoDay(new Date())} className="field" /></div>
              <div><label className="label" htmlFor="st-qty">Units received</label><input id="st-qty" name="quantity" type="number" min={1} required className="field" /></div>
              <div><label className="label" htmlFor="st-reorder">Reorder when at or below</label><input id="st-reorder" name="reorderLevel" type="number" min={0} defaultValue={0} className="field" /></div>
              <div><label className="label" htmlFor="st-price">Price per unit (₹) <span className="hint">(optional)</span></label><input id="st-price" name="unitPrice" inputMode="decimal" className="field" /></div>
              <div className="sm:col-span-2"><label className="label" htmlFor="st-sup">Supplier <span className="hint">(optional)</span></label><input id="st-sup" name="supplier" maxLength={120} className="field" /></div>
            </div>
          </ActionForm>
        </section>
      )}
    </div>
  );
}
