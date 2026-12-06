/**
 * Runs async work one at a time per key (in this process), in arrival order. Used for vote toggles: a fast double
 * click sends two requests for the same user and item, and the vote and its activity record must be written in the
 * same order. The API runs as a single process (like the in-memory rate limits).
 */
const tails = new Map<string, Promise<void>>();

export async function withKeyLock<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = tails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const done = new Promise<void>((resolve) => (release = resolve));
  const tail = previous.then(() => done);
  tails.set(key, tail);
  await previous;
  try {
    return await work();
  } finally {
    release();
    if (tails.get(key) === tail) tails.delete(key);
  }
}
