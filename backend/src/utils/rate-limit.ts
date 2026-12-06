/**
 * A small in-memory fixed-window counter (enough for one API process; no extra library).
 * allow(key, max, windowMs) is true while the key has been seen fewer than `max` times in the current window.
 * Memory is bounded: at most MAX_KEYS windows are kept, expired ones are swept every minute (on a timer that never
 * keeps the process alive), and when the map is still full the oldest windows are dropped first.
 */
const MAX_KEYS = 50_000;
const SWEEP_MS = 60_000;
const windows = new Map<string, { count: number; resetAt: number }>();

function sweep(now = Date.now()): void {
  for (const [k, v] of windows) if (v.resetAt <= now) windows.delete(k);
}
setInterval(sweep, SWEEP_MS).unref();

export function allow(key: string, max: number, windowMs: number, now = Date.now()): boolean {
  const entry = windows.get(key);
  if (!entry || entry.resetAt <= now) {
    if (entry) windows.delete(key);
    if (windows.size >= MAX_KEYS) {
      sweep(now);
      // Still full: drop the oldest windows (a Map iterates in insertion order).
      for (const k of windows.keys()) {
        if (windows.size < MAX_KEYS) break;
        windows.delete(k);
      }
    }
    windows.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= max) return false;
  entry.count++;
  return true;
}

/** Number of tracked windows (for health checks and tests). */
export const trackedWindows = () => windows.size;
export const RATE_LIMIT_MAX_KEYS = MAX_KEYS;
