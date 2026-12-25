// Money is held as whole paise so sums never drift. These two functions are the only way in and out.

export const rupees = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** "1,250.50" becomes 125050. Anything that is not a plain positive amount with at most two decimals is refused (null), never rounded. */
export function toPaise(input: unknown): number | null {
  const s = String(input ?? "").replace(/[₹,\s]/g, "");
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(s)) return null;
  const [whole, part = ""] = s.split(".");
  return Number(whole) * 100 + Number(part.padEnd(2, "0"));
}

export const invoiceNumber = (seq: number) => `INV-${String(seq).padStart(6, "0")}`;
export const orderNumber = (seq: number) => `PO-${String(seq).padStart(6, "0")}`;
export const adjustmentNumber = (kind: string, seq: number) => `${kind === "REFUND" ? "RF" : "CN"}-${String(seq).padStart(6, "0")}`;

/**
 * Where an invoice stands. `net` is the total less credit notes; `held` is what was paid less what was handed back.
 * `owed` is what the patient still has to pay; `refundable` is what the clinic holds beyond what is due. One of the two is always zero.
 */
export function invoiceBalance(i: { totalPaise: number; paidPaise: number; creditedPaise: number; refundedPaise: number }) {
  const net = i.totalPaise - i.creditedPaise, held = i.paidPaise - i.refundedPaise;
  return { net, held, owed: Math.max(net - held, 0), refundable: Math.max(held - net, 0) };
}

/**
 * A supplier's invoices for an order against what actually arrived: `expected` is the received units at the order's
 * cost, `difference` is billed minus expected (more than zero: billed for more than arrived). `unpriced` counts
 * received lines with no cost on the order, which cannot be checked.
 */
export function invoiceMatch(lines: { receivedQuantity: number; unitPricePaise: number }[], invoices: { amountPaise: number }[]) {
  const expected = lines.reduce((n, l) => n + l.receivedQuantity * l.unitPricePaise, 0), billed = invoices.reduce((n, i) => n + i.amountPaise, 0);
  return { expected, billed, difference: billed - expected, unpriced: lines.filter((l) => l.receivedQuantity > 0 && !l.unitPricePaise).length };
}
