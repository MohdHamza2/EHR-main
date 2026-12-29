-- CreateTable
CREATE TABLE "OperationCount" (
    "id" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "swabs" INTEGER NOT NULL,
    "sharps" INTEGER NOT NULL,
    "instruments" INTEGER NOT NULL,
    "withName" TEXT NOT NULL,
    "note" TEXT,
    "byId" TEXT NOT NULL,
    "byName" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidedAt" TIMESTAMP(3),
    "voidedByName" TEXT,
    "voidReason" TEXT,

    CONSTRAINT "OperationCount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OperationImplant" (
    "id" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "manufacturer" TEXT NOT NULL,
    "lot" TEXT NOT NULL,
    "serial" TEXT,
    "expiresOn" DATE,
    "site" TEXT,
    "byId" TEXT NOT NULL,
    "byName" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidedAt" TIMESTAMP(3),
    "voidedByName" TEXT,
    "voidReason" TEXT,

    CONSTRAINT "OperationImplant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OperationCount_operationId_at_idx" ON "OperationCount"("operationId", "at");

-- CreateIndex
CREATE INDEX "OperationImplant_operationId_idx" ON "OperationImplant"("operationId");

-- AddForeignKey
ALTER TABLE "OperationCount" ADD CONSTRAINT "OperationCount_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "Operation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OperationImplant" ADD CONSTRAINT "OperationImplant_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "Operation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

