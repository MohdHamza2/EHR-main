import Link from "next/link";
import { requireUser } from "@/lib/auth/session";
import { orderNumber, rupees } from "@/lib/money";
import { formatDate } from "@/lib/utils";
import { ActionForm } from "@/components/action-form";
import { Callout, Empty, Pill } from "@/components/tone";
import { createPurchaseOrderAction } from "@/app/actions";
import { ORDER_STATUS, purchaseOrders, supplierAccount } from "@/server/purchasing";

export const metadata = { title: "Purchase orders" };
const TONE = { DRAFT: "slate", SENT: "amber", RECEIVED: "green", CANCELLED: "slate" } as const;

export default async function OrdersPage() {
  const actor = await requireUser();
  const [{ orders, low }, account] = await Promise.all([purchaseOrders(actor), supplierAccount(actor)]);
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header>
        <Link href="/pharmacy/stock" className="text-sm font-medium text-primary hover:underline">← Stock</Link>
        <h1>Purchase orders</h1>
        <p className="hint">What was asked of each supplier and how much has arrived. Receiving against an order puts the batch on the shelf.</p>
      </header>
      {low.length > 0 && <Callout tone="amber" title="At or below the reorder level and on no open order">{low.join(", ")}.</Callout>}
      {(account.unpaidCount > 0 || account.creditsAwaited > 0) && (
        <p className="text-sm" role="status">
          {account.unpaidCount > 0 && <>{account.unpaidCount} supplier invoice{account.unpaidCount === 1 ? "" : "s"} not yet paid: <span className="font-semibold tabular-nums">{rupees(account.unpaidPaise)}</span>. </>}
          {account.creditsAwaited > 0 && <><Link href="/pharmacy/stock#returns" className="font-medium text-primary hover:underline">{account.creditsAwaited} return{account.creditsAwaited === 1 ? "" : "s"} still waiting for the supplier&apos;s credit note</Link>.</>}
        </p>
      )}
      <section className="panel space-y-3" aria-labelledby="orders">
        <h2 id="orders">Orders</h2>
        {orders.length === 0 ? <Empty>No purchase orders yet.</Empty> : (
          <ul className="divide-y text-sm">
            {orders.map((o) => {
              const ordered = o.lines.reduce((n, l) => n + l.quantity, 0), arrived = o.lines.reduce((n, l) => n + l.receivedQuantity, 0);
              return (
                <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span><Link href={`/pharmacy/orders/${o.id}`} className="font-medium text-primary hover:underline">{orderNumber(o.seq)}</Link> · {o.supplier} · {formatDate(o.sentAt ?? o.createdAt)} · {o.lines.length} line{o.lines.length === 1 ? "" : "s"}</span>
                  <span className="flex items-center gap-2">{o.invoices.length > 0 && <Pill tone="amber">{o.invoices.length} invoice{o.invoices.length === 1 ? "" : "s"} to pay</Pill>}{o.status !== "DRAFT" && <span className="tabular-nums">{arrived} of {ordered} units arrived</span>}<Pill tone={TONE[o.status as keyof typeof TONE] ?? "slate"}>{ORDER_STATUS[o.status as keyof typeof ORDER_STATUS] ?? o.status}</Pill></span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <section className="panel space-y-3" aria-labelledby="new">
        <h2 id="new">Start an order</h2>
        <ActionForm action={createPurchaseOrderAction} submit="Start order">
          <div className="grid gap-3 sm:grid-cols-2">
            <div><label className="label" htmlFor="po-supplier">Supplier</label><input id="po-supplier" name="supplier" required minLength={2} maxLength={120} className="field" /></div>
            <div><label className="label" htmlFor="po-note">Note <span className="hint">(optional)</span></label><input id="po-note" name="note" maxLength={300} className="field" /></div>
          </div>
        </ActionForm>
      </section>
    </div>
  );
}
