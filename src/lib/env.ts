import { z } from "zod";

const bool = z.enum(["true", "false"]).default("false").transform((v) => v === "true");
const onUnlessOff = z.enum(["true", "false"]).default("true").transform((v) => v === "true");

const schema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  NEXTAUTH_SECRET: z.string().min(32, "NEXTAUTH_SECRET must be at least 32 characters (openssl rand -base64 32)"),
  // Protects stored two-step secrets, recovery codes and the audit chain. Required in production; set it once and never change it.
  // In development it falls back to NEXTAUTH_SECRET.
  DATA_KEY: z.string().min(32).optional(),
  // Staff must set up two-step sign-in before they can open anything. On unless it is switched off by name, which the administration page then reports.
  REQUIRE_STAFF_2FA: onUnlessOff,
  // Care-team access: a clinician opens a chart freely only when on the patient's care team; anyone else states a reason, which the patient can see. Off: every clinician opens every chart.
  CARE_TEAM_ACCESS: bool,
  // AI: any OpenAI-compatible endpoint. Default is a local Ollama, so PHI stays on this machine.
  AI_BASE_URL: z.string().url().default("http://127.0.0.1:11434/v1"),
  AI_MODEL: z.string().default("qwen3:8b"),
  AI_API_KEY: z.string().optional(),
  // Image-capable model for imaging drafts. Empty (the default) turns the feature off.
  AI_VISION_MODEL: z.string().default(""),
  // "yes" takes the fingerprint of every stored image again at the next start: only after DATA_KEY was lost or changed. Remove it straight afterwards.
  SEAL_SCANS_AGAIN: z.enum(["", "yes"]).default(""),
  // Embedding model for the reference library. Empty turns meaning-based search off (keywords still work).
  AI_EMBED_MODEL: z.string().default("nomic-embed-text"),
  AI_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  // Only set this when the cloud provider has signed a BAA / data-processing agreement.
  AI_ALLOW_PHI_TO_CLOUD: bool,
  // Speech-to-text for dictation: an OpenAI-compatible /audio/transcriptions endpoint on this machine or network (whisper.cpp server, faster-whisper-server). Empty turns dictation off.
  AI_STT_URL: z.string().default(""),
  AI_STT_MODEL: z.string().default("whisper-1"),
  // A recording takes far longer than a written question on a PC without a graphics card (measured: about 8 seconds for every 30 seconds of speech)
  AI_STT_TIMEOUT_MS: z.coerce.number().int().positive().default(300_000),
  // Shared secret for machines that post laboratory messages to /api/hl7 (an analyser or the lab's interface engine). Empty turns the endpoint off.
  // The clinic's own details, printed at the top of prescriptions, summaries and bills. All optional.
  CLINIC_ADDRESS: z.string().max(300).default(""),
  CLINIC_PHONE: z.string().max(40).default(""),
  CLINIC_REGISTRATION: z.string().max(80).default(""),
  HL7_API_KEY: z.string().default("").refine((v) => v === "" || v.length >= 32, "HL7_API_KEY must be at least 32 characters (for example: openssl rand -hex 32)"),
  // ABDM (ABHA checks): off, mock (practice, no network) or sandbox (ABDM's test system, needs the organisation's own credentials)
  ABDM_MODE: z.enum(["off", "mock", "sandbox"]).default("off"),
  ABDM_CLIENT_ID: z.string().default(""),
  ABDM_CLIENT_SECRET: z.string().default(""),
  ABDM_GATEWAY_URL: z.string().url().default("https://dev.abdm.gov.in/api/hiecm/gateway/v3"),
  ABDM_ABHA_URL: z.string().url().default("https://abhasbx.abdm.gov.in/abha/api"),
  // The most messages a machine interface takes in a minute before answering 429: a fault or a stolen key cannot bury the clinicians' lists.
  INTERFACE_MAX_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(120),
  DICOMWEB_API_KEY: z.string().default("").refine((v) => v === "" || v.length >= 32, "DICOMWEB_API_KEY must be at least 32 characters (for example: openssl rand -hex 32)"),
  FIRST_ADMIN_EMAIL: z.string().default("").refine((v) => v === "" || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v), "FIRST_ADMIN_EMAIL must be an email address"),
});

export type Env = z.infer<typeof schema>;
let cached: Env | undefined;
/** The settings as read from a set of variables, without the cache or the production checks. */
export const readSettings = (source: Record<string, string | undefined>) => schema.safeParse(source);

/** Validated environment. Lazy so `next build` works without runtime secrets. */
export function env(): Env {
  if (cached) return cached;
  const parsed = readSettings(process.env);
  if (!parsed.success) {
    throw new Error("Invalid environment:\n" + parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n"));
  }
  if (process.env.NODE_ENV === "production" && /your-secret|change-?me|placeholder|secret-key/i.test(parsed.data.NEXTAUTH_SECRET)) {
    throw new Error("NEXTAUTH_SECRET is a placeholder. Generate a real one: openssl rand -base64 32");
  }
  if (process.env.NODE_ENV === "production" && !parsed.data.DATA_KEY) {
    throw new Error("DATA_KEY is required in production (openssl rand -base64 32). It protects two-step secrets, the audit log and the fingerprints of stored images, and must never change. Upgrading an existing installation: set DATA_KEY to the value NEXTAUTH_SECRET has now, so stored secrets stay readable.");
  }
  if (parsed.data.ABDM_MODE === "sandbox" && !(parsed.data.ABDM_CLIENT_ID && parsed.data.ABDM_CLIENT_SECRET)) {
    throw new Error("ABDM_MODE=sandbox needs ABDM_CLIENT_ID and ABDM_CLIENT_SECRET, which ABDM issues to the organisation (docs/OWNER-DECISIONS.md, item 4).");
  }
  return (cached = parsed.data);
}
