-- When and how the ABHA number was last checked with ABDM ("practice" is not a real check).
ALTER TABLE "Patient" ADD COLUMN "abhaVerifiedAt" TIMESTAMP(3), ADD COLUMN "abhaVerifiedVia" TEXT;
