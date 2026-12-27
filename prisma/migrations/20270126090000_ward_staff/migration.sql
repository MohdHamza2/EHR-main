-- The nurses who work on a ward. With CARE_TEAM_ACCESS on, a ward that has a roster opens its patients' charts to those nurses only;
-- a ward with no roster keeps the rule it had: every nurse.
CREATE TABLE "WardStaff" (
    "id" TEXT NOT NULL,
    "wardId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "addedById" TEXT NOT NULL,
    "addedByName" TEXT NOT NULL,
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WardStaff_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WardStaff_wardId_userId_key" ON "WardStaff"("wardId", "userId");
CREATE INDEX "WardStaff_userId_idx" ON "WardStaff"("userId");

ALTER TABLE "WardStaff" ADD CONSTRAINT "WardStaff_wardId_fkey" FOREIGN KEY ("wardId") REFERENCES "Ward"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WardStaff" ADD CONSTRAINT "WardStaff_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
