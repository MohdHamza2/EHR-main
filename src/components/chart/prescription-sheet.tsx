import { BRAND } from "@/lib/brand";
import { calculateAge, formatDate } from "@/lib/utils";
import { PrintButton } from "@/components/rate-ai";
import type { prescriptionData } from "@/server/clinical";

/** The prescription as it goes on paper: who it is for, allergies, each medicine with how to take it, and who prescribed it. */
export function PrescriptionSheet({ sheet }: { sheet: Awaited<ReturnType<typeof prescriptionData>> }) {
  const { patient: p, medicines, allergies } = sheet;
  const prescribers = [...new Map(medicines.flatMap((m) => (m.prescriber ? [[m.prescriber.name, m.prescriber] as const] : []))).values()];
  return (
    <article className="panel print-sheet mx-auto max-w-3xl space-y-4" aria-labelledby="rx-title">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b pb-3">
        <div>
          <p className="text-lg font-semibold">{BRAND.name}</p>
          <h1 id="rx-title" className="text-base font-semibold">Prescription</h1>
        </div>
        <div className="text-right text-sm">
          <p>Printed {formatDate(sheet.printedAt, "dd MMM yyyy")}</p>
          <div className="no-print mt-1"><PrintButton /></div>
        </div>
      </header>

      <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-4">
        <div className="col-span-2"><dt className="hint">Patient</dt><dd className="font-medium">{p.firstName} {p.lastName}</dd></div>
        <div><dt className="hint">Record number</dt><dd>{p.mrn}</dd></div>
        <div><dt className="hint">Age and sex</dt><dd>{calculateAge(p.dateOfBirth)} years · {p.gender.toLowerCase()}</dd></div>
      </dl>
      <p className="text-sm"><span className="font-medium">Allergies:</span> {allergies.length ? allergies.join(", ") : "none recorded"}</p>

      {medicines.length === 0 ? <p className="text-sm">No current medicines are prescribed.</p> : (
        <ol className="list-decimal space-y-3 pl-5 text-sm">
          {medicines.map((m) => (
            <li key={m.id}>
              <p className="font-semibold">{m.medicationDisplay}</p>
              <p>{m.dosageInstruction || "As directed by the prescriber"}{m.duration ? ` · for ${m.duration}` : ""}</p>
              <p className="hint">Prescribed {formatDate(m.authoredOn, "dd MMM yyyy")}{m.prescriber ? ` by ${m.prescriber.name}` : ""}</p>
            </li>
          ))}
        </ol>
      )}

      <footer className="space-y-3 border-t pt-3 text-sm">
        {prescribers.map((d) => (
          <p key={d.name}>{d.name}{d.credentials ? `, ${d.credentials}` : ""}{d.registration ? ` · registration ${d.registration}` : ""}</p>
        ))}
        <p className="pt-6">Signature: ______________________</p>
        <p className="hint">Take medicines only as written here. In an emergency call {BRAND.emergencyNumber}. This sheet lists the medicines current on the printed date; an earlier sheet may be out of date.</p>
      </footer>
    </article>
  );
}
