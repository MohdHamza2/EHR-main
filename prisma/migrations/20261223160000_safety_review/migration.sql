-- DropIndex
DROP INDEX "UnfiledResult_messageId_facility_testName_key";

-- AlterTable
ALTER TABLE "MedicationAdministration" ADD COLUMN     "secondCheck" TEXT;

-- AlterTable
ALTER TABLE "UnfiledResult" ADD COLUMN     "position" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE UNIQUE INDEX "UnfiledResult_messageId_facility_patientId_position_key" ON "UnfiledResult"("messageId", "facility", "patientId", "position");

