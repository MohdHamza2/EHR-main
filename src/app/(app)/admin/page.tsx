import Link from "next/link";
import { authorize, requireUser } from "@/lib/auth/session";
import { ROLE_LABEL } from "@/lib/auth/roles";
import { cn, formatDateTime } from "@/lib/utils";
import { ActionButton, ActionForm } from "@/components/action-form";
import { Callout, Empty, Pill } from "@/components/tone";
import { createUserAction, resetPasswordAction, resetTwoFactorAction, setUserActiveAction, verifyAuditAction } from "@/app/actions";
import { auditLog, listUsers, systemHealth } from "@/server/admin";
import { address } from "@/lib/bound";

export const metadata = { title: "Administration" };
const TABS = [["users", "People and access"], ["audit", "Audit log"], ["system", "System and AI"]] as const;

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ tab?: string; q?: string; page?: string }> }) {
  const actor = await requireUser();
  authorize(actor, "users:manage");
  const sp = await address(searchParams);
  const tab = TABS.some(([t]) => t === sp.tab) ? sp.tab! : "users";
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <h1>Administration</h1>
      <nav aria-label="Administration sections" className="flex gap-1 border-b">
        {TABS.map(([t, label]) => <Link key={t} href={`/admin?tab=${t}`} aria-current={tab === t ? "page" : undefined} className={cn("border-b-2 px-3 py-2 text-sm font-medium", tab === t ? "border-primary text-primary" : "border-transparent text-foreground/70 hover:text-foreground")}>{label}</Link>)}
      </nav>
      {tab === "users" && <Users />}
      {tab === "audit" && <Audit q={sp.q ?? ""} page={Math.max(1, Number(sp.page) || 1)} />}
      {tab === "system" && <System />}
    </div>
  );
}

