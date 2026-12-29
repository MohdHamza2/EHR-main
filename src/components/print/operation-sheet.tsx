// The signed papers of one operation on a sheet to print. It is written by clinicians for clinicians (a referral, the paper record),
// so it is in English only and kept apart from the papers a patient takes home, whose every heading has a second language.
import { formatDate } from "@/lib/utils";
import { ANAESTHESIA, asaLabel, COUNT_KINDS, countState, countWords, dateOnly, implantExpired, SIDES, type Anaesthesia, type CountKind, type Side } from "@/lib/theatre";
import type { operationSheet } from "@/server/theatre";
import { PrintSheet, SheetSection } from "./sheet";

const TIME = "d MMM yyyy, h:mm a";
const Added = ({ items }: { items: { id: string; byName: string; at: Date; text: string }[] }) => (items.length === 0 ? null : (
  <ul className="space-y-1">{items.map((a) => <li key={a.id} className="whitespace-pre-wrap break-words"><span className="hint">Added by {a.byName} on {formatDate(a.at, TIME)}:</span> {a.text}</li>)}</ul>
));
const Line = ({ label, children }: { label: string; children: React.ReactNode }) => <div><dt className="hint">{label}</dt><dd className="whitespace-pre-wrap break-words">{children}</dd></div>;

/** What is signed about one operation: how it ran, the operation note and the anaesthetic record. Written by clinicians for clinicians, so in English only. */
export function OperationSheet({ op }: { op: Awaited<ReturnType<typeof operationSheet>> }) {
  const n = op.opNote, r = op.anaesthetic;
  const counts = op.counts, count = countState(op.counts), implants = op.implants.filter((m) => !m.voidedAt); // struck-out counts stay on paper, marked
  return (
    <PrintSheet title={op.status === "CANCELLED" ? "Anaesthetic record (operation called off)" : "Operation note"} patient={op.patient}
      foot={<>{n && <p>Operation note signed by {n.authorName} on {formatDate(n.signedAt, TIME)}.</p>}{r && <p>Anaesthetic record signed by {r.authorName} on {formatDate(r.signedAt, TIME)}.</p>}<p className="pt-6">Signature: ______________________</p></>}>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-4">
        <div className="col-span-2"><dt className="hint">Operation</dt><dd className="break-words font-medium">{op.procedure}</dd></div>
        <div><dt className="hint">Side</dt><dd>{SIDES[op.side as Side] ?? op.side}</dd></div>
        <div><dt className="hint">Anaesthesia booked</dt><dd>{ANAESTHESIA[op.anaesthesia as Anaesthesia] ?? op.anaesthesia}</dd></div>
        <div><dt className="hint">Surgeon</dt><dd>{op.surgeonName}</dd></div>
        {op.anaesthetistName && <div><dt className="hint">Anaesthetist</dt><dd>{op.anaesthetistName}</dd></div>}
        <div><dt className="hint">Theatre</dt><dd>{op.theatre.name}</dd></div>
        <div className="col-span-2"><dt className="hint">Safety pauses</dt><dd>{[op.signInAt && `sign in ${formatDate(op.signInAt, TIME)}`, op.timeOutAt && `time out ${formatDate(op.timeOutAt, TIME)}`, op.signOutAt && `sign out ${formatDate(op.signOutAt, TIME)}`].filter(Boolean).join(" · ")}</dd></div>
        {op.status === "CANCELLED" && <div className="col-span-2 sm:col-span-4"><dt className="hint">Called off</dt><dd className="break-words">{op.cancelledAt ? `${formatDate(op.cancelledAt, TIME)}, ` : ""}by {op.cancelledByName ?? "staff"}: {op.cancelReason ?? "no reason recorded"}</dd></div>}
      </dl>
      {n ? (
        <SheetSection title="Operation note">
          <dl className="space-y-2">
            <Line label="Findings">{n.findings}</Line>
            <Line label="What was done">{n.performed}</Line>
            <Line label="Complications">{n.complications || "None recorded"}</Line>
            {n.bloodLossMl != null && <Line label="Blood loss">{n.bloodLossMl} ml</Line>}
            {n.specimens && <Line label="Specimens sent">{n.specimens}</Line>}
            {n.team && <Line label="Assistants and anaesthetist">{n.team}</Line>}
            {n.plan && <Line label="Care after the operation">{n.plan}</Line>}
          </dl>
          <Added items={n.addenda} />
        </SheetSection>
      ) : op.status === "CANCELLED" ? null : <p className="hint text-sm">The operation note is not signed yet and is not printed.</p>}
      {r ? (
        <SheetSection title="Anaesthetic record">
          <dl className="space-y-2">
            {asaLabel(r) && <Line label="Physical status">{asaLabel(r)}</Line>}
            {r.assessment && <Line label="Assessment before the operation">{r.assessment}</Line>}
            <Line label="Anaesthesia given">{ANAESTHESIA[r.technique as Anaesthesia] ?? r.technique}</Line>
            {r.airway && <Line label="Airway">{r.airway}</Line>}
            <Line label="Drugs and fluids given">{r.drugs}</Line>
            <Line label="Events and complications">{r.events || "None recorded"}</Line>
            {(r.startedAt || r.endedAt) && <Line label="Anaesthetic">{r.startedAt ? `from ${formatDate(r.startedAt, TIME)}` : ""}{r.endedAt ? ` to ${formatDate(r.endedAt, TIME)}` : ""}</Line>}
            {r.recovery && <Line label="Care in recovery">{r.recovery}</Line>}
          </dl>
          <Added items={r.addenda} />
        </SheetSection>
      ) : <p className="hint text-sm">The anaesthetic record is not signed yet and is not printed.</p>}
      {implants.length > 0 && (
        <SheetSection title="Implants">
          <ul className="space-y-1">{implants.map((m) => <li key={m.id} className="break-words"><span className="font-medium">{m.description}</span>{m.site ? ` (${m.site})` : ""} · {m.manufacturer} · lot {m.lot}{m.serial ? ` · serial ${m.serial}` : ""}{m.deviceId ? ` · device identifier ${m.deviceId}` : ""}{m.expiresOn ? ` · expiry ${formatDate(dateOnly(m.expiresOn), "d MMM yyyy")}${implantExpired(m.expiresOn, op.signInAt ?? op.start) ? " (past its expiry date when placed)" : ""}` : ""}</li>)}</ul>
        </SheetSection>
      )}
      {counts.length > 0 && (
        <SheetSection title="Counts">
          <ul className="space-y-1">{counts.map((c) => <li key={c.id} className="break-words">{COUNT_KINDS[c.kind as CountKind] ?? c.kind}: {c.swabs} swabs, {c.sharps} needles and blades, {c.instruments} instruments · {formatDate(c.at, TIME)} by {c.byName} with {c.withName}{c.note ? ` · ${c.note}` : ""}{c.voidedAt ? ` · STRUCK OUT by ${c.voidedByName}: ${c.voidReason}` : ""}</li>)}</ul>
          <p className="font-medium">{count.state === "AGREES" ? "The closing count agrees." : count.state === "DIFFERS" ? `The closing count does not agree: ${countWords(count.differences)}.` : count.state === "OPEN" ? "No closing count stands." : "All counts were struck out."}</p>
        </SheetSection>
      )}
    </PrintSheet>
  );
}
