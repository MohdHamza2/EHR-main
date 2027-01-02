-- A scan file too large for one request arrives in pieces, held here until the file is joined and filed (1.45.0).
-- CreateTable
CREATE TABLE "ScanUploadPiece" (
    "id" TEXT NOT NULL,
    "uploaderId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "uploadId" TEXT NOT NULL,
    "index" INTEGER NOT NULL,
    "bytes" BYTEA NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScanUploadPiece_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ScanUploadPiece_createdAt_idx" ON "ScanUploadPiece"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ScanUploadPiece_uploaderId_uploadId_index_key" ON "ScanUploadPiece"("uploaderId", "uploadId", "index");

