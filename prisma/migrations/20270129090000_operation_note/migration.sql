-- The operation note: what the surgeon found and did, written once the operation has begun. A draft until signed; after that only added to.
CREATE TABLE "OperationNote" (
    "id" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "findings" TEXT NOT NULL DEFAULT '',
    "performed" TEXT NOT NULL DEFAULT '',
    "complications" TEXT NOT NULL DEFAULT '',
    "bloodLossMl" INTEGER,
    "specimens" TEXT NOT NULL DEFAULT '',
    "team" TEXT NOT NULL DEFAULT '',
    "plan" TEXT NOT NULL DEFAULT '',
    "authorId" TEXT NOT NULL,
    "authorName" TEXT NOT NULL,
    "signedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OperationNote_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "OperationNoteAddendum" (
    "id" TEXT NOT NULL,
    "noteId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "byId" TEXT NOT NULL,
    "byName" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OperationNoteAddendum_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "OperationNote_operationId_key" ON "OperationNote"("operationId");
CREATE INDEX "OperationNote_patientId_idx" ON "OperationNote"("patientId");
CREATE INDEX "OperationNoteAddendum_noteId_idx" ON "OperationNoteAddendum"("noteId");

ALTER TABLE "OperationNote" ADD CONSTRAINT "OperationNote_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "Operation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OperationNote" ADD CONSTRAINT "OperationNote_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OperationNoteAddendum" ADD CONSTRAINT "OperationNoteAddendum_noteId_fkey" FOREIGN KEY ("noteId") REFERENCES "OperationNote"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
