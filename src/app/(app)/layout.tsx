import Link from "next/link";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { can, requireUser } from "@/lib/auth/session";
import { ROLE_LABEL } from "@/lib/auth/roles";
import { BRAND } from "@/lib/brand";
import { IdleLogout, Nav, SignOutButton, type NavItem } from "@/components/shell";
import { workCounts } from "@/server/dashboard";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const actor = await requireUser();
  if (actor.role === "PATIENT") redirect("/portal");
  const [me, counts] = await Promise.all([db.user.findUnique({ where: { id: actor.id }, select: { mustChangePassword: true } }), workCounts(actor)]);
  if (me?.mustChangePassword || actor.mustEnrolTwoFactor) redirect("/account");

  const items = [
    !can(actor, "labs:process") && !can(actor, "pharmacy:dispense") && { href: "/", label: "Today" }, // the bench and the counter open on their own queue
    can(actor, "patients:read") && { href: "/patients", label: "Patients" },
    can(actor, "schedule:read") && { href: "/schedule", label: "Schedule", count: counts.requests },
    !!counts.deathSteps && { href: "/patients/deaths", label: "Death records", count: counts.deathSteps }, // shown only while a step waits for this person
    can(actor, "messages:staff") && { href: "/inbox", label: "Inbox", count: counts.openThreads, urgent: !!counts.urgentThreads },
    can(actor, "clinical:read") && { href: "/results", label: "Results to review", count: counts.unackResults, urgent: true },
    can(actor, "clinical:read") && { href: "/diagnosis", label: "Diagnosis aid" },
    (can(actor, "inpatient:read") || can(actor, "wards:manage")) && { href: "/wards", label: "Wards" },
    (can(actor, "theatre:read") || can(actor, "wards:manage")) && { href: "/theatre", label: "Theatre" },
    can(actor, "labs:process") && { href: "/lab", label: "Laboratory" },
    can(actor, "pharmacy:dispense") && { href: "/pharmacy", label: "Pharmacy" },
    (can(actor, "billing:manage") || can(actor, "billing:prices")) && { href: "/billing", label: "Billing" },
    can(actor, "knowledge:read") && { href: "/knowledge", label: "Reference library" },
    can(actor, "ai:monitor") && { href: "/ai", label: "AI quality" },
    can(actor, "users:approve") && (counts.accountRequests || can(actor, "users:manage")) && { href: "/approvals", label: "Account requests", count: counts.accountRequests },
    can(actor, "users:manage") && { href: "/admin", label: "Administration" },
  ].filter(Boolean) as NavItem[];

  return (
    <div className="min-h-screen md:flex">
      <IdleLogout />
      <aside className="no-print border-b bg-card p-3 md:w-60 md:shrink-0 md:border-b-0 md:border-r">
        <Link href="/" className="mb-3 block px-3 text-lg font-semibold tracking-tight text-primary">{BRAND.name}</Link>
        <Nav items={items} />
        <div className="mt-4 border-t px-3 pt-3 text-sm">
          <p className="font-medium">{actor.name}</p>
          <p className="hint">{ROLE_LABEL[actor.role]}</p>
          <div className="mt-2 flex gap-4">
            <Link href="/account" className="font-medium text-primary underline-offset-4 hover:underline">Account</Link>
            <SignOutButton />
          </div>
        </div>
      </aside>
      <main className="min-w-0 flex-1 p-4 md:p-8">{children}</main>
    </div>
  );
}
