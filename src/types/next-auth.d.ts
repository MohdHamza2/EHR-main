import type { UserRole } from "./index";

type Identity = { id: string; role: UserRole; patientId?: string | null; practitionerId?: string | null; mustChangePassword?: boolean; mustEnrolTwoFactor?: boolean };

declare module "next-auth" {
  interface Session {
    user: Identity & { name: string; email: string };
  }
  interface User extends Identity {
    name: string;
    email: string;
    sessionVersion: number;
  }
}

declare module "next-auth/jwt" {
  interface JWT extends Partial<Identity> {
    sv?: number; // User.sessionVersion at sign-in
    loginAt?: number;
  }
}
