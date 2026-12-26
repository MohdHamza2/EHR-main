-- The attending physician of a stay, by account. Older stays keep the name only, and are still matched by it.
ALTER TABLE "Admission" ADD COLUMN "attendingId" TEXT;
