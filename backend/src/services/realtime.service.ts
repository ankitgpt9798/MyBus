import type { Response } from 'express';
import { env } from '../config/env';

/**
 * Open Server-Sent Event streams per user (one per tab/device), each tied to the session that opened it.
 * In-process only: fine for a single API instance.
 */
interface Stream {
  res: Response;
  session: string | null;
}
const streams = new Map<string, Set<Stream>>();
export const HEARTBEAT_MS = env.notifications.streamHeartbeatMs;
/** Open streams per user; opening one more closes the oldest. */
export const MAX_STREAMS_PER_USER = 5;

/**
 * Why the server closed a stream, sent as a last `closed` event: after "session" (password change) the app connects
 * again with a fresh token; after "logout" or "limit" (too many open streams) it doesn't.
 */
export type CloseReason = 'session' | 'logout' | 'limit';

const send = (res: Response, frame: string) => {
  if (!res.writableEnded && !res.destroyed) res.write(frame);
};

function end(stream: Stream, reason: CloseReason): void {
  send(stream.res, `event: closed\ndata: ${JSON.stringify({ reason })}\n\n`);
  stream.res.end();
}

export function addStream(userId: string, res: Response, session: string | null = null): void {
  let set = streams.get(userId);
  if (!set) streams.set(userId, (set = new Set()));
  // A Set keeps insertion order, so the first entries are the oldest streams.
  for (const old of set) {
    if (set.size < MAX_STREAMS_PER_USER) break;
    set.delete(old);
    end(old, 'limit');
  }
  const stream: Stream = { res, session };
  set.add(stream);
  // Keeps proxies from closing an idle connection, and lets the client notice a dead one
  // (a proxy can leave the browser's side open after the API goes away).
  const heartbeat = setInterval(() => send(res, 'event: ping\ndata: {}\n\n'), HEARTBEAT_MS);
  res.on('close', () => {
    clearInterval(heartbeat);
    set!.delete(stream);
    if (!set!.size && streams.get(userId) === set) streams.delete(userId);
  });
}

/**
 * Ends the user's open streams: all of them (a password change ended every session), or only those opened by one
 * session (logout). Returns how many were closed.
 */
export function closeStreams(userId: string, opts: { session?: string; reason?: CloseReason } = {}): number {
  const set = streams.get(userId);
  if (!set) return 0;
  const closing = [...set].filter((s) => !opts.session || s.session === opts.session);
  for (const s of closing) {
    set.delete(s);
    end(s, opts.reason ?? 'session');
  }
  if (!set.size) streams.delete(userId);
  return closing.length;
}

/** Sends a named event with JSON data to every open stream of the user. */
export function publish(userId: string, event: string, data: unknown): void {
  const set = streams.get(userId);
  if (!set) return;
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const s of set) send(s.res, frame);
}

export const openStreamCount = (userId?: string) =>
  userId ? (streams.get(userId)?.size ?? 0) : [...streams.values()].reduce((n, s) => n + s.size, 0);
