import Link from "next/link";
import { requireUser } from "@/lib/auth/session";
import { formatDate } from "@/lib/utils";
import { dateOnly } from "@/lib/theatre";
import { Empty, Pill } from "@/components/tone";
import { Button } from "@/components/ui/button";
import { implantRegister } from "@/server/theatre";
import { address } from "@/lib/bound";

export const metadata = { title: "Implant register" };
const link = "font-medium text-primary hover:underline";

export default async function ImplantRegisterPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const actor = await requireUser();
  const { q, rows, more, archived } = await implantRegister(actor, (await address(searchParams)).q);
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <header>
        <h1>Implant register</h1>
        <p className="hint">Every implant recorded at an operation. Search by lot, serial number, device identifier, maker or kind to find who received it, for a recall or a safety notice. <Link href="/theatre" className={link}>Back to the theatre list</Link></p>
      </header>
      <form method="get" className="panel flex flex-wrap items-end gap-2" role="search">
        <div className="min-w-0 flex-1"><label className="label" htmlFor="implant-q">Lot, serial number, device identifier, maker or kind of implant</label><input id="implant-q" name="q" defaultValue={q} required minLength={2} maxLength={80} className="field" /></div>
        <Button type="submit" variant="outline">Search</Button>
      </form>
      {q.length >= 2 && (
        <section className="panel space-y-2" aria-labelledby="found">
          <h2 id="found">{rows.length}{more ? " or more" : ""} found for “{q}”</h2>
          {more && <p className="hint">The 100 most recent are shown. Narrow the search to see the rest.</p>}
          {archived > 0 && <p className="hint">{archived} more in archived patient records {archived === 1 ? "matches" : "match"} and {archived === 1 ? "is" : "are"} not listed. For a recall, have the archived records looked at too.</p>}
          <p className="hint">A record you cannot open without a reason is found only by its whole lot or serial number, and shows who and when, not what.</p>
          {rows.length === 0 ? <Empty>No implant on record matches. Implants withdrawn as entered in error are not listed.</Empty> : (
            <ul className="divide-y text-sm">
              {rows.map((m) => (
                <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className="min-w-0 break-words">
                    <span className="font-medium">{m.patient.firstName} {m.patient.lastName}</span> <span className="hint">· {m.patient.mrn}</span> · {formatDate(m.start)} · {m.description}{m.site ? ` (${m.site})` : ""} · {m.manufacturer} · lot {m.lot}{m.serial ? ` · serial ${m.serial}` : ""}{m.deviceId ? ` · device identifier ${m.deviceId}` : ""}{m.expiresOn ? ` · expiry ${formatDate(dateOnly(m.expiresOn))}` : ""}
                    {m.expired && <> <Pill tone="red">past its expiry date when placed</Pill></>}
                  </span>
                  <Link href={m.closed ? `/patients/${m.patientId}` : `/patients/${m.patientId}?tab=care#ops`} className={link}>{m.closed ? "Open chart, with a reason" : "Open chart"}<span className="sr-only">, {m.patient.firstName} {m.patient.lastName}</span></Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
