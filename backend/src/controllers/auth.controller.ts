import bcrypt from 'bcryptjs';
import type { Request, Response } from 'express';
import { SUPPORTED_LANGUAGES } from '../i18n';
import { RevokedToken } from '../models/RevokedToken';
import { THEMES, User, UserDoc, toPublicUser } from '../models/User';
import { appEvents } from '../services/events';
import { closeStreams } from '../services/realtime.service';
import { notify } from '../services/notification.service';
import { hashToken, signAccessToken } from '../services/token.service';
import { AppError, badRequest, conflict, unauthorized } from '../utils/AppError';
import { validate } from '../utils/validate';

export const PASSWORD_RULE = { type: 'string', required: true, min: 8, max: 72, pattern: /^(?=.*[A-Za-z])(?=.*\d)/ } as const;

export const sessionToken = (user: UserDoc) => signAccessToken(String(user._id), user.role, user.tokenVersion ?? 0);
const authResponse = (user: UserDoc) => ({ token: sessionToken(user), user: toPublicUser(user) });

/**
 * Sends the verification email through the notification service, as its own type: it appears in the user's history
 * and the admin delivery log, and failed sends are retried. The link (a fresh token) is created at send time and is
 * never stored in the notification or returned by any API.
 */
async function sendVerificationEmail(user: UserDoc): Promise<void> {
  await notify(user._id, 'email_verification', { email: user.email });
}

export async function register(req: Request, res: Response) {
  validate(req.body, {
    name: { type: 'string', required: true, min: 2, max: 80 },
    email: { type: 'email', required: true, max: 120 },
    password: PASSWORD_RULE,
    language: { type: 'string', enum: SUPPORTED_LANGUAGES },
    theme: { type: 'string', enum: THEMES },
  });
  const { name, password, language, theme } = req.body;
  const email = String(req.body.email).trim().toLowerCase();
  if (await User.exists({ email })) throw conflict('AUTH_EMAIL_TAKEN', 'An account with this email already exists');

  const user = await User.create({
    name: name.trim(),
    email,
    passwordHash: await bcrypt.hash(password, 10),
    language: language ?? 'en',
    theme: theme ?? 'light',
  });
  try {
    await sendVerificationEmail(user);
  } catch (err) {
    console.error('[auth] initial verification email failed', err);
  }
  appEvents.emit('user.registered', { userId: String(user._id) });
  res.status(201).json(authResponse(user));
}

export async function login(req: Request, res: Response) {
  validate(req.body, {
    email: { type: 'email', required: true, max: 254 },
    password: { type: 'string', required: true, max: 128 },
  });
  const email = String(req.body.email).trim().toLowerCase();
  const user = await User.findOne({ email }).select('+passwordHash');
  if (!user || !(await bcrypt.compare(req.body.password, user.passwordHash))) {
    throw unauthorized('AUTH_INVALID_CREDENTIALS', 'Incorrect email or password');
  }
  res.json(authResponse(user));
}

export async function logout(req: Request, res: Response) {
  if (req.auth) {
    await RevokedToken.updateOne(
      { jti: req.auth.jti },
      { $setOnInsert: { jti: req.auth.jti, expiresAt: new Date(req.auth.exp * 1000) } },
      { upsert: true },
    );
    // Live notification streams opened by this session end with it (other devices stay connected).
    closeStreams(String(req.user!._id), { session: req.auth.jti, reason: 'logout' });
  }
  res.status(204).end();
}

export async function verifyEmail(req: Request, res: Response) {
  validate(req.body, { token: { type: 'string', required: true, min: 10, max: 200 } });
  const user = await User.findOne({
    verificationTokenHash: hashToken(req.body.token),
    verificationExpires: { $gt: new Date() },
  });
  if (!user) throw badRequest('VERIFY_TOKEN_INVALID', 'Verification link is invalid or has expired');
  user.emailVerified = true;
  user.verificationTokenHash = undefined;
  user.verificationExpires = undefined;
  await user.save();
  res.json({ user: toPublicUser(user) });
}

export async function resendVerification(req: Request, res: Response) {
  const user = req.user!;
  if (user.emailVerified) throw new AppError(400, 'AUTH_ALREADY_VERIFIED', 'Email is already verified');
  await sendVerificationEmail(user);
  res.status(202).json({ sent: true });
}
