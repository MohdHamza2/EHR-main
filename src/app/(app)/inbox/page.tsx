import Link from "next/link";
import { requireUser } from "@/lib/auth/session";
import { formatDateTime, truncate } from "@/lib/utils";
import { Empty, Pill, PRIORITY_TONE } from "@/components/tone";
import { inbox } from "@/server/messages";
import { NOT_SHOWN } from "@/server/access";
import { address } from "@/lib/bound";

export const metadata = { title: "Inbox" };

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  const actor = await requireUser();
  const closed = (await address(searchParams)).show === "closed";
  const threads = await inbox(actor, closed ? "CLOSED" : "OPEN");
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <header className="flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <h1>Patient messages</h1>
          <p className="hint">Sorted by clinical urgency, then by how long the patient has been waiting.</p>
        </div>
        <Link href={closed ? "/inbox" : "/inbox?show=closed"} className="text-sm font-medium text-primary hover:underline">{closed ? "Show open" : "Show closed"}</Link>
      </header>
      <div className="panel">
        {threads.length === 0 ? <Empty>{closed ? "No closed conversations." : "The inbox is empty."}</Empty> : (
          <ul className="divide-y">
            {threads.map((t) => (
              <li key={t.id} className="flex items-start justify-between gap-3 py-3">
                <div className="min-w-0">
                  <Link href={t.hidden ? `/patients/${t.patient.id}` : `/inbox/${t.id}`} className="font-medium text-primary hover:underline">{t.patient.firstName} {t.patient.lastName}{t.hidden ? "" : `: ${t.subject}`}</Link>
                  {t._count.messages > 0 && <Pill tone="blue" className="ml-2">{t._count.messages} new</Pill>}
                  {t.hidden ? <p className="text-sm">{t.priority === "EMERGENCY" ? "Possible emergency: open the chart now and phone the patient. " : ""}{NOT_SHOWN}, then come back to this message.</p> : <p className="truncate text-sm">{truncate(t.messages[0]?.body ?? "", 140)}</p>}
                  <p className="hint text-xs">{t.hidden || !t.triageReason ? "" : `${t.triageReason} · `}{formatDateTime(t.updatedAt)}</p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1"><Pill tone={PRIORITY_TONE[t.priority]}>{t.priority.toLowerCase()}</Pill>{!t.hidden && <Pill>{t.category.toLowerCase()}</Pill>}</div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
