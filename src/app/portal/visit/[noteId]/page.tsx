import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { VisitSheet, sheetLanguage } from "@/components/print/sheet";
import { ownVisitSheet } from "@/server/documents";
import { address } from "@/lib/bound";

export const metadata = { title: "My visit summary" };

export default async function Page({ params, searchParams }: { params: Promise<{ noteId: string }>; searchParams: Promise<{ lang?: string }> }) {
  const p = await params, lang = sheetLanguage((await address(searchParams)).lang);
  const actor = await requireUser();
  const data = await ownVisitSheet(actor, p.noteId).catch((e) => {
    if (e instanceof AppError && e.status === 404) notFound();
    throw e;
  });
  return (
    <div className="space-y-4">
      <Link href={"/portal"} className="no-print text-sm font-medium text-primary hover:underline">← Back</Link>
      <VisitSheet data={data} lang={lang} path={`/portal/visit/${p.noteId}`} />
    </div>
  );
}
