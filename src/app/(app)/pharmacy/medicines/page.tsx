import Link from "next/link";
import { requireUser } from "@/lib/auth/session";
import { formatDate } from "@/lib/utils";
import { ActionButton, ActionForm } from "@/components/action-form";
import { Empty, Pill } from "@/components/tone";
import { removeMedicineNameAction, saveMedicineNameAction } from "@/app/actions";
import { medicineNames } from "@/server/formulary";
import { address } from "@/lib/bound";

export const metadata = { title: "Medicine names" };

export default async function MedicineNamesPage({ searchParams }: { searchParams: Promise<{ q?: string; page?: string }> }) {
  const actor = await requireUser();
  const sp = await address(searchParams);
  const q = sp.q ?? "", page = Math.max(1, Number(sp.page) || 1);
  const { rows, total, pages } = await medicineNames(actor, q, page);
  const link = (p: number) => `/pharmacy/medicines?${new URLSearchParams({ ...(q ? { q } : {}), page: String(p) })}`;
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <header>
        <h1>Medicine names</h1>
        <p className="hint">The clinic&apos;s own list of brand and local names: what each contains and whether this clinic treats it as high-alert. A name that is neither here nor known to the built-in safety rules is handled as high-alert on the ward, and the prescriber is asked what it is. Adding it here answers that once for everyone. A medicine in a published high-alert class stays high-alert whatever is entered here.</p>
      </header>
      <section className="panel" aria-labelledby="add-name">
        <h2 id="add-name">Add or correct a name</h2>
        <ActionForm action={saveMedicineNameAction} submit="Save">
          <div className="grid gap-3 sm:grid-cols-3">
            <div><label className="label" htmlFor="mn-name">Name as written</label><input id="mn-name" name="name" required maxLength={80} className="field" placeholder="e.g. Zerodol-P" autoComplete="off" /></div>
            <div><label className="label" htmlFor="mn-generic">Active ingredient</label><input id="mn-generic" name="generic" required maxLength={120} className="field" placeholder="e.g. aceclofenac + paracetamol" autoComplete="off" /></div>
            <div className="flex items-end gap-2 pb-2"><input id="mn-ha" name="highAlert" type="checkbox" /><label htmlFor="mn-ha" className="text-sm">High-alert in this clinic</label></div>
          </div>
        </ActionForm>
      </section>
      <section className="panel space-y-3" aria-labelledby="names">
        <h2 id="names">Names on the list ({total})</h2>
        <form className="flex gap-2" role="search"><label htmlFor="q" className="sr-only">Search</label><input id="q" name="q" defaultValue={q} placeholder="Search by name or ingredient" className="field" /><button className="h-10 rounded-md border border-input bg-white px-4 text-sm font-medium hover:bg-accent">Search</button></form>
        {rows.length === 0 ? <Empty>{q ? "No name matches." : "No names yet. The built-in safety rules recognise common generic names; add the brands your prescribers write."}</Empty> : (
          <table className="w-full text-sm">
            <thead><tr className="border-b text-left"><th className="py-2 font-medium">Name</th><th className="font-medium">Active ingredient</th><th className="font-medium">Added</th><th /></tr></thead>
            <tbody className="divide-y">
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="py-2 font-medium">{r.name} {r.highAlert && <Pill tone="red">high-alert</Pill>}</td>
                  <td>{r.generic}</td>
                  <td className="hint">{r.addedByName} · {formatDate(r.addedAt)}{r.source !== "clinic" ? ` · ${r.source}` : ""}</td>
                  <td className="text-right"><ActionButton action={removeMedicineNameAction.bind(null, r.id)} confirm={`Remove ${r.name} from the list? Prescriptions written with this name will be handled as high-alert again unless the rules recognise it.`}>Remove</ActionButton></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <nav aria-label="Pages" className="flex justify-end gap-4 text-sm">{page > 1 && <Link href={link(page - 1)} className="font-medium text-primary hover:underline">Previous</Link>}<span className="hint">Page {page} of {pages}</span>{page < pages && <Link href={link(page + 1)} className="font-medium text-primary hover:underline">Next</Link>}</nav>
      </section>
    </div>
  );
}
