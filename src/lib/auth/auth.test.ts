import { describe, expect, it } from "vitest";
import { afterFailure, afterSuccess, isLocked, safeCallbackUrl } from "./lockout";
import { hasPermission, ROLE_PERMISSIONS } from "./roles";

describe("login lockout", () => {
  const now = new Date("2026-12-01T10:00:00Z");
  it("locks for 15 minutes on the fifth consecutive failure", () => {
    let s = { failedLoginCount: 0, lockedUntil: null as Date | null };
    for (let i = 0; i < 4; i++) s = afterFailure(s, now);
    expect(s).toEqual({ failedLoginCount: 4, lockedUntil: null });
    s = afterFailure(s, now);
    expect(s.lockedUntil).toEqual(new Date("2026-12-01T10:15:00Z"));
    expect(isLocked(s, new Date("2026-12-01T10:14:59Z"))).toBe(true);
    expect(isLocked(s, new Date("2026-12-01T10:15:01Z"))).toBe(false);
  });
  it("clears the counter on success", () => expect(afterSuccess()).toEqual({ failedLoginCount: 0, lockedUntil: null }));
});

describe("post-login redirect", () => {
  it("allows only same-site paths", () => {
    expect(safeCallbackUrl("/patients/abc")).toBe("/patients/abc");
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "javascript:alert(1)", "", null, undefined]) expect(safeCallbackUrl(bad)).toBe("/");
  });
});

describe("role permissions", () => {
  it("keeps patients inside their own record", () => {
    expect(ROLE_PERMISSIONS.PATIENT).toEqual(["portal:self"]);
  });
  it("keeps front desk and administrators out of clinical charts", () => {
    for (const role of ["FRONT_DESK", "ADMIN"] as const) {
      expect(hasPermission(role, "clinical:read")).toBe(false);
      expect(hasPermission(role, "meds:prescribe")).toBe(false);
    }
  });
  it("keeps the laboratory and the pharmacy out of charts, schedules and each other's work", () => {
    expect(ROLE_PERMISSIONS.LAB_TECH).toEqual(["labs:process", "knowledge:read"]);
    expect(ROLE_PERMISSIONS.PHARMACIST).toEqual(["pharmacy:dispense", "stock:manage", "knowledge:read"]);
    for (const role of Object.keys(ROLE_PERMISSIONS) as (keyof typeof ROLE_PERMISSIONS)[]) {
      expect(hasPermission(role, "labs:process")).toBe(role === "LAB_TECH");
      expect(hasPermission(role, "pharmacy:dispense")).toBe(role === "PHARMACIST");
      expect(hasPermission(role, "imaging:report")).toBe(role === "PHYSICIAN");
    }
  });
  it("keeps wards, discharge, billing and restricted records with the roles that do that work", () => {
    const holders = (p: Parameters<typeof hasPermission>[1]) => (Object.keys(ROLE_PERMISSIONS) as (keyof typeof ROLE_PERMISSIONS)[]).filter((r) => hasPermission(r, p));
    expect(holders("inpatient:discharge")).toEqual(["PHYSICIAN"]);
    expect(holders("referrals:write")).toEqual(["PHYSICIAN"]);
    expect(holders("patients:restrict")).toEqual(["PHYSICIAN"]);
    expect(holders("inpatient:manage")).toEqual(["PHYSICIAN", "NURSE"]);
    expect(holders("billing:manage")).toEqual(["FRONT_DESK"]);
    // the desk hands over the printed sheet on how to prepare, and nothing else of the theatre
    expect(holders("theatre:paper")).toEqual(["PHYSICIAN", "NURSE", "FRONT_DESK"]);
    for (const p of ["theatre:read", "theatre:manage", "theatre:note"] as const) expect(hasPermission("FRONT_DESK", p), p).toBe(false);
    expect(holders("stock:manage")).toEqual(["PHARMACIST"]);
    // Administrators set up wards and prices, and still see no patient in a bed and no invoice
    expect(holders("wards:manage")).toEqual(["ADMIN"]);
    expect(holders("billing:prices")).toEqual(["ADMIN"]);
    expect(hasPermission("ADMIN", "inpatient:read")).toBe(false);
    expect(hasPermission("FRONT_DESK", "clinical:read")).toBe(false);
  });
  it("lets only physicians prescribe, sign notes and acknowledge results", () => {
    for (const p of ["meds:prescribe", "notes:sign", "labs:acknowledge"] as const) {
      expect(hasPermission("PHYSICIAN", p)).toBe(true);
      expect(hasPermission("NURSE", p)).toBe(false);
    }
  });
  it("lets only administrators manage users and read the audit log", () => {
    for (const role of Object.keys(ROLE_PERMISSIONS) as (keyof typeof ROLE_PERMISSIONS)[]) {
      expect(hasPermission(role, "users:manage")).toBe(role === "ADMIN");
      expect(hasPermission(role, "audit:read")).toBe(role === "ADMIN");
    }
  });
});

describe("fixes from the security review", () => {
  it("rejects a callback URL that a browser would turn into another site", () => {
    expect(safeCallbackUrl("/\t/evil.example")).toBe("/");
    expect(safeCallbackUrl("/\n/evil.example")).toBe("/");
    expect(safeCallbackUrl("/patients/abc?tab=notes")).toBe("/patients/abc?tab=notes");
  });
  it("gives administrators no schedule or clinical access", () => {
    for (const p of ["schedule:read", "clinical:read", "messages:staff", "fhir:read", "ai:use"] as const) expect(hasPermission("ADMIN", p)).toBe(false);
  });
});
