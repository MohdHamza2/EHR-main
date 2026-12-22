import { requireUser } from "@/lib/auth/session";
import { BRAND } from "@/lib/brand";
import { Callout, Pill } from "@/components/tone";
import { aiQuality } from "@/server/ai";

export const metadata = { title: "AI quality" };

export default async function AiQualityPage() {
  const q = await aiQuality(await requireUser());
  const total = q.tasks.reduce((n, t) => n + t.answered + t.noAnswer, 0);
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header>
        <h1>AI quality</h1>
        <p className="hint">How {BRAND.assistant} has behaved in the last {q.days} days. These are counts only: what was asked and answered is never stored. Every AI output in this system is a draft that a clinician reads, corrects and signs.</p>
      </header>

      {!q.status.reachable
        ? <Callout tone="amber" title="The AI model is not answering right now">Nothing is broken: every screen works without it and drafting buttons say so. Check that the model service at {q.status.host} is running.</Callout>
        : !q.status.modelInstalled && <Callout tone="amber" title={`The model ${q.status.model} is not installed on ${q.status.host}`}>Install it there, or set AI_MODEL to one that is.</Callout>}
      {!q.local && <Callout tone={q.phiToCloud ? "red" : "blue"} title="The AI model runs outside this clinic">{q.phiToCloud ? "Patient details are sent to it unmasked, because AI_ALLOW_PHI_TO_CLOUD is on. Keep this on only with a signed data-processing agreement." : "Names, dates of birth, phone numbers and record numbers are masked before anything is sent. Pictures are never sent."}</Callout>}

      <section className="panel space-y-3" aria-labelledby="models">
        <h2 id="models">Models in use</h2>
        <ul className="divide-y text-sm">
          {q.models.map((m) => <li key={m.use} className="flex flex-wrap items-center justify-between gap-2 py-2"><span>{m.use}</span><span className="flex items-center gap-2"><code className="font-mono text-xs">{m.model}</code>{m.on ? <Pill tone="green">on</Pill> : <Pill tone="slate">off</Pill>}</span></li>)}
        </ul>
        <p className="hint">Running on {q.status.host}{q.local ? ", inside this clinic's network: no patient data leaves it." : "."} Models are chosen in the server settings (AI_MODEL, AI_VISION_MODEL, AI_EMBED_MODEL, AI_STT_URL); see docs/AI.md for the ones evaluated and their licences.</p>
      </section>

      <section className="panel space-y-3" aria-labelledby="tasks">
        <h2 id="tasks">By task</h2>
        {total === 0 ? <p className="hint">No AI feature has been used in this period.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left align-bottom"><th className="py-1 pr-3">Task</th><th className="pr-3 text-right">Answered</th><th className="pr-3 text-right">No answer</th><th className="pr-3 text-right">Average time</th><th className="pr-3 text-right">Statements removed by the checker</th><th className="pr-3 text-right">Rated usable</th><th className="text-right">Rated as having errors</th></tr></thead>
              <tbody className="divide-y">
                {q.tasks.filter((t) => t.answered + t.noAnswer > 0).map((t) => (
                  <tr key={t.task}>
                    <td className="py-2 pr-3">{t.label}</td><td className="pr-3 text-right tabular-nums">{t.answered}</td><td className="pr-3 text-right tabular-nums">{t.noAnswer}</td>
                    <td className="pr-3 text-right tabular-nums">{t.seconds === null ? "—" : `${t.seconds} s`}</td><td className="pr-3 text-right tabular-nums">{t.removed}</td><td className="pr-3 text-right tabular-nums">{t.useful}</td><td className="text-right tabular-nums">{t.wrong}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="hint">&quot;No answer&quot; means the model was unreachable, too slow, or its answer failed the format or evidence check, and the screen fell back to working without it. &quot;Statements removed&quot; are sentences the checker could not tie to the source and took out before the clinician saw the draft. A rising share of drafts rated as having errors is the signal to stop using that feature and re-run the evaluation (scripts/eval-ai.ts).</p>
      </section>
    </div>
  );
}
