-- A patient contacted because a visit is due: a continuing medicine running out, or overdue care. One row per call or message.
CREATE TABLE "RecallContact" (
    "id" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "reasons" TEXT[],
    "outcome" TEXT NOT NULL,
    "consentId" TEXT,
    "note" TEXT,
    "byId" TEXT,
    "byName" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RecallContact_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "RecallContact_patientId_at_idx" ON "RecallContact"("patientId", "at");

ALTER TABLE "RecallContact" ADD CONSTRAINT "RecallContact_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RecallContact" ADD CONSTRAINT "RecallContact_consentId_fkey" FOREIGN KEY ("consentId") REFERENCES "MessageConsent"("id") ON DELETE SET NULL ON UPDATE CASCADE;
