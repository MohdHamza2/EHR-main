-- Credit notes and refunds against an issued invoice. The invoice keeps running totals of both.
ALTER TABLE "Invoice" ADD COLUMN "creditedPaise" INTEGER NOT NULL DEFAULT 0, ADD COLUMN "refundedPaise" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "InvoiceAdjustment" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "amountPaise" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "method" TEXT,
    "reference" TEXT,
    "createdById" TEXT,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InvoiceAdjustment_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "InvoiceAdjustment_seq_key" ON "InvoiceAdjustment"("seq");
CREATE INDEX "InvoiceAdjustment_invoiceId_idx" ON "InvoiceAdjustment"("invoiceId");
ALTER TABLE "InvoiceAdjustment" ADD CONSTRAINT "InvoiceAdjustment_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
