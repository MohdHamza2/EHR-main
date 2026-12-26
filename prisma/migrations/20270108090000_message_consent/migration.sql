-- What each patient said about reminders by SMS or WhatsApp. A row is added for every answer and its content never changes;
-- the row it replaces is stamped. A reminder sent by message points at the answer it relied on.
CREATE TABLE "MessageConsent" (
    "id" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "granted" BOOLEAN NOT NULL,
    "number" TEXT,
    "method" TEXT NOT NULL,
    "givenBy" TEXT,
    "notice" TEXT NOT NULL,
    "byId" TEXT,
    "byName" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "replacedAt" TIMESTAMP(3),

    CONSTRAINT "MessageConsent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "MessageConsent_patientId_channel_idx" ON "MessageConsent"("patientId", "channel");
ALTER TABLE "MessageConsent" ADD CONSTRAINT "MessageConsent_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AppointmentReminder" ADD COLUMN "consentId" TEXT;
ALTER TABLE "AppointmentReminder" ADD CONSTRAINT "AppointmentReminder_consentId_fkey" FOREIGN KEY ("consentId") REFERENCES "MessageConsent"("id") ON DELETE SET NULL ON UPDATE CASCADE;
