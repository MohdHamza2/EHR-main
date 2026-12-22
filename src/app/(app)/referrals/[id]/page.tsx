import Link from "next/link";
import { notFound } from "next/navigation";
import { can, requireUser } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { BRAND } from "@/lib/brand";
import { formatDate } from "@/lib/utils";
import { ActionForm } from "@/components/action-form";
import { Pill } from "@/components/tone";
import { PrintButton } from "@/components/rate-ai";
import { closeReferralAction } from "@/app/actions";
import { getReferral } from "@/server/referrals";

export const metadata = { title: "Referral" };

export default async function ReferralPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireUser();
  const r = await getReferral(actor, id).catch((e) => {
    if (e instanceof AppError && e.status === 404) notFound();
    throw e;
  });
  const p = r.patient;
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Link href={`/patients/${p.id}?tab=care`} className="no-print text-sm font-medium text-primary hover:underline">← Chart</Link>
      <article className="panel space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1>Referral to {r.specialty}</h1>
          <span className="flex items-center gap-2">{r.urgency === "URGENT" && <Pill tone="red">urgent</Pill>}<Pill tone={r.status === "SENT" ? "amber" : r.status === "COMPLETED" ? "green" : "slate"}>{r.status === "SENT" ? "awaiting an answer" : r.status.toLowerCase()}</Pill><PrintButton /></span>
        </div>
        <p className="text-sm">{BRAND.name} · {formatDate(r.createdAt)}{r.toName ? ` · To: ${r.toName}` : ""}</p>
        <p className="text-sm"><span className="font-medium">Patient:</span> {p.firstName} {p.lastName} · MRN {p.mrn} · born {formatDate(p.dateOfBirth)} · {p.gender.toLowerCase()}</p>
        <p className="text-sm"><span className="font-medium">Question:</span> {r.reason}</p>
        <p className="whitespace-pre-wrap text-sm">{r.letter}</p>
        <p className="text-sm">{r.referredByName}</p>
        {r.aiDrafted && <p className="hint">Started from an AI draft, then reviewed and signed by {r.referredByName}.</p>}
      </article>
      {r.outcome && <section className="panel" aria-labelledby="out"><h2 id="out" className="mb-2">What the specialist advised</h2><p className="whitespace-pre-wrap text-sm">{r.outcome}</p><p className="hint mt-1">Recorded {formatDate(r.completedAt)}</p></section>}
      {r.status === "SENT" && can(actor, "referrals:write") && (
        <section className="no-print panel space-y-3" aria-labelledby="close">
          <h2 id="close">Record the answer</h2>
          <ActionForm action={closeReferralAction.bind(null, p.id, r.id)} submit="Save answer and close">
            <div><label className="label" htmlFor="outcome">What the specialist advised</label><textarea id="outcome" name="outcome" rows={4} maxLength={2000} required className="field" /></div>
          </ActionForm>
          <ActionForm action={closeReferralAction.bind(null, p.id, r.id)} submit="Cancel this referral" variant="outline"><input type="hidden" name="cancel" value="true" /></ActionForm>
        </section>
      )}
    </div>
  );
}
