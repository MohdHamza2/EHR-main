import { cn } from "@/lib/utils";

const TONES = {
  red: "border-red-200 bg-red-50 text-red-800",
  amber: "border-amber-200 bg-amber-50 text-amber-900",
  green: "border-emerald-200 bg-emerald-50 text-emerald-900",
  blue: "border-sky-200 bg-sky-50 text-sky-900",
  slate: "border-slate-200 bg-slate-50 text-slate-700",
} as const;
export type Tone = keyof typeof TONES;

/** Small status label. Meaning is always in the text; colour only reinforces it. */
export function Pill({ tone = "slate", children, className }: { tone?: Tone; children: React.ReactNode; className?: string }) {
  return <span className={cn("inline-flex items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium", TONES[tone], className)}>{children}</span>;
}

export function Callout({ tone = "slate", title, children }: { tone?: Tone; title?: string; children?: React.ReactNode }) {
  return (
    <div className={cn("rounded-md border px-3 py-2 text-sm", TONES[tone])}>
      {title && <p className="font-semibold">{title}</p>}
      {children}
    </div>
  );
}

export const PRIORITY_TONE: Record<string, Tone> = { EMERGENCY: "red", URGENT: "amber", SOON: "blue", ROUTINE: "slate" };
export const RESULT_TONE: Record<string, Tone> = { critical: "red", high: "amber", low: "amber", normal: "green" };
export const NEWS_TONE: Record<string, Tone> = { high: "red", medium: "amber", "low-medium": "amber", low: "green" };

export const INVOICE_TONE: Record<string, Tone> = { DRAFT: "slate", ISSUED: "amber", PAID: "green", VOID: "slate" };
export const INVOICE_LABEL: Record<string, string> = { DRAFT: "draft", ISSUED: "awaiting payment", PAID: "paid", VOID: "cancelled" };

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="hint py-2">{children}</p>;
}
