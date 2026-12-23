import { describe, expect, it } from "vitest";
import { invoiceNumber, rupees, toPaise } from "./money";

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
