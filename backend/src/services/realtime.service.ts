import type { Response } from 'express';
import { env } from '../config/env';

/**
 * Open Server-Sent Event streams per user (one per tab/device).
 * In-process only: fine for a single API instance.
 */
const streams = new Map<string, Set<Response>>();
export const HEARTBEAT_MS = env.notifications.streamHeartbeatMs;

const send = (res: Response, frame: string) => {
  if (!res.writableEnded && !res.destroyed) res.write(frame);
};

export function addStream(userId: string, res: Response): void {
  let set = streams.get(userId);
  if (!set) streams.set(userId, (set = new Set()));
  set.add(res);
  // Keeps proxies from closing an idle connection, and lets the client notice a dead one
  // (a proxy can leave the browser's side open after the API goes away).
  const heartbeat = setInterval(() => send(res, 'event: ping\ndata: {}\n\n'), HEARTBEAT_MS);
  res.on('close', () => {
    clearInterval(heartbeat);
    set!.delete(res);
    if (!set!.size) streams.delete(userId);
  });
}

/** Ends every open stream of the user (e.g. after a password change); returns how many were closed. */
export function closeStreams(userId: string): number {
  const set = streams.get(userId);
  if (!set) return 0;
  const open = [...set];
  for (const res of open) res.end();
  return open.length;
}

/** Sends a named event with JSON data to every open stream of the user. */
export function publish(userId: string, event: string, data: unknown): void {
  const set = streams.get(userId);
  if (!set) return;
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of set) send(res, frame);
}

export const openStreamCount = (userId?: string) =>
  userId ? (streams.get(userId)?.size ?? 0) : [...streams.values()].reduce((n, s) => n + s.size, 0);
