import Link from "next/link";
import { requireUser } from "@/lib/auth/session";
import { PrescriptionSheet } from "@/components/chart/prescription-sheet";
import { ownPrescription } from "@/server/portal";

export const metadata = { title: "My prescription" };

export default async function OwnPrescriptionPage() {
  const sheet = await ownPrescription(await requireUser());
  return (
    <div className="space-y-4">
      <Link href="/portal" className="no-print text-sm font-medium text-primary hover:underline">← Back</Link>
      <PrescriptionSheet sheet={sheet} />
    </div>
  );
}
