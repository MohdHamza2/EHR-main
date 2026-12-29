import { formatDate } from "@/lib/utils";
import type { implantCard } from "@/server/theatre";
import { dateOnly } from "@/lib/theatre";
import { DAY, PrintSheet, SheetSection } from "./sheet";

const SIDE: Record<string, string> = { LEFT: ", left", RIGHT: ", right", BOTH: ", both sides" };

/** A patient's implant card, to print and carry: one box for each implant, as copied from its label in theatre. */
export function ImplantCard({ card }: { card: Awaited<ReturnType<typeof implantCard>> }) {
  return (
    <PrintSheet
      title="Implant card"
      patient={card.patient}
      foot={<>
        <p>Keep this card, and show it to any doctor, dentist or scanning unit before a scan or an operation.</p>
        <p className="font-medium">Only implants placed and recorded at this clinic are listed. Tell them about any other implant you have.</p>
        <p className="hint">It lists what the clinic copied from each implant&apos;s label. It does not say whether a scan such as MRI is safe with an implant: ask the team that placed it, or its maker. If something here is wrong or missing, tell the clinic.</p>
      </>}
    >
      <p className="text-sm"><span className="hint">Date of birth</span> {formatDate(dateOnly(card.patient.dateOfBirth), DAY)}</p>
      <SheetSection title="Implants recorded as placed">
        <ul className="space-y-3">
          {card.implants.map((m) => (
            <li key={m.id} className="break-inside-avoid space-y-2 rounded-md border p-3">
              <p className="break-words font-medium">{m.description}</p>
              <dl className="grid grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-3">
                <div><dt className="hint">Maker</dt><dd className="break-words">{m.manufacturer}</dd></div>
                <div><dt className="hint">Lot</dt><dd className="break-all">{m.lot}</dd></div>
                <div><dt className="hint">Serial number</dt><dd className="break-all">{m.serial ?? "Not recorded"}</dd></div>
                <div><dt className="hint">Where in the body</dt><dd className="break-words">{m.site ?? "Not recorded"}</dd></div>
                <div><dt className="hint">Placed on</dt><dd>{formatDate(m.placedOn, DAY)}</dd></div>
                <div><dt className="hint">Surgeon</dt><dd className="break-words">{m.surgeonName}</dd></div>
                {m.deviceId && <div><dt className="hint">Device identifier (GTIN)</dt><dd className="break-all tabular-nums">{m.deviceId}</dd></div>}
                <div className="col-span-2 sm:col-span-3"><dt className="hint">Operation</dt><dd className="break-words">{m.procedure}{SIDE[m.side] ?? ""}</dd></div>
              </dl>
            </li>
          ))}
        </ul>
      </SheetSection>
    </PrintSheet>
  );
}
