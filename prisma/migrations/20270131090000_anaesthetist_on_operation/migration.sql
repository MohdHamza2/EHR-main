-- The physician giving the anaesthetic of an operation, when one is named, and who named them.
ALTER TABLE "Operation" ADD COLUMN "anaesthetistId" TEXT,
ADD COLUMN "anaesthetistName" TEXT,
ADD COLUMN "anaesthetistById" TEXT;

CREATE INDEX "Operation_anaesthetistId_start_idx" ON "Operation"("anaesthetistId", "start");
