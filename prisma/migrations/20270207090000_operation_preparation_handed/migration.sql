-- AlterTable
ALTER TABLE "Operation" ADD COLUMN     "preparationHanded" BOOLEAN NOT NULL DEFAULT false;

-- Backfill: before this version "the patient has the new sheet" was the one way staff said a sheet was handed over; where that is the last thing said, it stays said
UPDATE "Operation" o SET "preparationHanded" = true
WHERE o."preparationPrintedAt" IS NOT NULL
  AND (SELECT a."outcomeDescription" FROM "AuditEvent" a WHERE a."resourceId" = o."id" AND a."action" = 'theatre.preparation.paper' ORDER BY a."seq" DESC LIMIT 1) = 'new sheet handed over';
