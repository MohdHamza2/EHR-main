-- Operating theatre lists: the theatres (rooms), and each operation booked in one, with the three safety pauses recorded as they are made.
CREATE TABLE "Theatre" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Theatre_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Operation" (
    "id" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "theatreId" TEXT NOT NULL,
    "procedure" TEXT NOT NULL,
    "side" TEXT NOT NULL,
    "anaesthesia" TEXT NOT NULL,
    "surgeonId" TEXT NOT NULL,
    "surgeonName" TEXT NOT NULL,
    "start" TIMESTAMP(3) NOT NULL,
    "minutes" INTEGER NOT NULL,
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'BOOKED',
    "bookedById" TEXT,
    "bookedByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "signInAt" TIMESTAMP(3),
    "signInByName" TEXT,
    "timeOutAt" TIMESTAMP(3),
    "timeOutByName" TEXT,
    "signOutAt" TIMESTAMP(3),
    "signOutByName" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelledByName" TEXT,
    "cancelReason" TEXT,

    CONSTRAINT "Operation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Theatre_name_key" ON "Theatre"("name");
CREATE INDEX "Operation_theatreId_start_idx" ON "Operation"("theatreId", "start");
CREATE INDEX "Operation_patientId_start_idx" ON "Operation"("patientId", "start");
CREATE INDEX "Operation_surgeonId_start_idx" ON "Operation"("surgeonId", "start");

ALTER TABLE "Operation" ADD CONSTRAINT "Operation_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Operation" ADD CONSTRAINT "Operation_theatreId_fkey" FOREIGN KEY ("theatreId") REFERENCES "Theatre"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
