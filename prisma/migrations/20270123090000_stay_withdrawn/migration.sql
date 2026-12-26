-- A hospital stay entered for the wrong patient is withdrawn, not deleted: status WITHDRAWN, with who, when and why.
ALTER TABLE "Admission" ADD COLUMN "withdrawnAt" TIMESTAMP(3), ADD COLUMN "withdrawnByName" TEXT, ADD COLUMN "withdrawnReason" TEXT;
