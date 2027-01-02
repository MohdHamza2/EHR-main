"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut } from "next-auth/react";
import { useEffect } from "react";
import { cn } from "@/lib/utils";

export interface NavItem {
  href: string;
  label: string;
  count?: number | null;
  urgent?: boolean;
}

export function Nav({ items, row }: { items: NavItem[]; row?: boolean }) {
  const path = usePathname();
  return (
    <nav aria-label="Main" className={cn("flex gap-1 overflow-x-auto", !row && "md:flex-col")}>
      {items.map((i) => {
        const active = i.href === "/" || i.href === "/portal" ? path === i.href : path.startsWith(i.href);
        return (
          <Link key={i.href} href={i.href} aria-current={active ? "page" : undefined}
            className={cn("flex shrink-0 items-center justify-between gap-3 rounded-md px-3 py-2 text-sm font-medium", active ? "bg-accent text-accent-foreground" : "text-foreground/80 hover:bg-muted")}>
            {i.label}
            {!!i.count && <span className={cn("rounded-full px-2 py-0.5 text-xs font-semibold", i.urgent ? "bg-red-700 text-white" : "bg-slate-200 text-slate-800")}>{i.count}</span>}
          </Link>
        );
      })}
    </nav>
  );
}

export function SignOutButton() {
  return <button type="button" onClick={() => signOut({ callbackUrl: "/login" })} className="text-sm font-medium text-primary underline-offset-4 hover:underline">Sign out</button>;
}

/** Automatic logoff after a period with no keyboard, pointer or touch activity (HIPAA 164.312(a)(2)(iii)). */
export function IdleLogout({ minutes = 15 }: { minutes?: number }) {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(() => signOut({ callbackUrl: "/login?reason=idle" }), minutes * 60_000);
    };
    let touched = Date.now();
    const used = () => { touched = Date.now(); reset(); };
    // "sanativa:activity": a scan upload is sending a part or piece, or sending one again (dicom-upload.tsx). One sending
    // may take ten minutes and is tried four times, which would not fit in the idle time.
    // A large file on a slow line takes longer than the idle time, and signing out would start it again from nothing. It
    // holds the sign-out off for two hours after the last key or touch, no longer, so a screen left alone does not stay open.
    const uploading = () => { if (Date.now() - touched < 2 * 60 * 60_000) reset(); };
    const events = ["pointerdown", "keydown", "scroll", "touchstart"] as const;
    events.forEach((e) => window.addEventListener(e, used, { passive: true }));
    window.addEventListener("sanativa:activity", uploading);
    reset();
    return () => {
      clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, used));
      window.removeEventListener("sanativa:activity", uploading);
    };
  }, [minutes]);
  return null;
}
