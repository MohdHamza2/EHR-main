import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { PrescriptionSheet } from "@/components/chart/prescription-sheet";
import { prescriptionSheet } from "@/server/clinical";

export const metadata = { title: "Prescription" };

export default async function PrescriptionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireUser();
  const sheet = await prescriptionSheet(actor, id).catch((e) => {
    if (e instanceof AppError && e.status === 404) notFound();
    throw e;
  });
  return (
    <div className="space-y-4">
      <Link href={`/patients/${id}?tab=medications`} className="no-print text-sm font-medium text-primary hover:underline">← Back to the chart</Link>
      <PrescriptionSheet sheet={sheet} />
    </div>
  );
}
