-- A keyed fingerprint of each stored scan file or picture, taken when it is filed and checked before it is shown.
-- Files filed before this have none: the app takes theirs once, at its first start on this version, and records that in
-- the audit trail. After that a file without a fingerprint is refused.
ALTER TABLE "ImagingImage" ADD COLUMN "seal" TEXT;
