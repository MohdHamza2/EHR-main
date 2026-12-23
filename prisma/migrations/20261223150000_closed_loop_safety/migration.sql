-- AlterTable
ALTER TABLE "User" ADD COLUMN     "passwordResetAt" TIMESTAMP(3),
ADD COLUMN     "passwordResetById" TEXT,
ADD COLUMN     "totpResetAt" TIMESTAMP(3),
ADD COLUMN     "totpResetById" TEXT;

-- CreateTable
CREATE TABLE "UnfiledResult" (
    "id" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "orderId" TEXT,
    "testName" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "facility" TEXT NOT NULL DEFAULT '',
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolvedById" TEXT,
    "resolvedByName" TEXT,
    "resolution" TEXT,

    CONSTRAINT "UnfiledResult_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DoseCheck" (
    "id" TEXT NOT NULL,
    "admissionId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "medicationRequestId" TEXT NOT NULL,
    "requestedById" TEXT NOT NULL,
    "requestedByName" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "checkedById" TEXT,
    "checkedByName" TEXT,
    "checkedAt" TIMESTAMP(3),
    "usedAt" TIMESTAMP(3),

    CONSTRAINT "DoseCheck_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "UnfiledResult_resolvedAt_receivedAt_idx" ON "UnfiledResult"("resolvedAt", "receivedAt");

-- CreateIndex
CREATE INDEX "UnfiledResult_patientId_idx" ON "UnfiledResult"("patientId");

-- CreateIndex
CREATE UNIQUE INDEX "UnfiledResult_messageId_facility_testName_key" ON "UnfiledResult"("messageId", "facility", "testName");

-- CreateIndex
CREATE INDEX "DoseCheck_admissionId_medicationRequestId_requestedAt_idx" ON "DoseCheck"("admissionId", "medicationRequestId", "requestedAt");

-- AddForeignKey
ALTER TABLE "UnfiledResult" ADD CONSTRAINT "UnfiledResult_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DoseCheck" ADD CONSTRAINT "DoseCheck_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "Admission"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

