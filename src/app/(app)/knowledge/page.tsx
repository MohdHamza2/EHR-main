import { BRAND } from "@/lib/brand";
import { can, requireUser } from "@/lib/auth/session";
import { formatDate } from "@/lib/utils";
import { ActionButton, ActionForm } from "@/components/action-form";
import { Empty, Pill } from "@/components/tone";
import { KnowledgeAsk } from "@/components/KnowledgeAsk";
import { addDocumentAction, askKnowledgeAction, loadBuiltInKnowledgeAction, removeDocumentAction } from "@/app/actions";
import { LIBRARY_LIMIT, listDocuments } from "@/server/knowledge";

export const metadata = { title: "Reference library" };

export default async function KnowledgePage() {
  const actor = await requireUser();
  const docs = await listDocuments(actor);
  const manage = can(actor, "knowledge:manage");
  const used = docs.reduce((n, d) => n + d._count.chunks, 0);
  return (
    <div className="space-y-6">
      <header>
        <h1>Reference library</h1>
        <p className="hint">Ask a question and get an answer built only from your clinic&apos;s own documents, with the exact passage behind every sentence.</p>
      </header>
      <section className="panel"><KnowledgeAsk action={askKnowledgeAction} assistant={BRAND.assistant} /></section>
      <section className="panel space-y-3" aria-labelledby="docs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="docs">Documents</h2>
          <span className="hint">{used} of {LIBRARY_LIMIT} passages used</span>
        </div>
        {docs.length === 0 ? <Empty>No documents yet.{manage ? " Load the built-in drug interaction rules or add your own protocol below." : " Ask a physician or administrator to add some."}</Empty> : (
          <ul className="divide-y">
            {docs.map((d) => (
              <li key={d.id} className="flex flex-wrap items-start justify-between gap-2 py-2 text-sm">
                <div className="min-w-0">
                  <p className="font-medium">{d.title} {d.builtIn && <Pill>built in</Pill>} {!d.embedded && <Pill tone="amber">keyword search only</Pill>}</p>
                  <p className="break-words text-xs text-muted-foreground">{d.source} · {d._count.chunks} passages · added {formatDate(d.createdAt)}</p>
                </div>
                {manage && <ActionButton action={removeDocumentAction.bind(null, d.id)} confirm={`Remove "${d.title}" from the library?`}>Remove</ActionButton>}
              </li>
            ))}
          </ul>
        )}
        {manage && <ActionButton action={loadBuiltInKnowledgeAction}>Load the built-in drug interaction rules</ActionButton>}
      </section>
      {manage && (
        <section className="panel" aria-labelledby="add">
          <h2 id="add" className="mb-2">Add a document</h2>
          <p className="hint mb-3">Paste the text of a guideline or clinic protocol you are allowed to use. Put a blank line between paragraphs; a line starting with # is a heading. Never paste patient information.</p>
          <ActionForm action={addDocumentAction} submit="Add to library">
            <div><label className="label" htmlFor="title">Title</label><input id="title" name="title" required minLength={3} maxLength={200} className="field" /></div>
            <div><label className="label" htmlFor="source">Source</label><input id="source" name="source" required minLength={3} maxLength={500} className="field" placeholder="Publisher, year, link" /></div>
            <div><label className="label" htmlFor="text">Text</label><textarea id="text" name="text" rows={10} required minLength={200} className="field font-mono text-xs" /></div>
          </ActionForm>
        </section>
      )}
    </div>
  );
}
