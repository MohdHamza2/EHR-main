import type { UserRole } from "@/types";

export type Permission =
  | "patients:read" // demographics and registration data
  | "patients:write"
  | "clinical:read" // the clinical chart
  | "clinical:write" // vitals, problems, allergies, immunizations
  | "meds:prescribe"
  | "notes:write"
  | "notes:sign"
  | "labs:write"
  | "labs:acknowledge"
  | "schedule:read"
  | "schedule:write"
  | "messages:staff"
  | "ai:use"
  | "fhir:read"
  | "users:manage"
  | "audit:read"
  | "labs:order"
  | "labs:process" // the laboratory bench: see open orders, enter and import results. No chart access.
  | "pharmacy:dispense" // the pharmacy counter: see prescriptions to hand over, with allergies and current medicines. No chart access.
  | "imaging:read"
  | "imaging:write"
  | "imaging:report"
  | "knowledge:read"
  | "knowledge:manage"
  | "portal:self"; // a patient's access to their own record only

const SCHEDULING: Permission[] = ["patients:read", "patients:write", "schedule:read", "schedule:write"];

// Least privilege: administrators run the system but do not open clinical charts.
export const ROLE_PERMISSIONS: Record<UserRole, readonly Permission[]> = {
  ADMIN: ["patients:read", "users:manage", "audit:read", "knowledge:read"], // registration details only: no schedule, no clinical data; what the library quotes is a clinical decision, so physicians manage it
  PHYSICIAN: [...SCHEDULING, "clinical:read", "clinical:write", "meds:prescribe", "notes:write", "notes:sign", "labs:write", "labs:acknowledge", "labs:order", "imaging:read", "imaging:write", "imaging:report", "messages:staff", "ai:use", "fhir:read", "knowledge:read", "knowledge:manage"],
  NURSE: [...SCHEDULING, "clinical:read", "clinical:write", "notes:write", "labs:write", "labs:order", "imaging:read", "imaging:write", "messages:staff", "ai:use", "knowledge:read"],
  MEDICAL_ASSISTANT: ["patients:read", "schedule:read", "schedule:write", "clinical:read", "clinical:write", "knowledge:read"],
  FRONT_DESK: SCHEDULING,
  PATIENT: ["portal:self"],
  LAB_TECH: ["labs:process", "knowledge:read"],
  PHARMACIST: ["pharmacy:dispense", "knowledge:read"],
};

export const hasPermission = (role: UserRole, permission: Permission) => ROLE_PERMISSIONS[role]?.includes(permission) ?? false;

export const ROLE_LABEL: Record<UserRole, string> = {
  ADMIN: "Administrator",
  PHYSICIAN: "Physician",
  NURSE: "Nurse",
  MEDICAL_ASSISTANT: "Medical assistant",
  FRONT_DESK: "Front desk",
  PATIENT: "Patient",
  LAB_TECH: "Laboratory technician",
  PHARMACIST: "Pharmacist",
};
