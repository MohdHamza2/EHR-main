import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { BRAND } from "@/lib/brand";
import { EmergencyBanner, PatientMessageForm } from "@/components/portal-widgets";
import { ThreadView } from "@/components/thread-view";
import { portalReplyAction } from "@/app/actions";
import { getThread } from "@/server/messages";

export const metadata = { title: "Conversation" };

export default async function PortalThread({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const thread = await getThread(await requireUser(), id).catch((e) => { if (e instanceof AppError && (e.status === 404 || e.status === 403)) notFound(); throw e; });
  return (
    <div className="space-y-4">
      <Link href="/portal/messages" className="text-sm font-medium text-primary hover:underline">← Messages</Link>
      <h1>{thread.subject}</h1>
      {thread.priority === "EMERGENCY" && <EmergencyBanner number={BRAND.emergencyNumber} />}
      <ThreadView messages={thread.messages} mine="patient" />
      <div className="panel"><PatientMessageForm action={portalReplyAction.bind(null, id)} emergencyNumber={BRAND.emergencyNumber} /></div>
    </div>
  );
}
