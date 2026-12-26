-- A death on the record and each later change to it: recorded by one person, decided by a different one.
CREATE TABLE "DeathRecord" (
    "id" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "diedAt" TIMESTAMP(3),
    "timeKnown" BOOLEAN NOT NULL DEFAULT false,
    "source" TEXT,
    "note" TEXT NOT NULL,
    "requestedById" TEXT NOT NULL,
    "requestedByName" TEXT NOT NULL,
    "requestedByClinical" BOOLEAN NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "openKey" TEXT,
    "decidedById" TEXT,
    "decidedByName" TEXT,
    "decidedAt" TIMESTAMP(3),
    "outcome" TEXT,
    "closedUserIds" TEXT[],
    "cancelledVisitIds" TEXT[],

    CONSTRAINT "DeathRecord_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DeathRecord_openKey_key" ON "DeathRecord"("openKey");
CREATE INDEX "DeathRecord_patientId_requestedAt_idx" ON "DeathRecord"("patientId", "requestedAt");
CREATE INDEX "DeathRecord_decidedAt_idx" ON "DeathRecord"("decidedAt");

ALTER TABLE "DeathRecord" ADD CONSTRAINT "DeathRecord_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Before 1.11.0 a hospital stay ended as "died" left the patient's own record unmarked. Mark those now, with the time the
-- latest such stay ended, so the patient's record alone says who has died and the recall list no longer has to read old stays.
-- A patient admitted again, or seen at a visit, after that moment is not decided here: see the last statement.
UPDATE "Patient" p
SET "deceasedBoolean" = true, "dateOfDeath" = COALESCE(p."dateOfDeath", a."at")
FROM (SELECT "patientId", MAX("dischargedAt") AS "at" FROM "Admission" WHERE "disposition" = 'DIED' AND "dischargedAt" IS NOT NULL GROUP BY "patientId") a
WHERE a."patientId" = p."id" AND (p."deceasedBoolean" = false OR p."dateOfDeath" IS NULL)
  AND NOT EXISTS (SELECT 1 FROM "DeathRecord" d WHERE d."patientId" = p."id")
  AND NOT EXISTS (SELECT 1 FROM "Admission" x WHERE x."patientId" = p."id" AND x."admittedAt" > a."at")
  AND NOT EXISTS (SELECT 1 FROM "Appointment" v WHERE v."patientId" = p."id" AND v."status" IN ('ARRIVED', 'FULFILLED') AND v."start" > a."at");

-- Every death already on the record gets what a confirmed death now gets: the portal account closed with its sessions
-- ended, and visits still to come cancelled. One row says what the upgrade closed, so taking the death back reopens exactly
-- that. Not where the record also shows the patient admitted or seen after the date of death: see the last statement.
WITH dead AS (
  SELECT p."id", p."dateOfDeath" FROM "Patient" p
  WHERE p."dateOfDeath" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "DeathRecord" d WHERE d."patientId" = p."id")
    AND NOT EXISTS (SELECT 1 FROM "Admission" x WHERE x."patientId" = p."id" AND x."admittedAt" > p."dateOfDeath")
    AND NOT EXISTS (SELECT 1 FROM "Appointment" v WHERE v."patientId" = p."id" AND v."status" IN ('ARRIVED', 'FULFILLED') AND v."start" > p."dateOfDeath")
), shut AS (
  UPDATE "User" u SET "isActive" = false, "sessionVersion" = u."sessionVersion" + 1
  FROM dead WHERE u."patientId" = dead."id" AND u."role" = 'PATIENT' AND u."isActive"
  RETURNING u."id", u."patientId"
), gone AS (
  UPDATE "Appointment" v SET "status" = 'CANCELLED'
  FROM dead WHERE v."patientId" = dead."id" AND (v."status" = 'REQUESTED' OR (v."status" = 'BOOKED' AND v."start" > CURRENT_TIMESTAMP))
  RETURNING v."id", v."patientId"
)
INSERT INTO "DeathRecord" ("id", "patientId", "kind", "diedAt", "timeKnown", "source", "note", "requestedById", "requestedByName", "requestedByClinical", "decidedByName", "decidedAt", "outcome", "closedUserIds", "cancelledVisitIds")
SELECT 'upgrade-' || dead."id", dead."id", 'DEATH', dead."dateOfDeath", true, 'WARD', 'On the record before version 1.12, when one person ending a hospital stay as died was enough.',
  'upgrade', 'one person, before version 1.12', true, 'nobody: carried over by the upgrade', CURRENT_TIMESTAMP, 'CONFIRMED',
  COALESCE((SELECT array_agg(shut."id") FROM shut WHERE shut."patientId" = dead."id"), '{}'),
  COALESCE((SELECT array_agg(gone."id") FROM gone WHERE gone."patientId" = dead."id"), '{}')
FROM dead;

-- What is left contradicts itself: a date of death, or a stay ended as died, and the patient admitted or seen afterwards.
-- The upgrade cannot tell which is wrong, and nobody is passed over in silence: the date comes off the patient's record and
-- onto a step that waits for a physician or a nurse. Until they decide, reminders stop; the portal and visits are left alone.
WITH odd AS (
  SELECT p."id", COALESCE(p."dateOfDeath", a."at") AS "at" FROM "Patient" p
  LEFT JOIN (SELECT "patientId", MAX("dischargedAt") AS "at" FROM "Admission" WHERE "disposition" = 'DIED' AND "dischargedAt" IS NOT NULL GROUP BY "patientId") a ON a."patientId" = p."id"
  WHERE (p."dateOfDeath" IS NOT NULL OR a."at" IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM "DeathRecord" d WHERE d."patientId" = p."id")
), flagged AS (
  UPDATE "Patient" p SET "deceasedBoolean" = true, "dateOfDeath" = NULL FROM odd WHERE p."id" = odd."id" RETURNING p."id"
)
INSERT INTO "DeathRecord" ("id", "patientId", "kind", "diedAt", "timeKnown", "source", "note", "requestedById", "requestedByName", "requestedByClinical", "openKey", "closedUserIds", "cancelledVisitIds")
SELECT 'upgrade-' || odd."id", odd."id", 'DEATH', odd."at", true, 'WARD', 'The record showed this patient as having died, and also as admitted or seen after that. Refuse this if the patient is alive. If the patient has died, refuse it and record the death with the right date.',
  'upgrade', 'the upgrade to version 1.12', false, odd."id", '{}', '{}'
FROM odd JOIN flagged ON flagged."id" = odd."id";
