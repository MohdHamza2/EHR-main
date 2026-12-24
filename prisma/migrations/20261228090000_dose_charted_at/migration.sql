-- When a dose record was written. "recordedAt" stays the time it happened: the two differ only when a dose is charted late.
ALTER TABLE "MedicationAdministration" ADD COLUMN "chartedAt" TIMESTAMP(3);
UPDATE "MedicationAdministration" SET "chartedAt" = "recordedAt";
ALTER TABLE "MedicationAdministration" ALTER COLUMN "chartedAt" SET NOT NULL, ALTER COLUMN "chartedAt" SET DEFAULT CURRENT_TIMESTAMP;
