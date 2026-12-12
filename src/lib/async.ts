/** Concurrency helpers: ports of Rust's `join_all`-style combinators. */

export type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** How many pages of a paged list to request at once. */
export const PAGE_FETCH_LIMIT = 4;

/** Waits for every promise; failures are returned, not thrown, in input order. */
export async function settleAll<T>(promises: Promise<T>[]): Promise<Settled<T>[]> {
  const results = await Promise.allSettled(promises);
  return results.map((r) => (r.status === "fulfilled" ? { ok: true, value: r.value } : { ok: false, error: r.reason }));
}

/** The value, or throws the stored error. */
export function unwrap<T>(s: Settled<T>): T {
  if (!s.ok) throw s.error;
  return s.value;
}

/** Results in input order; the first failure (in input order) is thrown (`util::join_all` for fallible work). */
export async function joinAll<T>(promises: Promise<T>[]): Promise<T[]> {
  return (await settleAll(promises)).map(unwrap);
}

/** Two promises awaited together; the first one's error wins when both fail. */
export async function join2<A, B>(a: Promise<A>, b: Promise<B>): Promise<[A, B]> {
  const [ra, rb] = await Promise.allSettled([a, b]);
  if (ra.status === "rejected") throw ra.reason;
  if (rb.status === "rejected") throw rb.reason;
  return [ra.value, rb.value];
}

/** Runs the tasks `limit` at a time; every outcome comes back in order. Tasks start only when their chunk does. */
export async function settleChunked<T>(tasks: (() => Promise<T>)[], limit: number): Promise<Settled<T>[]> {
  const out: Settled<T>[] = [];
  const step = Math.max(1, limit);
  for (let i = 0; i < tasks.length; i += step) {
    out.push(...(await settleAll(tasks.slice(i, i + step).map((t) => t()))));
  }
  return out;
}

/**
 * Runs `tasks` at most `limit` at a time, results in order. The first error (in order) is thrown once
 * its chunk has settled; later chunks are not started.
 */
export async function chunked<T>(tasks: (() => Promise<T>)[], limit: number): Promise<T[]> {
  const out: T[] = [];
  const step = Math.max(1, limit);
  for (let i = 0; i < tasks.length; i += step) {
    out.push(...(await joinAll(tasks.slice(i, i + step).map((t) => t()))));
  }
  return out;
}

/** One holder at a time; waiters run in order. */
export class AsyncMutex {
  private tail: Promise<void> = Promise.resolve();

  /** Resolves with the release function once it is this caller's turn. */
  lock(): Promise<() => void> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const turn = this.tail.then(() => release);
    this.tail = this.tail.then(() => next);
    return turn;
  }
}
