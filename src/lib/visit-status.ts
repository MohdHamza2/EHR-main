/** The steps a visit can take and the word on the button, for the schedule screen and for the server alike. */
export const VISIT_STEPS: Record<string, [status: string, label: string][]> = {
  REQUESTED: [["CANCELLED", "Decline"]], // giving a request a time is its own step, with a clinician and a clash check
  BOOKED: [["ARRIVED", "Arrived"], ["NOSHOW", "No-show"], ["CANCELLED", "Cancel"]],
  ARRIVED: [["FULFILLED", "Visit done"], ["BOOKED", "Not arrived"], ["CANCELLED", "Cancel"]], // a wrong click is put right
  NOSHOW: [["BOOKED", "Undo no-show"]],
  CANCELLED: [["BOOKED", "Book again"]],
  // FULFILLED: nothing. A visit that was held stays held: it is the record that the patient came, and what the bill rests on.
};

export const canStep = (from: string, to: string) => !!VISIT_STEPS[from]?.some(([status]) => status === to);

export const VISIT_WORDS: Record<string, string> = { REQUESTED: "a request", BOOKED: "booked", ARRIVED: "marked as arrived", FULFILLED: "done", CANCELLED: "cancelled", NOSHOW: "a no-show" };
