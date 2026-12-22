import Link from "next/link";
import { requireUser } from "@/lib/auth/session";
import { BRAND } from "@/lib/brand";
import { formatDateTime, truncate } from "@/lib/utils";
import { Empty, Pill } from "@/components/tone";
import { PatientMessageForm } from "@/components/portal-widgets";
import { startThreadAction } from "@/app/actions";
import { ownThreads } from "@/server/messages";

export const metadata = { title: "Messages" };

export default async function PortalMessages() {
  const threads = await ownThreads(await requireUser());
  return (
    <div className="space-y-4">
      <h1>Messages</h1>
      <section className="panel space-y-2" aria-labelledby="new">
        <h2 id="new">Write to my care team</h2>
        <p className="hint">Messages are read during clinic hours. If you describe something that could be an emergency, you will be told to call {BRAND.emergencyNumber} straight away.</p>
        <PatientMessageForm action={startThreadAction} withSubject emergencyNumber={BRAND.emergencyNumber} />
      </section>
      <section className="panel" aria-labelledby="threads">
        <h2 id="threads" className="mb-2">My conversations</h2>
        {threads.length === 0 ? <Empty>No conversations yet.</Empty> : (
          <ul className="divide-y">
            {threads.map((t) => (
              <li key={t.id} className="py-2">
                <Link href={`/portal/messages/${t.id}`} className="font-medium text-primary hover:underline">{t.subject}</Link>
                {t._count.messages > 0 && <Pill tone="blue" className="ml-2">{t._count.messages} new</Pill>}
                {t.status === "CLOSED" && <Pill className="ml-2">closed</Pill>}
                <p className="truncate text-sm">{truncate(t.messages[0]?.body ?? "", 120)}</p>
                <p className="hint text-xs">{formatDateTime(t.updatedAt)}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
