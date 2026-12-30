import Link from "next/link";
import { notFound } from "next/navigation";
import { AppError } from "@/lib/errors";
import { can, requireUser } from "@/lib/auth/session";
import { invoiceBalance, invoiceNumber, rupees } from "@/lib/money";
import { cn, formatDate } from "@/lib/utils";
import { ActionButton, ActionForm } from "@/components/action-form";
import { Empty, INVOICE_LABEL as STATUS_LABEL, INVOICE_TONE as STATUS_TONE, Pill } from "@/components/tone";
import { createInvoiceAction, retirePriceAction, savePriceAction } from "@/app/actions";
import { CATEGORIES, listInvoices, priceList } from "@/server/billing";
import { listPatients } from "@/server/patients";
import { address } from "@/lib/bound";

export const metadata = { title: "Billing" };
const filter = (status: string, patient?: string) => { const s = new URLSearchParams({ ...(status ? { status } : {}), ...(patient ? { patient } : {}) }).toString(); return s ? `/billing?${s}` : "/billing"; };
const FILTERS = [["", "All"], ["DRAFT", "Drafts"], ["ISSUED", "Awaiting payment"], ["PAID", "Paid"], ["VOID", "Cancelled"]] as const;

export default async function BillingPage({ searchParams }: { searchParams: Promise<{ status?: string; q?: string; patient?: string }> }) {
  const { status = "", q = "", patient } = await address(searchParams);
  const actor = await requireUser();
  const desk = can(actor, "billing:manage"), pricing = can(actor, "billing:prices");
  const [list, prices, found] = await Promise.all([desk ? listInvoices(actor, status || undefined, patient).catch((e) => { if (e instanceof AppError && e.status === 404) notFound(); throw e; }) : null, priceList(actor), desk && q.trim() ? listPatients(actor, q) : null]);
  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header>
        <h1>Billing</h1>
        <p className="hint">{desk ? "Invoices and payments. Amounts are in rupees." : "The price list used on invoices. Your role does not see invoices."}</p>
      </header>

      {list && (
        <>
          <section className="panel space-y-3" aria-labelledby="new">
            <h2 id="new">New invoice</h2>
            <p className="text-sm"><Link href="/billing/unbilled" className="font-medium text-primary hover:underline">Patients with services not yet billed</Link></p>
            <form className="flex flex-wrap items-end gap-2">
              <div className="grow"><label className="label" htmlFor="q">Find the patient by name, record number or phone</label><input id="q" name="q" defaultValue={q} className="field" /></div>
              <button className="rounded-md border px-3 py-2 text-sm font-medium hover:bg-muted">Search</button>
            </form>
            {found && (found.patients.length === 0 ? <Empty>No patient matches.</Empty> : (
              <ul className="divide-y text-sm">
                {found.patients.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-2 py-2">
                    <span>{p.lastName}, {p.firstName} · {p.mrn} · born {formatDate(p.dateOfBirth)}</span>
                    <ActionButton action={createInvoiceAction.bind(null, p.id)} variant="default">Start invoice</ActionButton>
                  </li>
                ))}
              </ul>
            ))}
          </section>

          <section className="panel space-y-3" aria-labelledby="inv">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="inv">{list.of ? `Invoices of ${list.of.lastName}, ${list.of.firstName}` : "Invoices"}{list.of && <> <Link href="/billing" className="text-sm font-medium text-primary hover:underline">· show every patient</Link></>}</h2>
              <p className="text-sm">{list.unpaid} awaiting payment · <span className="font-semibold">{rupees(list.owedPaise)}</span> owed</p>
            </div>
            <nav aria-label="Filter invoices" className="flex gap-1 overflow-x-auto border-b">
              {FILTERS.map(([v, label]) => <Link key={v} href={filter(v, list.of?.id)} aria-current={status === v ? "page" : undefined} className={cn("shrink-0 border-b-2 px-3 py-2 text-sm font-medium", status === v ? "border-primary text-primary" : "border-transparent text-foreground/70 hover:text-foreground")}>{label}</Link>)}
            </nav>
            {list.invoices.length === 0 ? <Empty>No invoices here.</Empty> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="text-left"><th className="py-1 pr-3">Number</th><th className="pr-3">Patient</th><th className="pr-3">Date</th><th className="pr-3 text-right">Total</th><th className="pr-3 text-right">Owed</th><th>Status</th></tr></thead>
                  <tbody className="divide-y">
                    {list.invoices.map((i) => (
                      <tr key={i.id}>
                        <td className="py-2 pr-3"><Link href={`/billing/${i.id}`} className="font-medium text-primary hover:underline">{invoiceNumber(i.seq)}</Link></td>
                        <td className="pr-3">{i.patient.lastName}, {i.patient.firstName} <span className="hint">· {i.patient.mrn}</span></td>
                        <td className="pr-3">{formatDate(i.issuedAt ?? i.createdAt)}</td>
                        <td className="pr-3 text-right tabular-nums">{rupees(i.totalPaise)}</td>
                        <td className="pr-3 text-right tabular-nums">{i.status === "ISSUED" ? rupees(invoiceBalance(i).owed) : "—"}</td>
                        <td><Pill tone={STATUS_TONE[i.status]}>{STATUS_LABEL[i.status]}</Pill></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      <section className="panel space-y-3" aria-labelledby="prices">
        <h2 id="prices">Price list</h2>
        <p className="hint">Services are matched to prices by code: CONSULT for a visit, LAB-&lt;TEST&gt; or LAB for a test, IMG-&lt;XR, CT, MR, US&gt; or IMG for a study, BED-&lt;GENERAL, ICU…&gt; or BED for a day in a ward, OT-&lt;OPERATION-NAME&gt; (the name exactly as booked, in capitals, with a dash for each space or other mark) or OT for a finished operation, ANAES-&lt;GENERAL, SPINAL, REGIONAL, LOCAL, SEDATION&gt; or ANAES for its anaesthesia, IMP-&lt;the implant&apos;s 14-digit device identifier&gt; for an implant.</p>
        {prices.length === 0 ? <Empty>No prices yet.{pricing ? "" : " An administrator sets them."}</Empty> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left"><th className="py-1 pr-3">Code</th><th className="pr-3">Service</th><th className="pr-3">Type</th><th className="pr-3 text-right">Price</th><th /></tr></thead>
              <tbody className="divide-y">
                {prices.map((c) => (
                  <tr key={c.code} className={c.isActive ? "" : "opacity-60"}>
                    <td className="py-2 pr-3 font-mono text-xs">{c.code}</td><td className="pr-3">{c.name}{!c.isActive && " (retired)"}</td><td className="pr-3">{CATEGORIES[c.category as keyof typeof CATEGORIES] ?? c.category}</td>
                    <td className="pr-3 text-right tabular-nums">{rupees(c.pricePaise)}</td>
                    <td className="text-right">{pricing && c.isActive && <ActionButton action={retirePriceAction.bind(null, c.code)} confirm={`Retire ${c.name}? It stays on old invoices.`}>Retire</ActionButton>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {pricing && (
          <ActionForm action={savePriceAction} submit="Save price">
            <p className="hint">Saving a code that already exists changes its name and price from now on. Issued invoices keep the price they were issued with.</p>
            <div className="grid gap-3 sm:grid-cols-4">
              <div><label className="label" htmlFor="code">Code</label><input id="code" name="code" required maxLength={80} className="field font-mono" placeholder="LAB-HBA1C" /></div>
              <div><label className="label" htmlFor="price-name">Service</label><input id="price-name" name="name" required maxLength={100} className="field" /></div>
              <div><label className="label" htmlFor="category">Type</label><select id="category" name="category" className="field">{Object.entries(CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
              <div><label className="label" htmlFor="price">Price (₹)</label><input id="price" name="price" required inputMode="decimal" className="field" placeholder="250.00" /></div>
            </div>
          </ActionForm>
        )}
      </section>
    </div>
  );
}
