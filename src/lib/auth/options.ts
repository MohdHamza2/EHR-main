import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { db } from "@/lib/db";
import type { UserRole } from "@/types";
import { appendAudit } from "@/lib/audit";
import { open } from "@/lib/crypto";
import { env } from "@/lib/env";
import { afterSuccess, isLocked } from "./lockout";
import { consumeRecoveryCode, countFailure } from "./failures";
import { looksLikeRecoveryCode } from "./recovery";
import { verifyTotp } from "./totp";

const credentials = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(200), code: z.string().max(16).optional() });

// Compared against when the account does not exist, so response time does not reveal which emails are registered.
const DUMMY_HASH = "$2a$12$CwTycUXWue0Thq9StjUM0uJ8rYQF1v6p9n1mW0mJmJmJmJmJmJmJm";

const MAX_AGE_S = 8 * 60 * 60;

async function record(outcome: "success" | "failure", email: string, user: { id: string; name: string; role: string } | null, why?: string) {
  await appendAudit({ type: "login", action: "auth.login", resourceType: "User", resourceId: user?.id, userId: user?.id, userName: user?.name ?? email, userRole: user?.role, outcome, outcomeDescription: why })
    .catch(() => {}); // a failed audit write must not turn a login attempt into a 500
}

async function failed(user: { id: string; name: string; role: string }, email: string, why: string) {
  await countFailure(user.id);
  await record("failure", email, user, why);
}

export const authOptions: NextAuthOptions = {
  // Idle sign-out (15 min) is enforced in the browser by <IdleLogout/>; the 8-hour limit is absolute (see jwt below).
  session: { strategy: "jwt", maxAge: MAX_AGE_S },
  pages: { signIn: "/login", error: "/login" },
  providers: [
    CredentialsProvider({
      name: "credentials",
      credentials: { email: { type: "email" }, password: { type: "password" } },
      async authorize(raw) {
        const parsed = credentials.safeParse(raw);
        if (!parsed.success) return null;
        const email = parsed.data.email.toLowerCase();
        const user = await db.user.findUnique({ where: { email } });

        const ok = await bcrypt.compare(parsed.data.password, user?.password ?? DUMMY_HASH);
        if (!user || !user.password || !user.isActive) {
          await record("failure", email, null, "unknown or inactive account");
          return null;
        }
        // An account an administrator made is closed until a second person has confirmed it.
        const made = await db.accountRequest.findFirst({ where: { userId: user.id, kind: "CREATE" }, orderBy: { requestedAt: "desc" }, select: { outcome: true } });
        if (made && made.outcome !== "CONFIRMED") {
          await record("failure", email, user, "account not confirmed by a second person");
          return null;
        }
        if (isLocked(user)) {
          await record("failure", email, user, "account locked");
          return null;
        }
        if (!ok) {
          await failed(user, email, "wrong password");
          return null;
        }
        if (user.totpEnabledAt && user.totpSecret) {
          const code = parsed.data.code?.trim();
          if (!code) {
            await record("failure", email, user, "second step required"); // the password was right: worth knowing if no code follows
            throw new Error("totp");
          }
          let fresh: boolean;
          if (looksLikeRecoveryCode(code)) {
            fresh = await consumeRecoveryCode(user, code); // lost phone: a printed one-time code stands in for the app
            if (fresh) await record("success", email, user, "recovery code used");
          } else {
            const step = verifyTotp(open(user.totpSecret, "totp"), code, user.totpLastStep);
            // Conditional write: a code that was already used is refused even when two requests race
            fresh = step !== null && (await db.user.updateMany({ where: { id: user.id, OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }] }, data: { totpLastStep: step } })).count === 1;
          }
          if (!fresh) {
            await failed(user, email, "wrong code");
            throw new Error("totp-invalid");
          }
        }
        await db.user.update({ where: { id: user.id }, data: { ...afterSuccess(), lastLoginAt: new Date() } });
        await record("success", email, user);
        return { id: user.id, email: user.email, name: user.name, role: user.role as UserRole, patientId: user.patientId, practitionerId: user.practitionerId, sessionVersion: user.sessionVersion };
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) return Object.assign(token, { id: user.id, role: user.role, patientId: user.patientId, practitionerId: user.practitionerId, sv: user.sessionVersion, loginAt: Date.now() });
      if (!token.id) return token;
      // Checked on every request (one primary-key read): a deactivated account, a changed or reset password,
      // or a session older than 8 hours loses access at once, and role changes apply immediately.
      const fresh = await db.user.findUnique({ where: { id: token.id }, select: { isActive: true, role: true, patientId: true, practitionerId: true, sessionVersion: true, mustChangePassword: true, totpEnabledAt: true } });
      if (!fresh?.isActive || fresh.sessionVersion !== token.sv || Date.now() - (token.loginAt ?? 0) > MAX_AGE_S * 1000) return {} as typeof token;
      return Object.assign(token, { role: fresh.role as UserRole, patientId: fresh.patientId, practitionerId: fresh.practitionerId, mustChangePassword: fresh.mustChangePassword, mustEnrolTwoFactor: env().REQUIRE_STAFF_2FA && fresh.role !== "PATIENT" && !fresh.totpEnabledAt });
    },
    session({ session, token }) {
      session.user = { id: token.id!, role: token.role!, patientId: token.patientId, practitionerId: token.practitionerId, mustChangePassword: token.mustChangePassword, mustEnrolTwoFactor: token.mustEnrolTwoFactor, name: token.name ?? "", email: token.email ?? "" };
      return session;
    },
  },
};
