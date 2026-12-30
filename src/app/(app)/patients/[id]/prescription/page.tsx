import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { PrescriptionSheet, sheetLanguage } from "@/components/print/sheet";
import { prescriptionSheet } from "@/server/clinical";
import { address } from "@/lib/bound";

export const metadata = { title: "Prescription" };

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ lang?: string }> }) {
  const p = await params, lang = sheetLanguage((await address(searchParams)).lang);
  const actor = await requireUser();
  const data = await prescriptionSheet(actor, p.id).catch((e) => {
    if (e instanceof AppError && e.status === 404) notFound();
    throw e;
  });
  return (
    <div className="space-y-4">
      <Link href={`/patients/${p.id}?tab=medications`} className="no-print text-sm font-medium text-primary hover:underline">← Back to the chart</Link>
      <PrescriptionSheet sheet={data} lang={lang} path={`/patients/${p.id}/prescription`} />
    </div>
  );
}
