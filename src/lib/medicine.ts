// Is the pack on the shelf the medicine that was prescribed? Used to offer stock batches at the pharmacy counter and to refuse the wrong one.
// The drug words and the strength (numbers and units) must all agree; case, spacing ("500mg" / "500 mg") and the word for the form are ignored.
// A prescription written without a strength matches nothing, so the pharmacist records the batch by hand instead of being offered a guess.
const FORM = new Set(["tablet", "tablets", "tab", "tabs", "capsule", "capsules", "cap", "caps", "syrup", "suspension", "injection", "inj", "inhaler", "cream", "ointment", "drops", "solution", "sachet", "sachets"]);
const parts = (name: string) => new Set((name.toLowerCase().match(/[a-z]+|\d+(?:\.\d+)?/g) ?? []).filter((t) => !FORM.has(t)).map((t) => (/^\d/.test(t) ? String(Number(t)) : t)));

export function sameMedicine(stockName: string, prescribed: string): boolean {
  const a = parts(stockName), b = parts(prescribed);
  return a.size > 1 && [...a].some((t) => /^\d/.test(t)) && a.size === b.size && [...a].every((t) => b.has(t));
}
