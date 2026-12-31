-- AlterTable
ALTER TABLE "Operation" ADD COLUMN     "preparationOpenedBy" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "preparationPriorAt" TIMESTAMP(3),
ADD COLUMN     "preparationPriorHanded" BOOLEAN NOT NULL DEFAULT false;


-- Backfill: until this version, who opened a sheet since its note was last answered was read from the audit trail; write those openings onto the operation, one name each, in order
UPDATE "Operation" o SET "preparationOpenedBy" = COALESCE((
  SELECT array_agg(a."userName" ORDER BY a."seq") FROM "AuditEvent" a
  WHERE a."resourceId" = o."id" AND a."action" = 'theatre.preparation.print' AND a."userName" IS NOT NULL
    AND a."seq" > COALESCE((SELECT max(p."seq") FROM "AuditEvent" p WHERE p."resourceId" = o."id" AND p."action" = 'theatre.preparation.paper'), 0)
), ARRAY[]::TEXT[])
WHERE o."preparationPrintedAt" IS NOT NULL;
