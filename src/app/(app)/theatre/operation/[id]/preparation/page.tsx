import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { PreparationSheet, sheetLanguage } from "@/components/print/sheet";
import { preparationSheet } from "@/server/theatre";
import { address } from "@/lib/bound";

export const metadata = { title: "How to prepare" };

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ lang?: string }> }) {
  const { id } = await params, lang = sheetLanguage((await address(searchParams)).lang);
  const op = await preparationSheet(await requireUser(), id).catch((e) => {
    if (e instanceof AppError && (e.status === 404 || e.status === 403)) notFound(); // no theatre permission: the page does not exist for this person
    if (e instanceof AppError && e.status === 409) return e.message; // moved since the words were written: no paper is made, and the page says why
    throw e;
  });
  if (typeof op === "string") return (
    <div className="panel mx-auto max-w-3xl space-y-3">
      <h1 className="text-lg font-semibold">No sheet was made</h1>
      <p role="alert">{op}</p>
      <Link href="/theatre" className="text-sm font-medium text-primary hover:underline">Go to the theatre list</Link>
    </div>
  );
  return (
    <div className="space-y-4">
      <Link href={`/patients/${op.patientId}?tab=care#ops`} className="no-print text-sm font-medium text-primary hover:underline">← Back to the chart</Link>
      <p className="no-print mx-auto max-w-3xl rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="note">{op.paperOut ? "An earlier sheet, of other words or for another time, may still be with the patient. Opening this one does not clear that note: after you hand this over, say so on the chart." : "Paper does not change. If this operation is moved or the instructions are changed after you hand this over, the chart and the theatre list will say that a printed sheet is out of date, until someone says on the chart that the patient has the new one or was told."}</p>
      <PreparationSheet op={op} lang={lang} path={`/theatre/operation/${id}/preparation`} />
    </div>
  );
}
