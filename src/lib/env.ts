import { z } from "zod";

const bool = z.enum(["true", "false"]).default("false").transform((v) => v === "true");

const schema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  NEXTAUTH_SECRET: z.string().min(32, "NEXTAUTH_SECRET must be at least 32 characters (openssl rand -base64 32)"),
  // Protects stored two-step secrets and the audit chain. Defaults to NEXTAUTH_SECRET; set it once and never change it.
  DATA_KEY: z.string().min(32).optional(),
  // When true, staff must set up two-step sign-in before they can open anything.
  REQUIRE_STAFF_2FA: bool,
  // AI: any OpenAI-compatible endpoint. Default is a local Ollama, so PHI stays on this machine.
  AI_BASE_URL: z.string().url().default("http://127.0.0.1:11434/v1"),
  AI_MODEL: z.string().default("qwen3:8b"),
  AI_API_KEY: z.string().optional(),
  // Image-capable model for imaging drafts. Empty (the default) turns the feature off.
  AI_VISION_MODEL: z.string().default(""),
  // Embedding model for the reference library. Empty turns meaning-based search off (keywords still work).
  AI_EMBED_MODEL: z.string().default("nomic-embed-text"),
  AI_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  // Only set this when the cloud provider has signed a BAA / data-processing agreement.
  AI_ALLOW_PHI_TO_CLOUD: bool,
});

export type Env = z.infer<typeof schema>;
let cached: Env | undefined;

/** Validated environment. Lazy so `next build` works without runtime secrets. */
export function env(): Env {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error("Invalid environment:\n" + parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n"));
  }
  if (process.env.NODE_ENV === "production" && /your-secret|change-?me|placeholder|secret-key/i.test(parsed.data.NEXTAUTH_SECRET)) {
    throw new Error("NEXTAUTH_SECRET is a placeholder. Generate a real one: openssl rand -base64 32");
  }
  return (cached = parsed.data);
}
