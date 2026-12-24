import Link from "next/link";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { BRAND } from "@/lib/brand";
import { IdleLogout, Nav, SignOutButton } from "@/components/shell";

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const actor = await requireUser();
  if (actor.role !== "PATIENT") redirect("/");
  const [me, unread] = await Promise.all([
    db.user.findUnique({ where: { id: actor.id }, select: { mustChangePassword: true } }),
    actor.patientId ? db.message.count({ where: { fromPatient: false, readAt: null, thread: { patientId: actor.patientId } } }) : 0,
  ]);
  if (me?.mustChangePassword || actor.mustEnrolTwoFactor) redirect("/account");
  return (
    <div className="mx-auto min-h-screen max-w-4xl p-4">
      <IdleLogout />
      <header className="no-print mb-4 space-y-3 border-b pb-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link href="/portal" className="text-lg font-semibold tracking-tight text-primary">{BRAND.name} <span className="font-normal text-foreground/70">· My health</span></Link>
          <div className="flex items-center gap-4 text-sm"><span>{actor.name}</span><Link href="/account" className="font-medium text-primary hover:underline">Password</Link><SignOutButton /></div>
        </div>
        <Nav row items={[{ href: "/portal", label: "My record" }, { href: "/portal/messages", label: "Messages", count: unread, urgent: true }, { href: "/portal/appointments", label: "Appointments" }, { href: "/portal/bills", label: "Bills" }, { href: "/portal/access", label: "Who has seen my record" }]} />
      </header>
      <main>{children}</main>
      <footer className="hint mt-8 border-t pt-3 text-xs print:hidden">In an emergency call {BRAND.emergencyNumber}. This portal is not monitored around the clock.</footer>
    </div>
  );
}
