import Link from "next/link";
import { requireUser } from "@/lib/auth/session";
import { formatDate } from "@/lib/utils";
import { ActionForm } from "@/components/action-form";
import { Callout, Empty, Pill } from "@/components/tone";
import { dispenseAction } from "@/app/actions";
import { dispenseQueue } from "@/server/pharmacy";

export const metadata = { title: "Pharmacy" };
const TONE = { contraindicated: "red", major: "red", moderate: "amber" } as const;

export default async function PharmacyPage() {
  const orders = await dispenseQueue(await requireUser());
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header>
        <h1>Pharmacy</h1>
        <p className="hint">Prescriptions from the last 30 days that have not been handed over, oldest first. Each is checked again here against the patient&apos;s allergies and current medicines.</p>
        <p className="mt-1"><Link href="/pharmacy/stock" className="text-sm font-medium text-primary hover:underline">Stock on the shelf</Link></p>
      </header>
      {orders.length === 0 ? <div className="panel"><Empty>Nothing waiting.</Empty></div> : orders.map((o) => (
        <article key={o.id} className="panel space-y-3">
          <div>
            <h2>{o.medicationDisplay}</h2>
            <p className="text-sm">{o.dosageInstruction}{o.duration ? ` · ${o.duration}` : ""}</p>
            <p className="hint">For {o.patient.firstName} {o.patient.lastName} · {o.patient.mrn} · born {formatDate(o.patient.dateOfBirth)} · prescribed {formatDate(o.authoredOn)}</p>
          </div>
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div><dt className="hint">Allergies</dt><dd>{o.allergies.length ? o.allergies.map((a) => <Pill key={a} tone="red" className="mr-1">{a}</Pill>) : "None recorded"}</dd></div>
            <div><dt className="hint">Other current medicines</dt><dd>{o.otherMedicines.join(", ") || "None"}</dd></div>
          </dl>
          {o.alerts.map((a) => <Callout key={a.title} tone={TONE[a.severity]} title={`${a.title} (${a.severity})`}>{a.detail} <span className="opacity-80">Source: {a.basis}.</span></Callout>)}
          {o.note && <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">Prescriber&apos;s note: {o.note}</p>}
          <ActionForm action={dispenseAction.bind(null, o.id)} submit="Record as handed over">
            <div className="grid gap-3 sm:grid-cols-3">
              <div><label className="label" htmlFor={`q-${o.id}`}>Quantity</label><input id={`q-${o.id}`} name="quantity" required maxLength={60} className="field" placeholder="30 tablets" /></div>
              <div><label className="label" htmlFor={`b-${o.id}`}>Batch number <span className="hint">(optional)</span></label><input id={`b-${o.id}`} name="batchNumber" maxLength={40} className="field" /></div>
              <div><label className="label" htmlFor={`n-${o.id}`}>Note <span className="hint">(optional)</span></label><input id={`n-${o.id}`} name="note" maxLength={300} className="field" /></div>
            </div>
            {o.batches.length > 0 && (
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2"><label className="label" htmlFor={`s-${o.id}`}>Take from stock <span className="hint">(earliest expiry first)</span></label>
                  <select id={`s-${o.id}`} name="stockItemId" className="field" defaultValue={o.batches[0].id}>
                    {o.batches.map((s) => <option key={s.id} value={s.id}>{s.name} · batch {s.batchNumber} · expires {formatDate(s.expiresOn)} · {s.quantity} left</option>)}
                    <option value="">Not from tracked stock</option>
                  </select>
                </div>
                <div><label className="label" htmlFor={`u-${o.id}`}>Units taken</label><input id={`u-${o.id}`} name="units" type="number" min={1} className="field" placeholder="30" /></div>
              </div>
            )}
            {o.alerts.some((a) => a.severity !== "moderate") && (
              <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="reviewed" className="mt-1" /> I have reviewed the alerts above and it is appropriate to hand this medicine over.</label>
            )}
          </ActionForm>
        </article>
      ))}
    </div>
  );
}
