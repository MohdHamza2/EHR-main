import { describe, expect, it } from "vitest";
import { closes, fhirPlanStatus, needsNote, PROGRESS, reviewDue, REVIEW_HOURS } from "./care-plan";

const at = (h: number) => new Date(Date.UTC(2027, 0, 10, h));

describe("when a care plan need is due a review", () => {
  it("counts from when it was written until it is first reviewed, then from the last review", () => {
    const need = { status: "ACTIVE", createdAt: at(6), reviewHours: 8 };
    expect(reviewDue(need, at(10))).toEqual({ dueAt: at(14), overdue: false });
    expect(reviewDue(need, at(14)), "due on the hour").toEqual({ dueAt: at(14), overdue: true });
    expect(reviewDue({ ...need, lastReviewAt: at(13) }, at(15))).toEqual({ dueAt: at(21), overdue: false });
    expect(reviewDue({ ...need, lastReviewAt: at(13) }, at(22))?.overdue).toBe(true);
  });
  it("is never due once the need is closed", () => {
    expect(reviewDue({ status: "RESOLVED", createdAt: at(0), reviewHours: 8 }, at(23))).toBeNull();
  });
  it("closes a need when its aim is met or it is no longer needed, and asks for a few words when the patient is worse or the need is dropped", () => {
    const all = Object.keys(PROGRESS) as (keyof typeof PROGRESS)[];
    expect(all.filter(closes)).toEqual(["MET", "STOPPED"]);
    expect(all.filter(needsNote)).toEqual(["WORSE", "STOPPED"]);
    expect(REVIEW_HOURS).toEqual([8, 12, 24, 72]);
  });
  it("exports a need as active only while its stay is open, and never calls a dropped or abandoned need completed", () => {
    expect(fhirPlanStatus({ status: "ACTIVE" }, "ADMITTED")).toEqual({ status: "active", activity: "in-progress" });
    expect(fhirPlanStatus({ status: "ACTIVE" }, "DISCHARGED"), "left open when the stay ended").toEqual({ status: "revoked", activity: "stopped" });
    expect(fhirPlanStatus({ status: "RESOLVED", lastProgress: "MET" }, "DISCHARGED")).toEqual({ status: "completed", activity: "completed" });
    expect(fhirPlanStatus({ status: "RESOLVED", lastProgress: "STOPPED" }, "ADMITTED")).toEqual({ status: "revoked", activity: "stopped" });
    expect(fhirPlanStatus({ status: "RESOLVED", lastProgress: "MET" }, "WITHDRAWN")).toEqual({ status: "entered-in-error", activity: "entered-in-error" });
  });
});
