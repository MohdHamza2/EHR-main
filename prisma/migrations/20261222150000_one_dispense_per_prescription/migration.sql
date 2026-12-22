-- DropIndex
DROP INDEX "Dispense_medicationRequestId_idx";

-- CreateIndex
CREATE UNIQUE INDEX "Dispense_medicationRequestId_key" ON "Dispense"("medicationRequestId");

