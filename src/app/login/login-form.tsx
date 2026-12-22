"use client";

import { useState } from "react";
import { signIn } from "next-auth/react";
import { Button } from "@/components/ui/button";

export function LoginForm({ callbackUrl }: { callbackUrl: string }) {
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [needCode, setNeedCode] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    setPending(true);
    setError("");
    const result = await signIn("credentials", { email: data.get("email"), password: data.get("password"), code: data.get("code") ?? "", redirect: false }).catch(() => null);
    if (result?.ok) return window.location.assign(callbackUrl);
    setPending(false);
    if (result?.error === "totp") return setNeedCode(true); // password accepted: this account also needs a code
    setError(result?.error === "totp-invalid" ? "That code is not correct or has already been used. Wait for the next code and try again; a recovery code works once only." :
      result?.status === 429 ? "Too many attempts. Please wait a few minutes and try again." : "The email or password is not correct, or the account is locked.");
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div>
        <label className="label" htmlFor="email">Email</label>
        <input id="email" name="email" type="email" autoComplete="username" required className="field" />
      </div>
      <div>
        <label className="label" htmlFor="password">Password</label>
        <input id="password" name="password" type="password" autoComplete="current-password" required className="field" />
      </div>
      {needCode && (
        <div>
          <label className="label" htmlFor="code">Code from your authenticator app</label>
          <input id="code" name="code" autoComplete="one-time-code" pattern="[0-9 ]{6,7}|[A-Za-z0-9]{5}[- ]?[A-Za-z0-9]{5}" maxLength={12} required autoFocus className="field tabular-nums tracking-widest" aria-describedby="code-hint" />
          <p id="code-hint" className="hint mt-1">This account uses two-step sign-in. Enter the 6-digit code shown in the app. Lost your phone? Enter one of your recovery codes instead.</p>
        </div>
      )}
      {error && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
      <Button type="submit" disabled={pending} className="w-full">{pending ? "Signing in…" : "Sign in"}</Button>
    </form>
  );
}
