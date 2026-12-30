import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth/session";
import { safeCallbackUrl } from "@/lib/auth/lockout";
import { BRAND } from "@/lib/brand";
import { LoginForm } from "./login-form";
import { address } from "@/lib/bound";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ callbackUrl?: string; reason?: string }> }) {
  const { callbackUrl, reason } = await address(searchParams);
  const next = safeCallbackUrl(callbackUrl);
  if (await currentUser()) redirect(next);
  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 text-center">
          <p className="text-2xl font-semibold tracking-tight text-primary">{BRAND.name}</p>
          <p className="hint mt-1">{BRAND.tagline}</p>
        </div>
        <div className="panel">
          <h1 className="mb-4 text-lg">Sign in</h1>
          {reason === "password" && <p role="status" className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">Password changed. Sign in with your new password.</p>}
          {reason === "two-factor" && <p role="status" className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">Two-step sign-in is on. Sign in again with your password and a code from the app.</p>}
          {reason === "idle" && <p role="status" className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">You were signed out after 15 minutes without activity.</p>}
          <LoginForm callbackUrl={next} />
        </div>
        <p className="hint mt-4 text-center">Forgotten your password? Ask your clinic administrator to reset it.</p>
      </div>
    </main>
  );
}
