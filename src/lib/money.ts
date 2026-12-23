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
