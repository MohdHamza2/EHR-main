import { authorize, requireUser } from "@/lib/auth/session";
import { ROLE_LABEL } from "@/lib/auth/roles";
import { REQUEST_HOURS, REQUEST_LABEL } from "@/lib/auth/requests";
import { formatDateTime } from "@/lib/utils";
import { ActionButton } from "@/components/action-form";
import { Empty, Pill } from "@/components/tone";
import { decideAccountRequestAction } from "@/app/actions";
import { accountRequests } from "@/server/admin";

export const metadata = { title: "Account requests" };

const WHAT: Record<string, string> = {
  CREATE: "Lets this new account sign in. Confirm only if you know this person works here in this role.",
  PASSWORD: "Replaces this person's password with a one-time one. Confirm only if you know they asked for it.",
  TWO_STEP: "Removes this person's two-step sign-in. Confirm only if you know they lost their phone and have no recovery codes.",
};

export default async function ApprovalsPage() {
  const actor = await requireUser();
  authorize(actor, "users:approve");
  const rows = await accountRequests(actor);
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <h1>Account requests</h1>
      <p className="hint">A new account, a password reset and removing two-step sign-in each need two people: the administrator who asked, and a different administrator or a physician who confirms here. A one-time password is split between the two of you, so nobody can open or take over an account alone. A request lapses after {REQUEST_HOURS} hours.</p>
      {rows.length === 0 ? <Empty>Nothing is waiting.</Empty> : (
        <ul className="space-y-3">
          {rows.map((r) => (
            <li key={r.id} className="panel space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base">{REQUEST_LABEL[r.kind] ?? r.kind}: {r.user.name}</h2>
                <Pill tone="slate">{ROLE_LABEL[r.user.role]}</Pill>
                {r.expired && <Pill tone="amber">lapsed</Pill>}
              </div>
              <p className="text-sm">{r.user.email}{r.user.patient ? ` · portal account for MRN ${r.user.patient.mrn}` : ""}</p>
              <p className="hint">Asked by {r.requestedByName} on {formatDateTime(r.requestedAt)}. {WHAT[r.kind]}</p>
              <div className="flex flex-wrap gap-2">
                {r.mine
                  ? <><span className="hint self-center">You asked for this, so someone else must confirm it.</span><ActionButton action={decideAccountRequestAction.bind(null, r.id, false)} confirm="Withdraw this request? Nothing will be changed.">Withdraw</ActionButton></>
                  : r.own
                    ? <span className="hint">This is about your own account. Someone else must confirm it.</span>
                    : <>
                        {!r.expired && <ActionButton variant="default" action={decideAccountRequestAction.bind(null, r.id, true)} confirm={`Confirm: ${(REQUEST_LABEL[r.kind] ?? r.kind).toLowerCase()} for ${r.user.name}? Your name is recorded as the second person.`}>Confirm</ActionButton>}
                        <ActionButton action={decideAccountRequestAction.bind(null, r.id, false)} confirm="Refuse this request? Nothing will be changed.">Refuse</ActionButton>
                      </>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
