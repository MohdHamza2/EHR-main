-- AlterTable
ALTER TABLE "Operation" ADD COLUMN     "preparation" TEXT,
ADD COLUMN     "preparationAt" TIMESTAMP(3),
ADD COLUMN     "preparationByName" TEXT,
ADD COLUMN     "preparationFor" TIMESTAMP(3);

