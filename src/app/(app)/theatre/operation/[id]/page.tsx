import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { OperationSheet } from "@/components/print/operation-sheet";
import { operationSheet } from "@/server/theatre";

export const metadata = { title: "Operation note" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const op = await operationSheet(await requireUser(), id).catch((e) => {
    if (e instanceof AppError && (e.status === 404 || e.status === 403)) notFound(); // no theatre permission: the page does not exist for this person
    throw e;
  });
  return (
    <div className="space-y-4">
      <Link href={`/patients/${op.patientId}?tab=care#ops`} className="no-print text-sm font-medium text-primary hover:underline">← Back to the chart</Link>
      <OperationSheet op={op} />
    </div>
  );
}
