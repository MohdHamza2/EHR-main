-- A return to a supplier names the supplier in its own column, and the supplier's credit note can be recorded against it.
ALTER TABLE "StockMovement" ADD COLUMN "returnedTo" TEXT;

-- Returns recorded by the previous version carry the supplier at the end of the note, as " (to Name)": move it to the column.
UPDATE "StockMovement"
SET "returnedTo" = substring("note" from '^.* \(to (.*)\)$'),
    "note" = regexp_replace("note", '^(.*) \(to .*\)$', '\1')
WHERE "reason" = 'RETURNED' AND "note" ~ '^.* \(to .*\)$';

CREATE TABLE "SupplierCredit" (
    "id" TEXT NOT NULL,
    "stockMovementId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "amountPaise" INTEGER NOT NULL,
    "receivedOn" TIMESTAMP(3) NOT NULL,
    "byName" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupplierCredit_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SupplierCredit_stockMovementId_key" ON "SupplierCredit"("stockMovementId");
ALTER TABLE "SupplierCredit" ADD CONSTRAINT "SupplierCredit_stockMovementId_fkey" FOREIGN KEY ("stockMovementId") REFERENCES "StockMovement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- What a supplier billed for a purchase order, and when it was paid.
CREATE TABLE "SupplierInvoice" (
    "id" TEXT NOT NULL,
    "purchaseOrderId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "invoiceDate" TIMESTAMP(3) NOT NULL,
    "amountPaise" INTEGER NOT NULL,
    "note" TEXT,
    "byName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paidOn" TIMESTAMP(3),
    "paidReference" TEXT,
    "paidNote" TEXT,
    "paidByName" TEXT,

    CONSTRAINT "SupplierInvoice_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SupplierInvoice_purchaseOrderId_number_key" ON "SupplierInvoice"("purchaseOrderId", "number");
ALTER TABLE "SupplierInvoice" ADD CONSTRAINT "SupplierInvoice_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
