import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { DischargeSheet, sheetLanguage } from "@/components/print/sheet";
import { dischargeSheet } from "@/server/documents";
import { address } from "@/lib/bound";

export const metadata = { title: "Discharge summary" };

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ lang?: string }> }) {
  const p = await params, lang = sheetLanguage((await address(searchParams)).lang);
  const actor = await requireUser();
  const data = await dischargeSheet(actor, p.id).catch((e) => {
    if (e instanceof AppError && e.status === 404) notFound();
    throw e;
  });
  return (
    <div className="space-y-4">
      <Link href={`/wards/stay/${p.id}`} className="no-print text-sm font-medium text-primary hover:underline">← Back to the stay</Link>
      <DischargeSheet data={data} lang={lang} path={`/wards/stay/${p.id}/summary`} />
    </div>
  );
}
