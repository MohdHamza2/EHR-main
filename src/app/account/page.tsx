import Link from "next/link";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { ActionForm } from "@/components/action-form";
import { Callout } from "@/components/tone";
import { SignOutButton } from "@/components/shell";
import { changePasswordAction } from "@/app/actions";

export const metadata = { title: "Change password" };

export default async function AccountPage() {
  const actor = await requireUser();
  const me = await db.user.findUnique({ where: { id: actor.id }, select: { mustChangePassword: true, email: true } });
  return (
    <main className="mx-auto max-w-md space-y-4 p-4 pt-12">
      <h1>Change your password</h1>
      <p className="hint">Signed in as {me?.email}</p>
      {me?.mustChangePassword && <Callout tone="amber" title="Choose your own password to continue">You signed in with a temporary password from your administrator.</Callout>}
      <div className="panel">
        <ActionForm action={changePasswordAction} submit="Change password">
          <div><label className="label" htmlFor="current">Current password</label><input id="current" name="current" type="password" autoComplete="current-password" required className="field" /></div>
          <div><label className="label" htmlFor="next">New password</label><input id="next" name="next" type="password" autoComplete="new-password" required minLength={12} className="field" aria-describedby="rule" /><p id="rule" className="hint mt-1">At least 12 characters. A sentence you can remember works well.</p></div>
          <div><label className="label" htmlFor="confirm">New password again</label><input id="confirm" name="confirm" type="password" autoComplete="new-password" required minLength={12} className="field" /></div>
        </ActionForm>
      </div>
      <div className="flex gap-4 text-sm">{!me?.mustChangePassword && <Link href="/" className="font-medium text-primary hover:underline">Back</Link>}<SignOutButton /></div>
    </main>
  );
}
