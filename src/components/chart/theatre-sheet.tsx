// The count sheet and the implants of one operation. Shown on the theatre list (with the forms) and on the chart (to read).
import { ActionForm } from "@/components/action-form";
import { UdiScan } from "@/components/chart/udi-scan";
import { Callout, Pill } from "@/components/tone";
import { recordCountAction, recordImplantAction, voidCountAction, voidImplantAction } from "@/app/actions";
import { COUNT_ITEMS, COUNT_KINDS, countWords, dateOnly, type CountItem, type CountKind, type countState } from "@/lib/theatre";
import { formatDate, formatDateTime, formatTime } from "@/lib/utils";

type Struck = { voidedAt: Date | null; voidedByName: string | null; voidReason: string | null };
type Count = Struck & { id: string; kind: string; swabs: number; sharps: number; instruments: number; withName: string; note: string | null; byName: string; at: Date };
type Implant = Struck & { id: string; description: string; manufacturer: string; deviceId: string | null; lot: string; serial: string | null; expiresOn: Date | null; site: string | null; byName: string; at: Date; expired: boolean };
type Sheet = { id: string; canCount: boolean; canImplant: boolean; count: ReturnType<typeof countState>; counts: Count[]; implants: Implant[] };

const ITEMS = Object.keys(COUNT_ITEMS) as CountItem[];
const tally = (t: Record<CountItem, number>) => ITEMS.map((k) => `${t[k]} ${COUNT_ITEMS[k][t[k] === 1 ? 0 : 1]}`).join(", ");
const summary = "cursor-pointer text-sm font-medium text-primary";

/** One line that says where the counts stand. Nothing when nothing was counted. */
export function CountPill({ count }: { count: Sheet["count"] }) {
  if (count.state === "NONE") return null;
  if (count.state === "AGREES") return <Pill tone="green">counts agree</Pill>;
  if (count.state === "OPEN") return <Pill tone="amber">closing count owed</Pill>;
  return <Pill tone="red">count does not agree: {countWords(count.differences)}</Pill>;
}

export function CountSheet({ op, who, manage }: { op: Sheet; who: string; manage: boolean }) {
  const forms = manage && op.canCount;
  if (!op.counts.length && !forms) return null;
  const begun = op.counts.some((c) => c.kind === "FIRST" && !c.voidedAt);
  const kinds: CountKind[] = begun ? ["CLOSING", "ADDED"] : ["FIRST"];
  return (
    <div className="space-y-2 rounded-md border p-3" role="group" aria-label={`Count sheet, ${who}`}>
      <p className="text-sm font-medium">Count sheet <CountPill count={op.count} /></p>
      {op.count.state === "DIFFERS" && <Callout tone="red" title={`The closing count does not agree: ${countWords(op.count.differences)}`}>Tell the surgeon. Count again and write the new closing count down, or sign out saying what was done.</Callout>}
      {op.counts.length > 0 && (
        <ul className="space-y-1 text-sm">
          {/* no patient name inside these items: the group is labelled with it, and the list row above is found by it */}
          {op.counts.map((c) => (
            <li key={c.id} className="break-words">
              <span className={c.voidedAt ? "text-muted-foreground line-through" : undefined}><span className="font-medium">{COUNT_KINDS[c.kind as CountKind] ?? c.kind}:</span> {tally(c)}</span>
              <span className="hint"> · {formatTime(c.at)} by {c.byName} with {c.withName}{c.note ? ` · ${c.note}` : ""}{c.voidedAt ? ` · struck out by ${c.voidedByName}: ${c.voidReason}` : ""}</span>
              {forms && !c.voidedAt && (
                <details className="no-print">
                  <summary className={summary}>Strike out<span className="sr-only"> the count of {formatTime(c.at)}</span></summary>
                  <ActionForm action={voidCountAction.bind(null, c.id)} submit="Strike out this count" variant="outline" className="mt-2 flex flex-wrap items-end gap-2 space-y-0">
                    <div className="min-w-0 flex-1"><label className="label" htmlFor={`cv-${c.id}`}>Why it is wrong</label><input id={`cv-${c.id}`} name="reason" required minLength={5} maxLength={300} className="field" /></div>
                  </ActionForm>
                </details>
              )}
            </li>
          ))}
        </ul>
      )}
      {op.count.expected && <p className="hint">Expected at closing: {tally(op.count.expected)}.</p>}
      {forms && (
        // keyed by what can be entered next: after the first count the form offers the closing count
        <ActionForm key={kinds[0]} action={recordCountAction.bind(null, op.id)} submit="Write down this count" variant="outline" className="no-print space-y-2">
          <div className="flex flex-wrap items-end gap-2">
            <div><label className="label" htmlFor={`ck-${op.id}`}>Which count</label><select id={`ck-${op.id}`} name="kind" className="field" defaultValue={kinds[0]}>{kinds.map((k) => <option key={k} value={k}>{COUNT_KINDS[k]}</option>)}</select></div>
            {ITEMS.map((k) => <div key={k}><label className="label capitalize" htmlFor={`c-${k}-${op.id}`}>{COUNT_ITEMS[k][1]}</label><input id={`c-${k}-${op.id}`} name={k} type="number" min={0} max={999} step={1} inputMode="numeric" required className="field w-24" /></div>)}
            <div className="min-w-0 flex-1"><label className="label" htmlFor={`cw-${op.id}`}>Counted with</label><input id={`cw-${op.id}`} name="withName" required minLength={2} maxLength={80} className="field" /></div>
          </div>
          {begun && <div><label className="label" htmlFor={`cn-${op.id}`}>If a closing count does not agree: what was done about it</label><input id={`cn-${op.id}`} name="note" maxLength={500} className="field" /></div>}
          <p className="hint">{begun ? "For things added, enter only what was added. For the closing count, enter everything counted." : op.count.state === "OPEN" ? "The first count was struck out. Enter it again as it was before the first cut, then the closing count." : "Two people count aloud together. Operations that need no count are signed out without one."}</p>
        </ActionForm>
      )}
    </div>
  );
}

