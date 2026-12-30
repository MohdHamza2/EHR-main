import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { VisitSheet, sheetLanguage } from "@/components/print/sheet";
import { visitSheet } from "@/server/documents";
import { address } from "@/lib/bound";

export const metadata = { title: "Visit summary" };

export default async function Page({ params, searchParams }: { params: Promise<{ id: string; noteId: string }>; searchParams: Promise<{ lang?: string }> }) {
  const p = await params, lang = sheetLanguage((await address(searchParams)).lang);
  const actor = await requireUser();
  const data = await visitSheet(actor, p.id, p.noteId).catch((e) => {
    if (e instanceof AppError && e.status === 404) notFound();
    throw e;
  });
  return (
    <div className="space-y-4">
      <Link href={`/patients/${p.id}?tab=notes`} className="no-print text-sm font-medium text-primary hover:underline">← Back to the chart</Link>
      <VisitSheet data={data} lang={lang} path={`/patients/${p.id}/visit/${p.noteId}`} />
    </div>
  );
}
