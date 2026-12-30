-- CreateTable
CREATE TABLE "BillingWaiver" (
    "id" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "sourceRef" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "byName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BillingWaiver_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BillingWaiver_sourceRef_key" ON "BillingWaiver"("sourceRef");

-- CreateIndex
CREATE INDEX "BillingWaiver_patientId_idx" ON "BillingWaiver"("patientId");

-- AddForeignKey
ALTER TABLE "BillingWaiver" ADD CONSTRAINT "BillingWaiver_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

