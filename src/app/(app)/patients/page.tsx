import Link from "next/link";
import { can, requireUser } from "@/lib/auth/session";
import { calculateAge, formatDate } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/tone";
import { listPatients } from "@/server/patients";
import { address } from "@/lib/bound";

export const metadata = { title: "Patients" };

export default async function PatientsPage({ searchParams }: { searchParams: Promise<{ q?: string; page?: string }> }) {
  const actor = await requireUser();
  const { q = "", page = "1" } = await address(searchParams);
  const current = Math.max(1, Number(page) || 1);
  const { patients, total, pages } = await listPatients(actor, q, current);
  const link = (p: number) => `/patients?${new URLSearchParams({ ...(q ? { q } : {}), page: String(p) })}`;

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1>Patients</h1>
        {can(actor, "patients:write") && <Button asChild><Link href="/patients/new">Register a patient</Link></Button>}
      </header>
      <form className="flex gap-2" role="search">
        <label htmlFor="q" className="sr-only">Search patients</label>
        <input id="q" name="q" defaultValue={q} placeholder="Search by name, MRN or phone number" className="field max-w-md" />
        <Button type="submit" variant="outline">Search</Button>
      </form>
      <div className="panel">
        {patients.length === 0 ? <Empty>{q ? `No patient matches “${q}”.` : "No patients have been registered yet."}</Empty> : (
          <table className="w-full text-sm">
            <thead><tr className="border-b text-left"><th className="py-2 font-medium">Name</th><th className="font-medium">MRN</th><th className="font-medium">Age / sex</th><th className="font-medium">Date of birth</th><th className="font-medium">Phone</th></tr></thead>
            <tbody className="divide-y">
              {patients.map((p) => (
                <tr key={p.id}>
                  <td className="py-2"><Link href={`/patients/${p.id}`} className="font-medium text-primary hover:underline">{p.lastName}, {p.firstName}</Link></td>
                  <td className="tabular-nums">{p.mrn}</td>
                  <td>{calculateAge(p.dateOfBirth)} · {p.gender.toLowerCase()}</td>
                  <td>{formatDate(p.dateOfBirth)}</td>
                  <td>{p.telecoms[0]?.value ?? "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <nav aria-label="Pages" className="flex items-center justify-between text-sm">
        <span className="hint">{total} patient{total === 1 ? "" : "s"}</span>
        <span className="flex gap-4">
          {current > 1 && <Link href={link(current - 1)} className="font-medium text-primary hover:underline">Previous</Link>}
          <span className="hint">Page {current} of {pages}</span>
          {current < pages && <Link href={link(current + 1)} className="font-medium text-primary hover:underline">Next</Link>}
        </span>
      </nav>
    </div>
  );
}
