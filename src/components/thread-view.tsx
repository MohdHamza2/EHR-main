import { cn, formatDateTime } from "@/lib/utils";

interface Msg {
  id: string;
  senderName: string;
  fromPatient: boolean;
  body: string;
  createdAt: Date;
}

/** A conversation, oldest first. `mine` says which side is the viewer, so their messages sit on the right. */
export function ThreadView({ messages, mine }: { messages: Msg[]; mine: "patient" | "staff" }) {
  return (
    <ol className="space-y-3">
      {messages.map((m) => {
        const own = m.fromPatient === (mine === "patient");
        return (
          <li key={m.id} className={cn("max-w-[85%] rounded-lg border px-3 py-2 text-sm", own ? "ml-auto bg-accent" : "bg-white")}>
            <p className="hint text-xs">{m.senderName}{m.fromPatient ? "" : " · clinic"} · {formatDateTime(m.createdAt)}</p>
            <p className="whitespace-pre-wrap">{m.body}</p>
          </li>
        );
      })}
    </ol>
  );
}
