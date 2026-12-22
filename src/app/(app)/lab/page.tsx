import { requireUser } from "@/lib/auth/session";
import { findLabTest } from "@/lib/clinical/catalog";
import { formatDate, formatDateTime } from "@/lib/utils";
import { ActionButton, ActionForm } from "@/components/action-form";
import { Empty, Pill } from "@/components/tone";
import { enterLabResultsAction, importHl7Action, markCollectedAction } from "@/app/actions";
import { labQueue } from "@/server/lab";

export const metadata = { title: "Laboratory" };

export default async function LabPage() {
  const orders = await labQueue(await requireUser());
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header>
        <h1>Laboratory</h1>
        <p className="hint">Open orders, urgent first. Check the name and date of birth against the sample label before entering a value. Abnormal results go straight to the physician&apos;s review list.</p>
      </header>
      <section className="space-y-3" aria-label="Open orders">
        {orders.length === 0 ? <div className="panel"><Empty>No open orders.</Empty></div> : orders.map((o) => (
          <article key={o.id} className="panel space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2>{o.patient.firstName} {o.patient.lastName}</h2>
                <p className="hint">{o.patient.mrn} · born {formatDate(o.patient.dateOfBirth)} · {o.patient.gender.toLowerCase()}</p>
                <p className="hint">Ordered by {o.orderedByName}, {formatDateTime(o.orderedAt)}{o.reason ? ` · ${o.reason}` : ""}</p>
              </div>
              <div className="flex items-center gap-2">
                {o.priority === "URGENT" && <Pill tone="red">urgent</Pill>}
                <Pill tone={o.status === "COLLECTED" ? "blue" : "slate"}>{o.status === "COLLECTED" ? `sample collected ${formatDateTime(o.collectedAt)}` : "awaiting sample"}</Pill>
                {o.status === "ORDERED" && <ActionButton action={markCollectedAction.bind(null, o.id)}>Sample collected</ActionButton>}
              </div>
            </div>
            <p className="hint">Order number for the outside lab: <code className="font-mono text-foreground">{o.id}</code> · <a href={`/api/hl7/order/${o.id}`} download className="font-medium text-primary hover:underline">Download as an HL7 order message</a></p>
            <ActionForm action={enterLabResultsAction.bind(null, o.id)} submit="Save results">
              <div className="grid gap-3 sm:grid-cols-3">
                {o.pending.map((t) => (
                  <div key={t}>
                    <label className="label" htmlFor={`${o.id}-${t}`}>{t} <span className="hint">({findLabTest(t)?.unit})</span></label>
                    <input id={`${o.id}-${t}`} name={`value:${t}`} type="number" step="any" className="field" />
                  </div>
                ))}
              </div>
              <p className="hint">Leave a test blank if it is not ready; the order stays open until every test has a value.</p>
            </ActionForm>
          </article>
        ))}
      </section>
      <section className="panel" aria-labelledby="hl7">
        <h2 id="hl7" className="mb-1">Import results from an outside laboratory</h2>
        <p className="hint mb-3">Paste one HL7 version 2 result message (ORU^R01). It is filed only when the record number and the date of birth both match a patient, and a message is never imported twice. A result reported in a different unit from this record is refused, never converted: convert it and enter it by hand.</p>
        <ActionForm action={importHl7Action} submit="Import results">
          <label className="label" htmlFor="message">HL7 message</label>
          <textarea id="message" name="message" rows={7} required className="field font-mono text-xs" spellCheck={false} placeholder="MSH|^~\&|..." />
        </ActionForm>
      </section>
    </div>
  );
}