async function Users() {
  const actor = await requireUser();
  const users = await listUsers(actor);
  return (
    <div className="space-y-4">
      <section className="panel" aria-labelledby="add-user">
        <h2 id="add-user">Add a person</h2>
        <p className="hint mb-3">A new account, a password reset and removing two-step sign-in each need a second person: another administrator or a physician confirms it under <Link href="/approvals" className="font-medium text-primary hover:underline">Account requests</Link>. You are shown the first half of the one-time password and they are shown the second, so nobody can open or take over an account alone. For a patient portal account, enter the patient&apos;s MRN.</p>
        <ActionForm action={createUserAction} submit="Create account">
          <div className="grid gap-3 sm:grid-cols-4">
            <div><label className="label" htmlFor="name">Full name</label><input id="name" name="name" required className="field" autoComplete="off" /></div>
            <div><label className="label" htmlFor="email">Email</label><input id="email" name="email" type="email" required className="field" autoComplete="off" /></div>
            <div><label className="label" htmlFor="role">Role</label><select id="role" name="role" className="field" defaultValue="NURSE">{Object.entries(ROLE_LABEL).map(([r, l]) => <option key={r} value={r}>{l}</option>)}</select></div>
            <div><label className="label" htmlFor="mrn">Patient MRN <span className="hint">(patients only)</span></label><input id="mrn" name="mrn" className="field" autoComplete="off" /></div>
          </div>
        </ActionForm>
      </section>
      <section className="panel overflow-x-auto" aria-labelledby="users">
        <h2 id="users" className="mb-2">Accounts ({users.length})</h2>
        <table className="w-full text-sm">
          <thead><tr className="border-b text-left"><th className="py-2 font-medium">Name</th><th className="font-medium">Role</th><th className="font-medium">Last sign-in</th><th className="font-medium">Status</th><th /></tr></thead>
          <tbody className="divide-y">
            {users.map((u) => (
              <tr key={u.id}>
                <td className="py-2"><span className="font-medium">{u.name}</span><div className="hint">{u.email}{u.patient ? ` · MRN ${u.patient.mrn}` : ""}</div></td>
                <td>{ROLE_LABEL[u.role]}</td>
                <td>{u.lastLoginAt ? formatDateTime(u.lastLoginAt) : "Never"}</td>
                <td className="space-x-1">
                  <Pill tone={u.isActive ? "green" : "slate"}>{u.isActive ? "active" : "deactivated"}</Pill>
                  {u.lockedUntil && u.lockedUntil > new Date() && <Pill tone="red">locked</Pill>}
                  {u.mustChangePassword && <Pill tone="amber">temporary password</Pill>}
                  {u.totpEnabledAt && <Pill tone="green">two-step</Pill>}
                  {u.unconfirmed && <Pill tone="amber">not confirmed: cannot sign in</Pill>}
                  {u.openedByOne && <span title="This account can confirm account requests, and no second person confirmed it when it was opened. Check that it belongs to the person named."><Pill tone="slate">opened by one person</Pill></span>}
                  {u.waiting.length > 0 && <Pill tone="amber">waiting for a second person</Pill>}
                </td>
                <td className="space-x-2 text-right">
                  <ActionButton action={resetPasswordAction.bind(null, u.id)} confirm={`Reset the password for ${u.name}?`}>Reset password</ActionButton>
                  {u.totpEnabledAt && u.id !== actor.id && <ActionButton action={resetTwoFactorAction.bind(null, u.id)} confirm={`Remove two-step sign-in for ${u.name}? Use this only when they have lost their phone and you have confirmed who they are.`}>Reset two-step</ActionButton>}
                  {u.id !== actor.id && <ActionButton action={setUserActiveAction.bind(null, u.id, !u.isActive)} confirm={u.isActive ? `Deactivate ${u.name}? They will be signed out within 5 minutes.` : undefined}>{u.isActive ? "Deactivate" : "Reactivate"}</ActionButton>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="hint mt-3">A reset shows your half of the one-time password in green under the button. It is shown once, and the old password keeps working until a second person confirms.</p>
      </section>
    </div>
  );
}

async function Audit({ q, page }: { q: string; page: number }) {
  const { rows, total, pages } = await auditLog(await requireUser(), q, page);
  const link = (p: number) => `/admin?${new URLSearchParams({ tab: "audit", ...(q ? { q } : {}), page: String(p) })}`;
  return (
    <section className="panel space-y-3" aria-labelledby="audit">
      <h2 id="audit">Audit log ({total} events)</h2>
      <p className="hint">Every read and change of patient data is recorded here with who did it and from where. Entries cannot be edited or deleted from the application, and each one carries a fingerprint of the entry before it.</p>
      <ActionForm action={verifyAuditAction} submit="Check the log has not been altered" variant="outline" keepValues className="flex flex-wrap items-end gap-2">
        <div className="min-w-64 flex-1"><label className="label" htmlFor="receipt">Receipt from an earlier check <span className="font-normal">(optional)</span></label><input id="receipt" name="receipt" maxLength={90} className="field font-mono" placeholder="1234:9f2c4e…" autoComplete="off" /></div>
      </ActionForm>
      <form className="flex gap-2" role="search"><input type="hidden" name="tab" value="audit" /><label htmlFor="q" className="sr-only">Filter</label><input id="q" name="q" defaultValue={q} placeholder="Filter by person, action or record type" className="field max-w-sm" /><button className="h-10 rounded-md border border-input bg-white px-4 text-sm font-medium hover:bg-accent">Filter</button></form>
      {rows.length === 0 ? <Empty>No events match.</Empty> : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b text-left"><th className="py-2 font-medium">When</th><th className="font-medium">Who</th><th className="font-medium">Action</th><th className="font-medium">Record</th><th className="font-medium">Detail</th><th className="font-medium">From</th></tr></thead>
            <tbody className="divide-y">
              {rows.map((e) => (
                <tr key={e.id}>
                  <td className="whitespace-nowrap py-1.5 tabular-nums">{formatDateTime(e.occurredAt)}</td>
                  <td>{e.userName ?? "–"}<span className="hint"> · {e.userRole ? ROLE_LABEL[e.userRole as keyof typeof ROLE_LABEL] ?? e.userRole : ""}</span></td>
                  <td>{e.action} {e.outcome !== "success" && <Pill tone="red">{e.outcome}</Pill>}</td>
                  <td>{e.resourceType}</td>
                  <td className="hint">{e.outcomeDescription}</td>
                  <td className="hint tabular-nums">{e.ipAddress}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <nav aria-label="Pages" className="flex justify-end gap-4 text-sm">{page > 1 && <Link href={link(page - 1)} className="font-medium text-primary hover:underline">Newer</Link>}<span className="hint">Page {page} of {pages}</span>{page < pages && <Link href={link(page + 1)} className="font-medium text-primary hover:underline">Older</Link>}</nav>
    </section>
  );
}

async function System() {
  const h = await systemHealth(await requireUser());
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section className="panel space-y-3" aria-labelledby="ai">
        <h2 id="ai">AI model</h2>
        {h.ai.reachable && h.ai.modelInstalled
          ? <Callout tone="green" title={`${h.ai.model} is ready`}>Served from {h.ai.host}.</Callout>
          : <Callout tone="amber" title={h.ai.reachable ? `Model ${h.ai.model} is not installed on ${h.ai.host}` : `Cannot reach the AI server at ${h.ai.host}`}>The rest of the system works without it. AI drafting, briefs and explanations fall back to manual entry and built-in wording.</Callout>}
        {h.ai.local
          ? <Callout tone="green" title="Patient data stays on your own infrastructure">The model runs on a private address, so prompts never leave your network.</Callout>
          : <Callout tone="amber" title="The model is hosted by a third party">Names, MRN, dates of birth, phone numbers and emails are masked before each request, but free text can still identify a person. Use a local model for real patient data unless you have a signed data-processing agreement.</Callout>}
      </section>
      <section className="panel space-y-2" aria-labelledby="usage">
        <h2 id="usage">AI use in the last 7 days</h2>
        {h.byTask.length === 0 ? <Empty>No AI requests yet.</Empty> : (
          <table className="w-full text-sm">
            <thead><tr className="border-b text-left"><th className="py-2 font-medium">Task</th><th className="font-medium">Outcome</th><th className="font-medium">Requests</th><th className="font-medium">Avg. seconds</th><th className="font-medium">Unverified statements</th></tr></thead>
            <tbody className="divide-y tabular-nums">{h.byTask.map((t) => <tr key={`${t.task}-${t.outcome}`}><td className="py-1.5">{t.task}</td><td>{t.outcome}</td><td>{t._count}</td><td>{((t._avg.latencyMs ?? 0) / 1000).toFixed(1)}</td><td>{t._sum.ungrounded ?? 0}</td></tr>)}</tbody>
          </table>
        )}
        <p className="hint">Prompts and answers are never stored, only these counts.</p>
      </section>
      <section className="panel space-y-2 lg:col-span-2" aria-labelledby="signin">
        <h2 id="signin">Sign-in</h2>
        {h.twoStepRequired
          ? <Callout tone="green" title="Two-step sign-in is required for staff">An account without it can open nothing but its own set-up page. {h.staffWithoutTwoStep} active staff account(s) have not set it up yet.</Callout>
          : <Callout tone="red" title="Two-step sign-in is switched off for staff">REQUIRE_STAFF_2FA is set to false on this server, so a password alone opens patient records. {h.staffWithoutTwoStep} active staff account(s) have no two-step sign-in. Use this setting only for a demonstration on made-up data.</Callout>}
      </section>
      <section className="panel space-y-2 lg:col-span-2" aria-labelledby="opening">
        <h2 id="opening">Who opens a chart</h2>
        <p className="text-sm">{h.careTeamAccess
          ? "Care-team access is on: a physician, nurse or medical assistant opens a chart freely only when on the patient’s care team. Anyone else gives a reason, which is recorded and shown to the patient."
          : "Every physician, nurse and medical assistant can open every chart; each opening is in the audit log. Set CARE_TEAM_ACCESS=true on the server to limit this to each patient’s care team."}</p>
      </section>
      <section className="panel lg:col-span-2" aria-labelledby="counts"><h2 id="counts" className="mb-1">Records</h2><p className="text-sm">{h.patients} patients · {h.users} active accounts</p></section>
    </div>
  );
}
