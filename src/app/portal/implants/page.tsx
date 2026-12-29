import Link from "next/link";
import { requireUser } from "@/lib/auth/session";
import { Empty } from "@/components/tone";
import { ImplantCard } from "@/components/print/implant-card";
import { ownImplantCard } from "@/server/theatre";

export const metadata = { title: "My implant card" };

export default async function Page() {
  const card = await ownImplantCard(await requireUser());
  return (
    <div className="space-y-4">
      <Link href="/portal" className="no-print text-sm font-medium text-primary hover:underline">← Back</Link>
      {card.implants.length ? <ImplantCard card={card} /> : <section className="panel space-y-2"><h1>My implant card</h1><Empty>No implant is recorded for you at this clinic.</Empty><p className="hint">An implant appears here once the theatre team has signed the operation out. If you were given a card and it is not here, ask the clinic.</p></section>}
    </div>
  );
}
