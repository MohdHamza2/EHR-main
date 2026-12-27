-- The nursing care plan of a hospital stay: each need with its aim, what is to be done and how often it is looked at again, and every review of it.
CREATE TABLE "CarePlanItem" (
    "id" TEXT NOT NULL,
    "admissionId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "problem" TEXT NOT NULL,
    "goal" TEXT NOT NULL,
    "interventions" TEXT NOT NULL,
    "reviewHours" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdById" TEXT,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolvedByName" TEXT,

    CONSTRAINT "CarePlanItem_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CarePlanReview" (
    "id" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "progress" TEXT NOT NULL,
    "note" TEXT,
    "byId" TEXT,
    "byName" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CarePlanReview_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CarePlanItem_admissionId_status_idx" ON "CarePlanItem"("admissionId", "status");
CREATE INDEX "CarePlanItem_patientId_idx" ON "CarePlanItem"("patientId");
CREATE INDEX "CarePlanReview_itemId_at_idx" ON "CarePlanReview"("itemId", "at");

ALTER TABLE "CarePlanItem" ADD CONSTRAINT "CarePlanItem_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "Admission"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CarePlanItem" ADD CONSTRAINT "CarePlanItem_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CarePlanReview" ADD CONSTRAINT "CarePlanReview_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "CarePlanItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
