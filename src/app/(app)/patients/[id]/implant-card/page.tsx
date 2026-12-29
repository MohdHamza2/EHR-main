import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { ImplantCard } from "@/components/print/implant-card";
import { implantCard } from "@/server/theatre";

export const metadata = { title: "Implant card" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const card = await implantCard(await requireUser(), id).catch((e) => {
    if (e instanceof AppError && (e.status === 404 || e.status === 403)) notFound(); // no theatre permission: the page does not exist for this person
    throw e;
  });
  return (
    <div className="space-y-4">
      <Link href={`/patients/${card.patientId}?tab=care#ops`} className="no-print text-sm font-medium text-primary hover:underline">← Back to the chart</Link>
      <ImplantCard card={card} />
    </div>
  );
}
