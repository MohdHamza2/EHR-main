-- CreateTable
CREATE TABLE "PreparationCall" (
    "id" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "note" TEXT,
    "byId" TEXT,
    "byName" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PreparationCall_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PreparationCall_operationId_at_idx" ON "PreparationCall"("operationId", "at");

-- AddForeignKey
ALTER TABLE "PreparationCall" ADD CONSTRAINT "PreparationCall_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "Operation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

