-- Backfill
-- Words removed while a sheet was out, before the stamp existed: things stand as they do since that sheet was opened, so a call recorded from now on is shown.
UPDATE "Operation" SET "preparationUnsetAt" = "preparationPrintedAt" WHERE "preparation" IS NULL AND "preparationPrintedAt" IS NOT NULL AND "preparationUnsetAt" IS NULL;
