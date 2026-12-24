// shortcut: per-process memory, like the sign-in limit, so the count is per server instance. Move to Redis when running more than one.
const seen = new Map<string, number[]>();

/** Says whether `name` has already been let through `max` times in the last minute; if not, counts this call. A refused call is not counted, so a sender that keeps retrying is let through again as soon as a minute's room opens. */
export function overLimit(name: string, max: number, now = Date.now()): boolean {
  const recent = (seen.get(name) ?? []).filter((t) => now - t < 60_000);
  const over = recent.length >= max;
  if (!over) recent.push(now);
  seen.set(name, recent);
  return over;
}
