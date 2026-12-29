-- The anaesthetic record of an operation: the assessment before it, what was given, and the care to follow. A draft until signed; after that only added to.
CREATE TABLE "AnaestheticRecord" (
    "id" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "asaClass" INTEGER,
    "asaEmergency" BOOLEAN NOT NULL DEFAULT false,
    "assessment" TEXT NOT NULL DEFAULT '',
    "technique" TEXT NOT NULL DEFAULT '',
    "airway" TEXT NOT NULL DEFAULT '',
    "drugs" TEXT NOT NULL DEFAULT '',
    "events" TEXT NOT NULL DEFAULT '',
    "startedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "recovery" TEXT NOT NULL DEFAULT '',
    "authorId" TEXT NOT NULL,
    "authorName" TEXT NOT NULL,
    "signedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AnaestheticRecord_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AnaestheticAddendum" (
    "id" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "byId" TEXT NOT NULL,
    "byName" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnaestheticAddendum_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AnaestheticRecord_operationId_key" ON "AnaestheticRecord"("operationId");
CREATE INDEX "AnaestheticRecord_patientId_idx" ON "AnaestheticRecord"("patientId");
CREATE INDEX "AnaestheticAddendum_recordId_idx" ON "AnaestheticAddendum"("recordId");

ALTER TABLE "AnaestheticRecord" ADD CONSTRAINT "AnaestheticRecord_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "Operation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AnaestheticRecord" ADD CONSTRAINT "AnaestheticRecord_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AnaestheticAddendum" ADD CONSTRAINT "AnaestheticAddendum_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "AnaestheticRecord"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
