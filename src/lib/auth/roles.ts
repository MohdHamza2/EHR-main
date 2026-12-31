import type { UserRole } from "@/types";

export type Permission =
  | "patients:read" // demographics and registration data
  | "patients:write"
  | "clinical:read" // the clinical chart
  | "clinical:write" // vitals, problems, allergies, immunizations
  | "meds:prescribe"
  | "meds:administer" // record a prescribed dose as given, held or refused during a hospital stay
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
  | "users:approve" // confirm, as the second person, an account change an administrator asked for
  | "audit:read"
  | "labs:order"
  | "labs:process" // the laboratory bench: see open orders, enter and import results. No chart access.
  | "pharmacy:dispense" // the pharmacy counter: see prescriptions to hand over, with allergies and current medicines. No chart access.
  | "imaging:read"
  | "imaging:write"
  | "imaging:report"
  | "knowledge:read"
  | "knowledge:manage"
  | "inpatient:read" // the bed board and a patient's hospital stay
  | "inpatient:manage" // admit, move between beds, mark a bed ready
  | "inpatient:discharge" // write the discharge summary and end the stay
  | "wards:manage" // create wards, beds and theatres. No patient data.
  | "theatre:read" // the operating theatre list
  | "theatre:manage" // book, move or cancel an operation, and record its three safety pauses
  | "theatre:note" // write, sign and add to an operation note
  | "theatre:paper" // open the printed sheet on how to prepare for an operation, and say that the patient has it or was told: the desk hands papers over without opening the chart
  | "referrals:write"
  | "death:confirm" // a physician or a nurse: one of the two people on every step of a death record must hold this
  | "patients:restrict" // mark a record as restricted, so opening it needs a stated reason
  | "careteam:manage" // name a person on a patient's care team, or take a name off
  | "billing:manage" // invoices and payments: the names of the services billed, never the chart.
  | "billing:prices" // the price list
  | "stock:manage" // pharmacy shelf: receive, adjust, write off
  | "ai:monitor" // AI quality figures: counts and ratings, never the text
  | "portal:self"; // a patient's access to their own record only

const SCHEDULING: Permission[] = ["patients:read", "patients:write", "schedule:read", "schedule:write"];

// Least privilege: administrators run the system but do not open clinical charts.
export const ROLE_PERMISSIONS: Record<UserRole, readonly Permission[]> = {
  ADMIN: ["patients:read", "users:manage", "users:approve", "audit:read", "knowledge:read", "wards:manage", "billing:prices", "ai:monitor"], // registration details only: no schedule, no clinical data; what the library quotes is a clinical decision, so physicians manage it
  PHYSICIAN: [...SCHEDULING, "careteam:manage", "clinical:read", "clinical:write", "meds:prescribe", "meds:administer", "notes:write", "notes:sign", "labs:write", "labs:acknowledge", "labs:order", "users:approve", "death:confirm", "imaging:read", "imaging:write", "imaging:report", "messages:staff", "ai:use", "fhir:read", "knowledge:read", "knowledge:manage", "inpatient:read", "inpatient:manage", "inpatient:discharge", "theatre:read", "theatre:manage", "theatre:note", "theatre:paper", "referrals:write", "patients:restrict", "ai:monitor"],
  NURSE: [...SCHEDULING, "careteam:manage", "clinical:read", "clinical:write", "meds:administer", "notes:write", "labs:write", "labs:order", "imaging:read", "imaging:write", "messages:staff", "ai:use", "knowledge:read", "inpatient:read", "inpatient:manage", "death:confirm", "theatre:read", "theatre:manage", "theatre:paper"],
  MEDICAL_ASSISTANT: ["patients:read", "schedule:read", "schedule:write", "clinical:read", "clinical:write", "knowledge:read", "inpatient:read"],
  FRONT_DESK: [...SCHEDULING, "billing:manage", "theatre:paper"],
  PATIENT: ["portal:self"],
  LAB_TECH: ["labs:process", "knowledge:read"],
  PHARMACIST: ["pharmacy:dispense", "stock:manage", "knowledge:read"],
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
