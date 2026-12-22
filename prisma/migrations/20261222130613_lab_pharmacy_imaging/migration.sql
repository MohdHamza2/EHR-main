-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "UserRole" ADD VALUE 'LAB_TECH';
ALTER TYPE "UserRole" ADD VALUE 'PHARMACIST';

-- AlterTable
ALTER TABLE "LabResult" ADD COLUMN     "orderId" TEXT,
ADD COLUMN     "sourceMessageId" TEXT;

-- CreateTable
CREATE TABLE "LabOrder" (
    "id" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "tests" TEXT[],
    "priority" TEXT NOT NULL DEFAULT 'ROUTINE',
    "status" TEXT NOT NULL DEFAULT 'ORDERED',
    "reason" TEXT,
    "orderedById" TEXT,
    "orderedByName" TEXT NOT NULL,
    "orderedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "collectedAt" TIMESTAMP(3),
    "collectedByName" TEXT,
    "resultedAt" TIMESTAMP(3),

    CONSTRAINT "LabOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Dispense" (
    "id" TEXT NOT NULL,
    "medicationRequestId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "quantity" TEXT NOT NULL,
    "batchNumber" TEXT,
    "note" TEXT,
    "dispensedById" TEXT,
    "dispensedByName" TEXT NOT NULL,
    "dispensedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Dispense_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImagingStudy" (
    "id" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "modality" TEXT NOT NULL,
    "bodyPart" TEXT NOT NULL,
    "indication" TEXT,
    "performedAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'AWAITING_REPORT',
    "findings" TEXT,
    "impression" TEXT,
    "aiDrafted" BOOLEAN NOT NULL DEFAULT false,
    "reportedById" TEXT,
    "reportedByName" TEXT,
    "reportedAt" TIMESTAMP(3),
    "uploadedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImagingStudy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImagingImage" (
    "id" TEXT NOT NULL,
    "studyId" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "bytes" BYTEA NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImagingImage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LabOrder_status_orderedAt_idx" ON "LabOrder"("status", "orderedAt");

-- CreateIndex
CREATE INDEX "LabOrder_patientId_idx" ON "LabOrder"("patientId");

-- CreateIndex
CREATE INDEX "Dispense_medicationRequestId_idx" ON "Dispense"("medicationRequestId");

-- CreateIndex
CREATE INDEX "Dispense_patientId_idx" ON "Dispense"("patientId");

-- CreateIndex
CREATE INDEX "ImagingStudy_patientId_performedAt_idx" ON "ImagingStudy"("patientId", "performedAt");

-- CreateIndex
CREATE INDEX "ImagingStudy_status_idx" ON "ImagingStudy"("status");

-- CreateIndex
CREATE INDEX "ImagingImage_studyId_idx" ON "ImagingImage"("studyId");

-- CreateIndex
CREATE INDEX "LabResult_sourceMessageId_idx" ON "LabResult"("sourceMessageId");

-- AddForeignKey
ALTER TABLE "LabOrder" ADD CONSTRAINT "LabOrder_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Dispense" ADD CONSTRAINT "Dispense_medicationRequestId_fkey" FOREIGN KEY ("medicationRequestId") REFERENCES "MedicationRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImagingStudy" ADD CONSTRAINT "ImagingStudy_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImagingImage" ADD CONSTRAINT "ImagingImage_studyId_fkey" FOREIGN KEY ("studyId") REFERENCES "ImagingStudy"("id") ON DELETE CASCADE ON UPDATE CASCADE;

