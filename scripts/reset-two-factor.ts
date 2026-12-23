// Break-glass: turn off two-step sign-in for one account when no administrator can sign in to do it,
// for example after DATA_KEY was changed or lost and every stored secret became unreadable.
//   npx tsx --env-file=.env scripts/reset-two-factor.ts person@clinic.example
// Needs database access, ends that person's sessions, and is written to the audit log.
import { db } from "@/lib/db";
import { appendAudit } from "@/lib/audit";

async function main() {
  const email = process.argv[2]?.toLowerCase();
  if (!email) throw new Error("Give the account's email address.");
  const user = await db.user.findUnique({ where: { email }, select: { id: true } });
  if (!user) throw new Error("No account has that email address.");
  await db.user.update({ where: { id: user.id }, data: { totpSecret: null, totpEnabledAt: null, totpLastStep: null, recoveryCodes: null, totpResetById: null, totpResetAt: null, sessionVersion: { increment: 1 } } });
  await appendAudit({ type: "update", action: "user.2fa.reset", userName: "server operator (script)", resourceType: "User", resourceId: user.id, outcome: "success", outcomeDescription: "break-glass reset from the command line" });
  console.log("Two-step sign-in is off for that account. They sign in with their password and can set it up again.");
}
main().catch((e) => { console.error((e as Error).message); process.exitCode = 1; }).finally(() => db.$disconnect());
