-- A dose record names the scheduled time it answers (prescriptions with fixed times of day). Older records have none.
ALTER TABLE "MedicationAdministration" ADD COLUMN "dueAt" TIMESTAMP(3);
