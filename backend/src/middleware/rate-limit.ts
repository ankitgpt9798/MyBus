import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env';
import { AppError } from '../utils/AppError';
import { allow } from '../utils/rate-limit';

const MIN = 60_000;
const byIp = (req: Request) => req.ip ?? 'unknown';
const byUser = (req: Request) => (req.user ? String(req.user._id) : byIp(req));
const byIpAndEmail = (req: Request) => `${byIp(req)}:${String(req.body?.email ?? '').trim().toLowerCase()}`;

/** At most `max` requests per `windowMs` per key (in-memory, one API process). Place it after requireAuth for per-user keys. */
export function rateLimit(name: string, max: number, windowMs: number, key: (req: Request) => string = byIp, code = 'RATE_LIMITED') {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!env.rateLimits || allow(`${name}:${key(req)}`, max, windowMs)) return next();
    next(new AppError(429, code, 'Too many requests, please try again later'));
  };
}

export const limits = {
  login: [rateLimit('login', 10, 10 * MIN, byIpAndEmail, 'TOO_MANY_ATTEMPTS'), rateLimit('login-ip', 50, 10 * MIN, byIp, 'TOO_MANY_ATTEMPTS')],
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
};
