import { db } from "@/lib/db";
import type { Actor } from "@/lib/auth/session";

export interface AuditEntry {
  type: "read" | "create" | "update" | "delete" | "search" | "ai" | "export";
  action: string; // e.g. "chart.view", "medication.prescribe"
  resourceType: string;
  resourceId?: string;
  patientId?: string;
  outcome?: "success" | "failure";
  detail?: string;
}

async function requestMeta() {
  try {
    const h = await (await import("next/headers")).headers();
    return { ipAddress: h.get("x-forwarded-for")?.split(",")[0].trim() ?? null, userAgent: h.get("user-agent")?.slice(0, 300) ?? null };
  } catch {
    return {}; // outside a request (tests, scripts)
  }
}

/**
 * Append to the audit trail. Awaited and allowed to throw: if we cannot record an access to
 * patient data, the access itself must fail (HIPAA 164.312(b) audit controls).
 */
export async function audit(actor: Actor, e: AuditEntry): Promise<void> {
  await db.auditEvent.create({
    data: {
      type: e.type,
      action: e.action,
      resourceType: e.resourceType,
      resourceId: e.resourceId,
      patientId: e.patientId,
      userId: actor.id,
      userName: actor.name,
      userRole: actor.role,
      outcome: e.outcome ?? "success",
      outcomeDescription: e.detail?.slice(0, 500),
      ...(await requestMeta()),
    },
  });
}
