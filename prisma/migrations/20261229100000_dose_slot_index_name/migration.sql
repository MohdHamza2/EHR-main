-- The one-record-per-dose-time index of 1.6 was created under a name PostgreSQL cut short at 63 characters.
-- It works the same; this gives it the name Prisma expects, so the schema and the database agree exactly.
ALTER INDEX IF EXISTS "MedicationAdministration_admissionId_medicationRequestId_dueAt_" RENAME TO "MedicationAdministration_admissionId_medicationRequestId_du_key";
