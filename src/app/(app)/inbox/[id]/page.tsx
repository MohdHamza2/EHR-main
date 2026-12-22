import Link from "next/link";
import { notFound } from "next/navigation";
import { can, requireUser } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { BRAND } from "@/lib/brand";
import { ActionButton } from "@/components/action-form";
import { ReplyBox } from "@/components/reply-box";
import { ThreadView } from "@/components/thread-view";
import { Callout, Pill, PRIORITY_TONE } from "@/components/tone";
import { replyAction, setThreadStatusAction, suggestReplyAction } from "@/app/actions";
import { getThread } from "@/server/messages";

export const metadata = { title: "Conversation" };

export default async function ThreadPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireUser();
  const thread = await getThread(actor, id).catch((e) => { if (e instanceof AppError && e.status === 404) notFound(); throw e; });
  const canDraft = can(actor, "ai:use") && can(actor, "clinical:read");
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Link href="/inbox" className="text-sm font-medium text-primary hover:underline">← Inbox</Link>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1>{thread.subject}</h1>
          <p className="text-sm">
            {can(actor, "clinical:read") ? <Link href={`/patients/${thread.patient.id}`} className="font-medium text-primary hover:underline">{thread.patient.firstName} {thread.patient.lastName}</Link> : `${thread.patient.firstName} ${thread.patient.lastName}`} · MRN {thread.patient.mrn}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Pill tone={PRIORITY_TONE[thread.priority]}>{thread.priority.toLowerCase()}</Pill>
          <ActionButton action={setThreadStatusAction.bind(null, id, thread.status === "OPEN" ? "CLOSED" : "OPEN")}>{thread.status === "OPEN" ? "Close conversation" : "Reopen"}</ActionButton>
        </div>
      </header>
      {(thread.priority === "EMERGENCY" || thread.priority === "URGENT") && (
        <Callout tone={PRIORITY_TONE[thread.priority]} title={thread.priority === "EMERGENCY" ? "Possible emergency: phone the patient now" : "Needs a clinician today"}>
          {thread.triageReason} <span className="opacity-80">(flagged by {thread.triagedBy === "ai" ? `${BRAND.assistant}, the AI assistant` : "safety rules"})</span>
        </Callout>
      )}
      <ThreadView messages={thread.messages} mine="staff" />
      <div className="panel"><ReplyBox send={replyAction.bind(null, id)} suggest={canDraft ? suggestReplyAction.bind(null, id) : undefined} assistant={BRAND.assistant} /></div>
    </div>
  );
}
