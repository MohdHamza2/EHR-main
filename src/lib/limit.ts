// shortcut: per-process memory, like the sign-in limit, so every count here is per server instance. Move to Redis when running more than one.
// One set of counts for the process, whichever part of the server asks: a route and a server action must meet in the same queue.
type Limits = { seen: Map<string, number[]>; tails: Map<string, Promise<unknown>>; taken: Map<string, number> };
const shared = globalThis as { sanativaLimits?: Limits }, fresh: Limits = { seen: new Map(), tails: new Map(), taken: new Map() };
const { seen, tails, taken } = (shared.sanativaLimits ??= fresh);

/** Says whether `name` has already been let through `max` times in the last minute; if not, counts this call. A refused call is not counted, so a sender that keeps retrying is let through again as soon as a minute's room is free. */
export function overLimit(name: string, max: number, now = Date.now()): boolean {
  const recent = (seen.get(name) ?? []).filter((t) => now - t < 60_000);
  const over = recent.length >= max;
  if (!over) recent.push(now);
  seen.set(name, recent);
  return over;
}

/**
 * Runs `fn` when nothing else under `name` is running: each call waits for the one before it, in the order asked.
 * For work that briefly needs a great deal of memory, so that two of them never need it at once. What waits should
 * hold little: see `place` for a limit on how many may wait. Never ask for a turn from inside a turn of the same name:
 * the inner one waits for the outer one to end, which waits for the inner one, and nothing under that name runs again.
 */
export function inTurn<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const run = (tails.get(name) ?? Promise.resolve()).then(fn);
  const tail = run.catch(() => {}); // one that fails does not hold up the next
  tails.set(name, tail);
  void tail.then(() => { if (tails.get(name) === tail) tails.delete(name); });
  return run;
}

/**
 * Takes one of `most` places under `name`, or answers null when all are taken: for things that each hold a large file
 * in memory for as long as they last. Whoever takes a place gives it back by calling what they are handed; calling it
 * again does nothing.
 */
export function place(name: string, most: number): (() => void) | null {
  const now = taken.get(name) ?? 0;
  if (now >= most) return null;
  taken.set(name, now + 1);
  let back = false;
  return () => {
    if (back) return;
    back = true;
    taken.set(name, (taken.get(name) ?? 1) - 1);
  };
}
