import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { PrescriptionSheet, sheetLanguage } from "@/components/print/sheet";
import { ownPrescription } from "@/server/portal";
import { address } from "@/lib/bound";

export const metadata = { title: "My prescription" };

export default async function Page({ params, searchParams }: { params: Promise<Record<string, never>>; searchParams: Promise<{ lang?: string }> }) {
  await params;
  const lang = sheetLanguage((await address(searchParams)).lang);
  const actor = await requireUser();
  const data = await ownPrescription(actor).catch((e) => {
    if (e instanceof AppError && e.status === 404) notFound();
    throw e;
  });
  return (
    <div className="space-y-4">
      <Link href={"/portal"} className="no-print text-sm font-medium text-primary hover:underline">← Back</Link>
      <PrescriptionSheet sheet={data} lang={lang} path="/portal/prescription" />
    </div>
  );
}
