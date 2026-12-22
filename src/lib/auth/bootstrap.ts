// A new installation has no accounts, and the demo seed refuses to run in production. When FIRST_ADMIN_EMAIL is set and the
// database holds no account at all, the server creates that one administrator as it starts and prints a one-time password to
// its own log. The password has to be changed at the first sign-in. Once any account exists this does nothing.
import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { appendAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import { env } from "@/lib/env";

export async function createFirstAdmin(): Promise<void> {
  const email = env().FIRST_ADMIN_EMAIL.toLowerCase();
  if (!email) return;
  try {
    if (await db.user.count()) return;
    const password = randomBytes(12).toString("base64url");
    // two servers starting together: the unique email lets only one of them create the account
    const user = await db.user.create({ data: { email, name: "Administrator", role: "ADMIN", mustChangePassword: true, password: await bcrypt.hash(password, 12) } });
    console.log(`\nFirst administrator created: ${email}\nOne-time password: ${password}\nSign in and change it now. It is shown only this once.\n`); // printed before anything else can fail: it is the only copy
    await appendAudit({ type: "create", action: "user.create", userName: "server start-up (first administrator)", resourceType: "User", resourceId: user.id, outcome: "success", outcomeDescription: `First administrator ${email}` });
  } catch (e) {
    console.error("Could not create the first administrator:", (e as Error).message);
  }
}
