// shortcut: per-process memory, like the sign-in limit, so the count is per server instance. Move to Redis when running more than one.
const seen = new Map<string, number[]>();

/** Says whether `name` has already been let through `max` times in the last minute; if not, counts this call. A refused call is not counted, so a sender that keeps retrying is let through again as soon as a minute's room opens. */
const tails = new Map<string, Promise<unknown>>();
/**
 * Runs `fn` when nothing else under `name` is running: each call waits for the one before it, in the order asked.
 * For work that briefly needs a great deal of memory, so that two of them never need it at once.
 */
// shortcut: per-process, and those waiting are not counted; bound the queue if large files become common
export function inTurn<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const run = (tails.get(name) ?? Promise.resolve()).then(fn);
  const tail = run.catch(() => {}); // one that fails does not hold up the next
  tails.set(name, tail);
  void tail.then(() => { if (tails.get(name) === tail) tails.delete(name); });
  return run;
}

export function overLimit(name: string, max: number, now = Date.now()): boolean {
  const recent = (seen.get(name) ?? []).filter((t) => now - t < 60_000);
  const over = recent.length >= max;
  if (!over) recent.push(now);
  seen.set(name, recent);
  return over;
}
