import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env';
import { AppError } from '../utils/AppError';
import { allow } from '../utils/rate-limit';

const MIN = 60_000;
const byIp = (req: Request) => req.ip ?? 'unknown';
const byUser = (req: Request) => (req.user ? String(req.user._id) : byIp(req));
/** IP + the email tried, normalised, cut to an email's maximum length and hashed: the key stays short whatever is sent. */
const byIpAndEmail = (req: Request) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase().slice(0, 254);
  return `${byIp(req)}:${crypto.createHash('sha256').update(email).digest('base64url').slice(0, 22)}`;
};

/** At most `max` requests per `windowMs` per key (in-memory, one API process). Place it after requireAuth for per-user keys. */
export function rateLimit(name: string, max: number, windowMs: number, key: (req: Request) => string = byIp, code = 'RATE_LIMITED') {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!env.rateLimits || allow(`${name}:${key(req)}`, max, windowMs)) return next();
    next(new AppError(429, code, 'Too many requests, please try again later'));
  };
}

export const limits = {
  // Per IP first, so a flood of different emails from one address is stopped before it adds keys.
  login: [rateLimit('login-ip', 50, 10 * MIN, byIp, 'TOO_MANY_ATTEMPTS'), rateLimit('login', 10, 10 * MIN, byIpAndEmail, 'TOO_MANY_ATTEMPTS')],
  register: rateLimit('register', 5, 60 * MIN, byIp, 'TOO_MANY_ATTEMPTS'),
  verifyEmail: rateLimit('verify', 20, 10 * MIN, byIp),
  resend: rateLimit('resend', 3, 10 * MIN, byUser),
  password: rateLimit('password', 5, 10 * MIN, byUser, 'TOO_MANY_ATTEMPTS'),
  post: rateLimit('post', 5, 10 * MIN, byUser),
  editPost: rateLimit('post-edit', 20, 10 * MIN, byUser),
  comment: rateLimit('comment', 20, 10 * MIN, byUser),
  like: rateLimit('like', 120, 10 * MIN, byUser),
  report: rateLimit('report', 20, 60 * MIN, byUser),
  review: rateLimit('review', 10, 60 * MIN, byUser),
  reviewEdit: rateLimit('review-edit', 20, 10 * MIN, byUser), // each edit recomputes the route's average
  helpful: rateLimit('helpful', 60, 10 * MIN, byUser),
  hold: rateLimit('hold', 30, 10 * MIN, byUser), // seat holds (POST /bookings)
  booking: rateLimit('booking', 60, 10 * MIN, byUser), // passengers, payment, cancellation
  saved: rateLimit('saved', 60, 10 * MIN, byUser), // saved routes
  push: rateLimit('push', 20, 10 * MIN, byUser),
  streamToken: rateLimit('stream-token', 60, 10 * MIN, byUser),
  stream: rateLimit('stream', 60, 10 * MIN, byIp), // the stream itself has no session header, only its one-time token
};
