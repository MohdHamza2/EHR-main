// AI quality: what the clinicians thought of each draft, and how the models behaved. Counts only;
// the prompts and answers themselves are never stored.
import { z } from "zod";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { authorize, type Actor } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { aiIsLocal, aiStatus } from "@/lib/ai/gateway";
import { mustBeIds } from "@/lib/bound";

/** The clinician who asked for a draft says whether it was right. Only the person who ran it can rate it. */
export async function rateDraft(actor: Actor, id: string, raw: unknown) {
  authorize(actor, "ai:use");
  mustBeIds(id);
  const i = z.object({ rating: z.enum(["useful", "wrong"]), note: z.string().trim().max(300).optional().transform((v) => v || undefined) }).parse(raw);
  const { count } = await db.aiInteraction.updateMany({ where: { id, userId: actor.id }, data: { rating: i.rating, ratingNote: i.note, ratedAt: new Date() } });
  if (!count) throw new AppError("That draft cannot be rated from this account.", 404);
}

export const TASK_LABEL: Record<string, string> = { scribe: "Visit note draft", brief: "Pre-visit brief", explain: "Result explanation for patients", triage: "Message triage second opinion", reply: "Reply draft", knowledge: "Reference library answer", imaging: "Imaging report draft", dictation: "Dictation (speech to text)", letter: "Discharge summary and referral letters" };

export async function aiQuality(actor: Actor, days = 30) {
  authorize(actor, "ai:monitor");
  const since = new Date(Date.now() - days * 86_400_000);
  const [byOutcome, byRating, totals, status] = await Promise.all([
    db.aiInteraction.groupBy({ by: ["task", "outcome"], where: { createdAt: { gte: since } }, _count: true }),
    db.aiInteraction.groupBy({ by: ["task", "rating"], where: { createdAt: { gte: since }, rating: { not: null } }, _count: true }),
    db.aiInteraction.groupBy({ by: ["task"], where: { createdAt: { gte: since }, outcome: "ok" }, _avg: { latencyMs: true }, _sum: { ungrounded: true }, _count: true }),
    aiStatus(),
  ]);
  const tasks = Object.keys(TASK_LABEL).map((task) => {
    const n = (outcome: string) => byOutcome.find((r) => r.task === task && r.outcome === outcome)?._count ?? 0;
    const rated = (rating: string) => byRating.find((r) => r.task === task && r.rating === rating)?._count ?? 0;
    const t = totals.find((r) => r.task === task);
    return { task, label: TASK_LABEL[task], answered: n("ok"), noAnswer: n("fallback"), seconds: t?._avg.latencyMs ? Math.round(t._avg.latencyMs / 100) / 10 : null, removed: t?._sum.ungrounded ?? 0, useful: rated("useful"), wrong: rated("wrong") };
  });
  const e = env();
  return {
    days, tasks, status,
    models: [
      { use: "Text drafts and answers", model: e.AI_MODEL, on: true },
      { use: "Imaging report drafts", model: e.AI_VISION_MODEL || "not configured", on: !!e.AI_VISION_MODEL },
      { use: "Meaning-based library search", model: e.AI_EMBED_MODEL || "not configured", on: !!e.AI_EMBED_MODEL },
      { use: "Dictation (speech to text)", model: e.AI_STT_URL ? e.AI_STT_MODEL : "not configured", on: !!e.AI_STT_URL },
    ],
    local: aiIsLocal(), phiToCloud: e.AI_ALLOW_PHI_TO_CLOUD,
  };
}
