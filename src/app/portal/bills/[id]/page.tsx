import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { BillSheet } from "@/components/print/sheet";
import { ownBillSheet } from "@/server/documents";

export const metadata = { title: "My bill" };

export default async function Page({ params, }: { params: Promise<{ id: string }> }) {
  const p = await params;
  const actor = await requireUser();
  const data = await ownBillSheet(actor, p.id).catch((e) => {
    if (e instanceof AppError && e.status === 404) notFound();
    throw e;
  });
  return (
    <div className="space-y-4">
      <Link href={"/portal/bills"} className="no-print text-sm font-medium text-primary hover:underline">← Back to my bills</Link>
      <BillSheet inv={data} />
    </div>
  );
}
