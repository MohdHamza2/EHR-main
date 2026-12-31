import Link from "next/link";
import { notFound } from "next/navigation";
import { can, requireUser } from "@/lib/auth/session";
import { ActionButton } from "@/components/action-form";
import { paperHandedAction, paperMistakeAction } from "@/app/actions";
import { plannedAs } from "@/lib/theatre";
import { AppError } from "@/lib/errors";
import { PreparationSheet, sheetLanguage } from "@/components/print/sheet";
import { preparationSheet } from "@/server/theatre";
import { address } from "@/lib/bound";

export const metadata = { title: "How to prepare" };

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ lang?: string }> }) {
  const { id } = await params, lang = sheetLanguage((await address(searchParams)).lang);
  const actor = await requireUser();
  const op = await preparationSheet(actor, id).catch((e) => {
    if (e instanceof AppError && (e.status === 404 || e.status === 403)) notFound(); // no permission to hand papers over: the page does not exist for this person
    if (e instanceof AppError && e.status === 423 && !can(actor, "clinical:read")) notFound(); // a restricted record, for someone who cannot state a reason: the same answer as for no operation at all
    if (e instanceof AppError && e.status === 409) return e.message; // moved since the words were written: no paper is made, and the page says why
    throw e;
  });
  if (typeof op === "string") return (
    <div className="panel mx-auto max-w-3xl space-y-3">
      <h1 className="text-lg font-semibold">No sheet was made</h1>
      <p role="alert">{op}</p>
      {can(actor, "theatre:read") ? <Link href="/theatre" className="text-sm font-medium text-primary hover:underline">Go to the theatre list</Link> : <Link href="/patients" className="text-sm font-medium text-primary hover:underline">Go to the patients</Link>}
    </div>
  );
  return (
    <div className="space-y-4">
      <Link href={can(actor, "clinical:read") ? `/patients/${op.patientId}?tab=care#ops` : `/patients/${op.patientId}`} className="no-print text-sm font-medium text-primary hover:underline">← Back to the {can(actor, "clinical:read") ? "chart" : "patient"}</Link>
      <p className="no-print mx-auto max-w-3xl rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="note">{op.paperOut ? `${op.preparationHanded ? "The patient has an earlier sheet" : "An earlier sheet was opened and may be with the patient"}, of other words or for another time, and the chart says so. Opening this one does not clear the note on the chart: after you hand this one over, say so here.` : op.preparationHanded ? "Recorded: the patient has this sheet. Paper does not change. If this operation is moved or the instructions are changed, the chart and the theatre list will say that the patient's sheet is out of date, until someone says that the patient has the new one or was told. If it was pressed by mistake, take it back here." : "Opening this sheet does not say the patient has it. After you hand it over, say so here: if the operation is then moved or the instructions are changed, the chart and the theatre list can say plainly that the patient's paper is out of date."}</p>
      {(op.paperOut || !op.preparationHanded) && <div className="no-print mx-auto max-w-3xl"><ActionButton action={paperHandedAction.bind(null, op.patientId, op.id, op.preparationAt?.toISOString() ?? "-", plannedAs(op))} confirm={op.paperOut ? "Record that the patient now has this sheet, in place of the earlier one? This cannot be undone." : "Record that the patient has this sheet? This cannot be undone."}>The patient has this sheet</ActionButton></div>}
      {op.preparationHanded && !op.paperOut && <div className="no-print mx-auto max-w-3xl"><ActionButton action={paperMistakeAction.bind(null, op.patientId, op.id)} confirm="Record that 'The patient has this sheet' was pressed by mistake? The sheet will then read as opened, not as handed over.">Recorded by mistake</ActionButton></div>}
      <PreparationSheet op={op} lang={lang} path={`/theatre/operation/${id}/preparation`} />
    </div>
  );
}