export function ImplantList({ op, who, manage }: { op: Sheet; who: string; manage: boolean }) {
  const forms = manage && op.canImplant;
  if (!op.implants.length && !forms) return null;
  return (
    <div className="space-y-2 rounded-md border p-3" role="group" aria-label={`Implants, ${who}`}>
      <p className="text-sm font-medium">Implants</p>
      {op.implants.length === 0 ? <p className="hint">None recorded.</p> : (
        <ul className="space-y-1 text-sm">
          {op.implants.map((m) => (
            <li key={m.id} className="break-words">
              <span className={m.voidedAt ? "text-muted-foreground line-through" : undefined}><span className="font-medium">{m.description}</span>{m.site ? ` (${m.site})` : ""} · {m.manufacturer} · lot {m.lot}{m.serial ? ` · serial ${m.serial}` : ""}{m.deviceId ? ` · device identifier ${m.deviceId}` : ""}{m.expiresOn ? ` · expiry ${formatDate(dateOnly(m.expiresOn))}` : ""}</span>
              {m.expired && !m.voidedAt && <> <Pill tone="red">past its expiry date when placed</Pill></>}
              <span className="hint"> · recorded {formatDateTime(m.at)} by {m.byName}{m.voidedAt ? ` · withdrawn by ${m.voidedByName}: ${m.voidReason}` : ""}</span>
              {manage && !m.voidedAt && (
                <details className="no-print">
                  <summary className={summary}>Withdraw<span className="sr-only"> {m.description}, lot {m.lot}</span></summary>
                  <ActionForm action={voidImplantAction.bind(null, m.id)} submit="Withdraw this implant" variant="outline" className="mt-2 flex flex-wrap items-end gap-2 space-y-0">
                    <div className="min-w-0 flex-1"><label className="label" htmlFor={`iv-${m.id}`}>Why it was entered in error</label><input id={`iv-${m.id}`} name="reason" required minLength={5} maxLength={300} className="field" /></div>
                  </ActionForm>
                </details>
              )}
            </li>
          ))}
        </ul>
      )}
      {forms && (
        <details className="no-print">
          <summary className={summary}>Record an implant of {who}</summary>
          <ActionForm action={recordImplantAction.bind(null, op.id)} submit="Record implant" variant="outline" className="mt-2 space-y-2">
            <UdiScan id={`ib-${op.id}`} />
            <div className="grid gap-2 sm:grid-cols-2">
              <div><label className="label" htmlFor={`id-${op.id}`}>What it is</label><input id={`id-${op.id}`} name="description" required minLength={3} maxLength={200} className="field" placeholder="Polypropylene mesh 15 × 10 cm" /></div>
              <div><label className="label" htmlFor={`im-${op.id}`}>Maker</label><input id={`im-${op.id}`} name="manufacturer" required minLength={2} maxLength={120} className="field" /></div>
              <div><label className="label" htmlFor={`il-${op.id}`}>Lot or batch number</label><input id={`il-${op.id}`} name="lot" required maxLength={80} className="field" /></div>
              <div><label className="label" htmlFor={`is-${op.id}`}>Serial number (if it has one)</label><input id={`is-${op.id}`} name="serial" maxLength={80} className="field" /></div>
              <div><label className="label" htmlFor={`ie-${op.id}`}>Expiry date (if printed)</label><input id={`ie-${op.id}`} name="expiresOn" type="date" className="field" /></div>
              <div><label className="label" htmlFor={`ig-${op.id}`}>Device identifier (the 14 digits after (01), if the label has them)</label><input id={`ig-${op.id}`} name="deviceId" inputMode="numeric" pattern="\d{14}" maxLength={80} className="field" /></div>
              <div><label className="label" htmlFor={`ip-${op.id}`}>Where it was placed</label><input id={`ip-${op.id}`} name="site" maxLength={120} className="field" /></div>
            </div>
            <p className="hint">Scan the pack into the barcode box, or copy these from its sticker. Enter does not save here: press Record implant. A recall is traced by the maker, the lot and the serial number; the barcode does not say what the implant is or who made it.</p>
          </ActionForm>
        </details>
      )}
    </div>
  );
}
