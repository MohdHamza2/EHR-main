-- CreateTable
CREATE TABLE "MedicationAdministration" (
    "id" TEXT NOT NULL,
    "admissionId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "medicationRequestId" TEXT NOT NULL,
    "drug" TEXT NOT NULL,
    "instruction" TEXT,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedById" TEXT,
    "recordedByName" TEXT NOT NULL,

    CONSTRAINT "MedicationAdministration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FluidEntry" (
    "id" TEXT NOT NULL,
    "admissionId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "volumeMl" INTEGER NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedById" TEXT,
    "recordedByName" TEXT NOT NULL,

    CONSTRAINT "FluidEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MedicationAdministration_admissionId_recordedAt_idx" ON "MedicationAdministration"("admissionId", "recordedAt");

-- CreateIndex
CREATE INDEX "MedicationAdministration_medicationRequestId_recordedAt_idx" ON "MedicationAdministration"("medicationRequestId", "recordedAt");

-- CreateIndex
CREATE INDEX "FluidEntry_admissionId_at_idx" ON "FluidEntry"("admissionId", "at");

-- AddForeignKey
ALTER TABLE "MedicationAdministration" ADD CONSTRAINT "MedicationAdministration_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "Admission"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MedicationAdministration" ADD CONSTRAINT "MedicationAdministration_medicationRequestId_fkey" FOREIGN KEY ("medicationRequestId") REFERENCES "MedicationRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FluidEntry" ADD CONSTRAINT "FluidEntry_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "Admission"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

