-- AlterTable
ALTER TABLE "MedicationRequest" ADD COLUMN     "asNeeded" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "doseAmount" DOUBLE PRECISION,
ADD COLUMN     "doseUnit" TEXT,
ADD COLUMN     "durationDays" INTEGER,
ADD COLUMN     "frequency" TEXT,
ADD COLUMN     "genericName" TEXT,
ADD COLUMN     "highAlert" BOOLEAN,
ADD COLUMN     "highAlertBasis" TEXT,
ADD COLUMN     "minIntervalHours" INTEGER,
ADD COLUMN     "route" TEXT,
ADD COLUMN     "scheduledTimes" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "AccountRequest" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "requestedById" TEXT NOT NULL,
    "requestedByName" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "passwordHash" TEXT,
    "sealedHalf" TEXT,
    "openKey" TEXT,
    "decidedById" TEXT,
    "decidedByName" TEXT,
    "decidedAt" TIMESTAMP(3),
    "outcome" TEXT,

    CONSTRAINT "AccountRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MedicineName" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "generic" TEXT NOT NULL,
    "highAlert" BOOLEAN NOT NULL DEFAULT false,
    "source" TEXT NOT NULL DEFAULT 'clinic',
    "addedByName" TEXT NOT NULL,
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MedicineName_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LabReport" (
    "id" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "orderId" TEXT,
    "kind" TEXT NOT NULL,
    "testName" TEXT NOT NULL,
    "specimen" TEXT,
    "status" TEXT NOT NULL DEFAULT 'FINAL',
    "text" TEXT NOT NULL,
    "isolates" JSONB NOT NULL DEFAULT '[]',
    "flagged" BOOLEAN NOT NULL DEFAULT false,
    "collectedAt" TIMESTAMP(3),
    "reportedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "performingLab" TEXT,
    "sourceKey" TEXT,
    "recordedById" TEXT,
    "recordedByName" TEXT NOT NULL,
    "acknowledgedAt" TIMESTAMP(3),
    "acknowledgedById" TEXT,
    "acknowledgedByName" TEXT,
    "acknowledgeNote" TEXT,

    CONSTRAINT "LabReport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AccountRequest_openKey_key" ON "AccountRequest"("openKey");

-- CreateIndex
CREATE INDEX "AccountRequest_decidedAt_requestedAt_idx" ON "AccountRequest"("decidedAt", "requestedAt");

-- CreateIndex
CREATE INDEX "AccountRequest_userId_kind_idx" ON "AccountRequest"("userId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "MedicineName_name_key" ON "MedicineName"("name");

-- CreateIndex
CREATE UNIQUE INDEX "LabReport_sourceKey_key" ON "LabReport"("sourceKey");

-- CreateIndex
CREATE INDEX "LabReport_acknowledgedAt_reportedAt_idx" ON "LabReport"("acknowledgedAt", "reportedAt");

-- CreateIndex
CREATE INDEX "LabReport_patientId_reportedAt_idx" ON "LabReport"("patientId", "reportedAt");

-- AddForeignKey
ALTER TABLE "LabReport" ADD CONSTRAINT "LabReport_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

