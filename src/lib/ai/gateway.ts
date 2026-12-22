// One client for every free model. It speaks the OpenAI chat-completions protocol, which
// Ollama, llama.cpp, LM Studio, vLLM, Groq, OpenRouter and Google's Gemini endpoint all implement.
// The default is a local Ollama, so by default no patient data leaves the machine.
import { env } from "@/lib/env";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  /** Text, or text with pictures (data URLs) for an image-capable model. */
  content: string | ({ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } })[];
}

export interface AiResult {
  text: string;
  model: string;
  latencyMs: number;
}

export class AiUnavailable extends Error {}

/** True when the endpoint is on this machine or a private network we control. */
// A bare host name ("ollama") only resolves on our own network, so it counts as local.
export function isLocalUrl(url: string): boolean {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  return (
    host === "localhost" || host === "::1" || /^[a-z0-9-]+$/i.test(host) || host.endsWith(".local") || host.endsWith(".internal") ||
    /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  );
}

export const aiIsLocal = () => isLocalUrl(env().AI_BASE_URL);

export async function chat(messages: ChatMessage[], opts: { json?: boolean; maxTokens?: number; model?: string } = {}): Promise<AiResult> {
  const { AI_BASE_URL, AI_API_KEY, AI_TIMEOUT_MS } = env();
  const AI_MODEL = opts.model || env().AI_MODEL;
  const started = Date.now();
  let res: Response;
  try {
    res = await fetch(`${AI_BASE_URL.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(AI_API_KEY ? { Authorization: `Bearer ${AI_API_KEY}` } : {}) },
      body: JSON.stringify({
        model: AI_MODEL,
        messages,
        temperature: 0, // clinical drafting: reproducible, not creative
        max_tokens: opts.maxTokens ?? 1500,
        reasoning_effort: "none", // skip hidden reasoning on thinking models: 5-10x faster
        ...(opts.json ? { response_format: { type: "json_object" } } : {}),
      }),
      signal: AbortSignal.timeout(AI_TIMEOUT_MS),
    });
  } catch (e) {
    throw new AiUnavailable(`AI endpoint unreachable: ${(e as Error).message}`);
  }
  if (!res.ok) throw new AiUnavailable(`AI endpoint returned ${res.status}`);
  const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const text = (body.choices?.[0]?.message?.content ?? "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  if (!text) throw new AiUnavailable("AI endpoint returned an empty answer");
  return { text, model: AI_MODEL, latencyMs: Date.now() - started };
}

/**
 * Embeddings for library search. Returns null when there is no embedding model, or when the endpoint is not
 * local and sending text to it has not been allowed: callers then fall back to keyword search.
 */
export async function embed(texts: string[], kind: "document" | "query"): Promise<number[][] | null> {
  const { AI_BASE_URL, AI_EMBED_MODEL, AI_API_KEY, AI_TIMEOUT_MS, AI_ALLOW_PHI_TO_CLOUD } = env();
  if (!AI_EMBED_MODEL || texts.length === 0 || (!isLocalUrl(AI_BASE_URL) && !AI_ALLOW_PHI_TO_CLOUD)) return null;
  // nomic models are trained with a task prefix; others take the text as it is
  const prefix = AI_EMBED_MODEL.includes("nomic") ? (kind === "query" ? "search_query: " : "search_document: ") : "";
  try {
    const res = await fetch(`${AI_BASE_URL.replace(/\/$/, "")}/embeddings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(AI_API_KEY ? { Authorization: `Bearer ${AI_API_KEY}` } : {}) },
      body: JSON.stringify({ model: AI_EMBED_MODEL, input: texts.map((t) => prefix + t) }),
      signal: AbortSignal.timeout(AI_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const vectors = ((await res.json()) as { data?: { embedding?: number[] }[] }).data?.map((d) => d.embedding ?? []);
    return vectors?.length === texts.length && vectors.every((v) => v.length > 0) ? vectors : null;
  } catch {
    return null;
  }
}

/** Parse a model's JSON answer, tolerating a Markdown code fence around it. */
export function parseJson<T>(text: string): T {
  const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    throw new AiUnavailable("AI answer was not valid JSON");
  }
}

export async function aiStatus() {
  const { AI_BASE_URL, AI_MODEL } = env();
  const base = { model: AI_MODEL, local: isLocalUrl(AI_BASE_URL), host: new URL(AI_BASE_URL).host };
  try {
    const res = await fetch(`${AI_BASE_URL.replace(/\/$/, "")}/models`, { signal: AbortSignal.timeout(3000) });
    const data = (await res.json()) as { data?: { id: string }[] };
    const ids = data.data?.map((m) => m.id) ?? [];
    return { ...base, reachable: res.ok, modelInstalled: ids.includes(AI_MODEL) };
  } catch {
    return { ...base, reachable: false, modelInstalled: false };
  }
}
