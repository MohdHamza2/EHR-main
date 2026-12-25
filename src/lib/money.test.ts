import { describe, expect, it } from "vitest";
import { invoiceNumber, rupees, toPaise, adjustmentNumber, invoiceBalance, invoiceMatch } from "./money";

describe("money", () => {
  it("reads amounts exactly", () => {
    expect(toPaise("250")).toBe(25000);
    expect(toPaise("250.5")).toBe(25050);
    expect(toPaise("1,250.50")).toBe(125050);
    expect(toPaise("₹ 0.07")).toBe(7);
    expect(toPaise("19.99")).toBe(1999); // 19.99 * 100 is 1998.9999999999998 in floating point
  });
  it("refuses what is not an amount", () => {
    for (const bad of ["", "abc", "-5", "1.234", "1e3", "12.", ".5", "999999999", null, undefined]) expect(toPaise(bad)).toBeNull();
  });
  it("prints rupees and invoice numbers", () => {
    expect(rupees(125050)).toBe("₹1,250.50");
    expect(rupees(0)).toBe("₹0.00");
    expect(invoiceNumber(42)).toBe("INV-000042");
  });
});

describe("where an invoice stands after credit notes and refunds", () => {
  const inv = { totalPaise: 100_000, paidPaise: 0, creditedPaise: 0, refundedPaise: 0 };
  it("owes the total less credits less what the clinic holds, and never both owes and can refund", () => {
    expect(invoiceBalance(inv)).toEqual({ net: 100_000, held: 0, owed: 100_000, refundable: 0 });
    expect(invoiceBalance({ ...inv, paidPaise: 40_000 })).toMatchObject({ owed: 60_000, refundable: 0 });
    expect(invoiceBalance({ ...inv, paidPaise: 100_000, creditedPaise: 25_000 })).toMatchObject({ net: 75_000, owed: 0, refundable: 25_000 });
    expect(invoiceBalance({ ...inv, paidPaise: 100_000, creditedPaise: 25_000, refundedPaise: 25_000 })).toMatchObject({ held: 75_000, owed: 0, refundable: 0 });
    expect(invoiceBalance({ ...inv, paidPaise: 100_000, creditedPaise: 100_000, refundedPaise: 100_000 })).toEqual({ net: 0, held: 0, owed: 0, refundable: 0 });
    for (const paid of [0, 30_000, 100_000]) for (const credited of [0, 30_000, 100_000]) { const b = invoiceBalance({ ...inv, paidPaise: paid, creditedPaise: credited }); expect(Math.min(b.owed, b.refundable)).toBe(0); expect(b.owed - b.refundable).toBe(b.net - b.held); }
  });
  it("numbers credit notes and refunds apart", () => {
    expect([adjustmentNumber("CREDIT", 7), adjustmentNumber("REFUND", 12)]).toEqual(["CN-000007", "RF-000012"]);
  });
});

describe("a supplier's invoices against what arrived", () => {
  const lines = [{ receivedQuantity: 6, unitPricePaise: 2000 }, { receivedQuantity: 0, unitPricePaise: 0 }]; // 4 of the first line and all of the second have not arrived
  it("expects received units at the order's cost, not what was ordered", () => {
    expect(invoiceMatch(lines, [])).toEqual({ expected: 12_000, billed: 0, difference: -12_000, unpriced: 0 });
    expect(invoiceMatch(lines, [{ amountPaise: 12_000 }])).toMatchObject({ difference: 0 });
    expect(invoiceMatch(lines, [{ amountPaise: 7_000 }, { amountPaise: 10_000 }]), "two invoices add up").toMatchObject({ billed: 17_000, difference: 5_000 });
  });
  it("counts lines that arrived with no cost, which cannot be checked", () => {
    expect(invoiceMatch([...lines, { receivedQuantity: 3, unitPricePaise: 0 }], [{ amountPaise: 12_000 }])).toMatchObject({ difference: 0, unpriced: 1 });
  });
});
