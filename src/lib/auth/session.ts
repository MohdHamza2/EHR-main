import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { forbidden } from "@/lib/errors";
import type { UserRole } from "@/types";
import { authOptions } from "./options";
import { hasPermission, type Permission } from "./roles";

/** The authenticated person performing an operation. Every service function takes one. */
export interface Actor {
  id: string;
  name: string;
  role: UserRole;
  patientId?: string | null;
  practitionerId?: string | null;
  /** Signed in with a temporary password: nothing is allowed until they choose their own. */
  mustChangePassword?: boolean;
  /** The clinic requires two-step sign-in for staff and this account has not set it up yet. */
  mustEnrolTwoFactor?: boolean;
}

export async function currentUser(): Promise<Actor | null> {
  const session = await getServerSession(authOptions);
  const u = session?.user;
  return u?.id && u.role ? { id: u.id, name: u.name, role: u.role, patientId: u.patientId, practitionerId: u.practitionerId, mustChangePassword: u.mustChangePassword, mustEnrolTwoFactor: u.mustEnrolTwoFactor } : null;
}

/** For pages and server actions: redirects to /login when signed out. */
export async function requireUser(): Promise<Actor> {
  return (await currentUser()) ?? redirect("/login");
}

export const can = (actor: Actor, permission: Permission) => !actor.mustChangePassword && !actor.mustEnrolTwoFactor && hasPermission(actor.role, permission);

/** Throws 403 unless the actor holds the permission. Call it first in every service function. */
export function authorize(actor: Actor, permission: Permission): void {
  if (!can(actor, permission)) throw forbidden();
}

/** A patient may only ever touch their own record; returns that record's id. */
export function ownPatientId(actor: Actor): string {
  authorize(actor, "portal:self");
  if (!actor.patientId) throw forbidden("This account is not linked to a patient record.");
  return actor.patientId;
}
