// The nursing care plan of a hospital stay. Words and timing only: what a need is, what is done about it and whether it is getting
// better are the nurse's own judgement, written in the nurse's own words. Nothing here scores a patient.

/** How often a need is looked at again. The nurse chooses; nothing is implied about what any one patient requires. */
export const REVIEW_EVERY = { 8: "every shift (8 hours)", 12: "twice a day", 24: "once a day", 72: "every 3 days" } as const;
export type ReviewHours = keyof typeof REVIEW_EVERY;
export const REVIEW_HOURS = Object.keys(REVIEW_EVERY).map(Number) as ReviewHours[];

/** What a review found. The last two close the need. */
export const PROGRESS = { BETTER: "Improving", SAME: "No change", WORSE: "Worse", MET: "Aim met: close this need", STOPPED: "No longer needed: close" } as const;
export type Progress = keyof typeof PROGRESS;
export const closes = (p: Progress) => p === "MET" || p === "STOPPED";
/** A worse patient, or a need dropped before its aim was met, is explained in a few words. */
export const needsNote = (p: Progress) => p === "WORSE" || p === "STOPPED";
export const PROGRESS_SHORT: Record<Progress, string> = { BETTER: "improving", SAME: "no change", WORSE: "worse", MET: "aim met", STOPPED: "no longer needed" };

/** Everyday words to start from. Plain language on purpose: this is not a coded list of nursing diagnoses. */
export const COMMON_NEEDS = ["Pain", "Risk of falling", "Skin at risk of pressure sores", "Breathlessness", "Eating and drinking too little", "Wound care", "Confusion", "Help needed to move", "Care of an IV line", "Care of a urinary catheter", "Blood sugar control", "Anxiety or low mood"];

/** How a need reads as a FHIR CarePlan. A need still open when its stay ended was not completed: it stopped with the stay. */
export function fhirPlanStatus(item: { status: string; lastProgress?: string | null }, stayStatus: string) {
  if (stayStatus === "WITHDRAWN") return { status: "entered-in-error", activity: "entered-in-error" } as const;
  if (item.status !== "ACTIVE") return item.lastProgress === "STOPPED" ? ({ status: "revoked", activity: "stopped" } as const) : ({ status: "completed", activity: "completed" } as const);
  return stayStatus === "ADMITTED" ? ({ status: "active", activity: "in-progress" } as const) : ({ status: "revoked", activity: "stopped" } as const);
}

/** When a need is next due a look, and whether that time has passed. A closed need is never due. */
export function reviewDue(item: { status: string; createdAt: Date; reviewHours: number; lastReviewAt?: Date | null }, now = new Date()): { dueAt: Date; overdue: boolean } | null {
  if (item.status !== "ACTIVE") return null;
  const dueAt = new Date((item.lastReviewAt ?? item.createdAt).getTime() + item.reviewHours * 3_600_000);
  return { dueAt, overdue: dueAt <= now };
}
