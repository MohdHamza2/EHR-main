// shortcut: per-process memory, like the sign-in limit, so the count is per server instance. Move to Redis when running more than one.
const seen = new Map<string, number[]>();

/** Counts this call, and says whether `name` has now been called more than `max` times in the last minute. */
export function overLimit(name: string, max: number, now = Date.now()): boolean {
  const recent = (seen.get(name) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  seen.set(name, recent.slice(-(max + 1)));
  return recent.length > max;
}
