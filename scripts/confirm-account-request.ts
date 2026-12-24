// Break-glass: confirm the account requests waiting for one account when no second person can, for example in a
// clinic with one administrator and one physician where the physician is the one locked out.
//   npx tsx --env-file=.env scripts/confirm-account-request.ts person@clinic.example
// Needs database access and the server's key, prints the second half of a one-time password, and is audited.
//
// Vouch: an administrator or physician account that one person opened alone cannot confirm that person's requests
// until someone at the server says it belongs to a real, separate person:
//   npx tsx --env-file=.env scripts/confirm-account-request.ts --vouch person@clinic.example
import { db } from "@/lib/db";
import { appendAudit } from "@/lib/audit";
import { applyAccountRequest, REQUEST_LABEL, requestExpired, vouchFor } from "@/lib/auth/requests";

async function main() {
  const vouch = process.argv[2] === "--vouch";
  const email = process.argv[vouch ? 3 : 2]?.toLowerCase();
  if (!email) throw new Error("Give the account's email address.");
  const user = await db.user.findUnique({ where: { email }, select: { id: true } });
  if (!user) throw new Error("No account has that email address.");
  if (vouch) {
    const done = await db.$transaction((tx) => vouchFor(tx, user.id, "server operator (script)"));
    if (done) await appendAudit({ type: "update", action: "user.vouched", userName: "server operator (script)", resourceType: "User", resourceId: user.id, outcome: "success", outcomeDescription: "an account opened by one person was vouched for from the command line" });
    console.log(done ? "Vouched: this account now counts as a second person." : "Nothing done: this account has an account request of its own (confirmed, waiting or refused). Decide it on the Account requests page.");
    return;
  }
  const open = (await db.accountRequest.findMany({ where: { userId: user.id, decidedAt: null }, orderBy: { requestedAt: "asc" } })).filter((r) => !requestExpired(r.requestedAt));
  if (!open.length) throw new Error("Nothing is waiting for that account. An administrator must ask first (requests lapse after 72 hours).");
  for (const r of open) {
    const done = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "AccountRequest" WHERE id = ${r.id} FOR UPDATE`; // someone may be refusing it in the app at this moment
      const fresh = await tx.accountRequest.findUnique({ where: { id: r.id } });
      return !fresh || fresh.decidedAt ? null : { half: await applyAccountRequest(tx, fresh, { name: "server operator (script)" }) };
    });
    if (!done) { console.log(`${REQUEST_LABEL[r.kind]}: already dealt with by someone else. Nothing was changed.`); continue; }
    const { half } = done;
    await appendAudit({ type: "update", action: "user.request.confirmed", userName: "server operator (script)", resourceType: "User", resourceId: user.id, outcome: "success", outcomeDescription: `${r.kind}; break-glass confirmation from the command line` });
    console.log(`${REQUEST_LABEL[r.kind]}: confirmed.${half ? ` Second half of the one-time password: ${half}` : ""}`);
  }
}
main().catch((e) => { console.error((e as Error).message); process.exitCode = 1; }).finally(() => db.$disconnect());
