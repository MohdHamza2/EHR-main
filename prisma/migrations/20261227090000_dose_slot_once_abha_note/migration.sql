-- One record for one fixed dose time of a prescription in a stay. Records with no fixed time (dueAt null) are not limited:
-- PostgreSQL treats nulls as distinct. dueAt was added in the previous migration of this release, so no older rows can clash.
CREATE UNIQUE INDEX "MedicationAdministration_admissionId_medicationRequestId_dueAt_key" ON "MedicationAdministration"("admissionId", "medicationRequestId", "dueAt");

-- What an ABHA check found to differ from the registration, kept so it is still shown after the page is reloaded.
ALTER TABLE "Patient" ADD COLUMN "abhaCheckNote" TEXT;
