import Link from "next/link";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { formatDate } from "@/lib/utils";
import { ActionButton, ActionForm } from "@/components/action-form";
import { Callout } from "@/components/tone";
import { SignOutButton } from "@/components/shell";
import { beginTwoFactorAction, changePasswordAction, confirmTwoFactorAction, disableTwoFactorAction, regenerateRecoveryCodesAction } from "@/app/actions";
import { twoFactorState } from "@/server/admin";

export const metadata = { title: "Your account" };

export default async function AccountPage() {
  const actor = await requireUser();
  const [me, tf] = await Promise.all([db.user.findUnique({ where: { id: actor.id }, select: { mustChangePassword: true, email: true } }), twoFactorState(actor)]);
  const blocked = me?.mustChangePassword || (tf.required && !tf.enabledAt);
  return (
    <main className="mx-auto max-w-md space-y-4 p-4 pt-12">
      <h1>Your account</h1>
      <p className="hint">Signed in as {me?.email}</p>
      {me?.mustChangePassword && <Callout tone="amber" title="Choose your own password to continue">You signed in with a temporary password from your administrator.</Callout>}
      <section className="panel" aria-labelledby="pw">
        <h2 id="pw" className="mb-2">Change your password</h2>
        <ActionForm action={changePasswordAction} submit="Change password">
          <div><label className="label" htmlFor="current">Current password</label><input id="current" name="current" type="password" autoComplete="current-password" required className="field" /></div>
          <div><label className="label" htmlFor="next">New password</label><input id="next" name="next" type="password" autoComplete="new-password" required minLength={12} className="field" aria-describedby="rule" /><p id="rule" className="hint mt-1">At least 12 characters. A sentence you can remember works well.</p></div>
          <div><label className="label" htmlFor="confirm">New password again</label><input id="confirm" name="confirm" type="password" autoComplete="new-password" required minLength={12} className="field" /></div>
        </ActionForm>
      </section>
      {!me?.mustChangePassword && (
        <section className="panel space-y-3" aria-labelledby="tf">
          <h2 id="tf">Two-step sign-in</h2>
          {tf.enabledAt ? (
            <>
              <Callout tone="green" title={`On since ${formatDate(tf.enabledAt)}`}>Each time you sign in you enter a code from the authenticator app on your phone. Lost the phone? Use one of your recovery codes, or ask an administrator to reset it.</Callout>
              <p className="text-sm">{tf.recoveryLeft} recovery code{tf.recoveryLeft === 1 ? "" : "s"} left.{tf.recoveryLeft < 3 ? " Make new ones before they run out." : ""}</p>
              <details>
                <summary className="cursor-pointer text-sm font-medium text-primary">Make new recovery codes</summary>
                <ActionForm action={regenerateRecoveryCodesAction} submit="Replace my recovery codes" variant="outline" className="mt-3">
                  <p className="hint">The old codes stop working.</p>
                  <div><label className="label" htmlFor="rc-current">Your password</label><input id="rc-current" name="current" type="password" autoComplete="current-password" required className="field" /></div>
                </ActionForm>
              </details>
              {!tf.required && (
                <details>
                  <summary className="cursor-pointer text-sm font-medium text-primary">Turn it off</summary>
                  <ActionForm action={disableTwoFactorAction} submit="Turn off two-step sign-in" variant="outline" className="mt-3">
                    <div><label className="label" htmlFor="tf-current">Your password</label><input id="tf-current" name="current" type="password" autoComplete="current-password" required className="field" /></div>
                    <div><label className="label" htmlFor="tf-off-code">Current code from the app</label><input id="tf-off-code" name="code" inputMode="numeric" autoComplete="one-time-code" required className="field tabular-nums tracking-widest" /></div>
                  </ActionForm>
                </details>
              )}
            </>
          ) : tf.pending ? (
            <>
              <ol className="list-decimal space-y-1 pl-5 text-sm">
                <li>Open an authenticator app on your phone (Google Authenticator, Microsoft Authenticator or Aegis all work) and scan this square.</li>
                <li>Write down the recovery codes below and keep them away from your phone. Each one signs you in once if the phone is lost.</li>
                <li>Type your password and the 6-digit code the app shows.</li>
              </ol>
              <svg role="img" aria-label="QR code to scan with your authenticator app" viewBox={`-2 -2 ${tf.pending.size + 4} ${tf.pending.size + 4}`} shapeRendering="crispEdges" className="h-48 w-48 rounded border bg-white">
                <path fill="#000" d={tf.pending.cells.map((on, i) => (on ? `M${i % tf.pending!.size} ${Math.floor(i / tf.pending!.size)}h1v1h-1z` : "")).join("")} />
              </svg>
              <p className="hint">Cannot scan it? Choose &quot;enter a key&quot; in the app and type: <code className="break-all font-mono text-foreground">{tf.pending.secret.match(/.{1,4}/g)?.join(" ")}</code></p>
              <div>
                <p className="label">Recovery codes</p>
                <ul aria-label="Recovery codes" className="grid grid-cols-2 gap-x-4 rounded border bg-muted/40 p-3 font-mono text-sm">{tf.pending.recoveryCodes.map((c) => <li key={c}>{c}</li>)}</ul>
                <p className="hint mt-1">They are shown only now. After this step you will be asked to sign in again.</p>
              </div>
              <ActionForm action={confirmTwoFactorAction} submit="Turn on two-step sign-in">
                <div><label className="label" htmlFor="tf-on-current">Your password</label><input id="tf-on-current" name="current" type="password" autoComplete="current-password" required className="field" /></div>
                <div><label className="label" htmlFor="tf-code">Code from the app</label><input id="tf-code" name="code" inputMode="numeric" autoComplete="one-time-code" required className="field tabular-nums tracking-widest" /></div>
              </ActionForm>
            </>
          ) : (
            <>
              {tf.required && <Callout tone="amber" title="Your clinic requires two-step sign-in">Set it up to continue.</Callout>}
              <p className="text-sm">Adds a code from an app on your phone to your password, so a stolen or guessed password alone cannot open patient records.</p>
              <ActionButton action={beginTwoFactorAction} variant="default">Set up two-step sign-in</ActionButton>
            </>
          )}
        </section>
      )}
      <div className="flex gap-4 text-sm">{!blocked && <Link href="/" className="font-medium text-primary hover:underline">Back</Link>}<SignOutButton /></div>
    </main>
  );
}
