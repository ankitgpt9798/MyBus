import bcrypt from 'bcryptjs';
import type { Request, Response } from 'express';
import { SUPPORTED_LANGUAGES } from '../i18n';
import { THEMES, User, toPublicUser } from '../models/User';
import { badRequest } from '../utils/AppError';
import { PHONE_RE, validate } from '../utils/validate';
import { closeStreams } from '../services/realtime.service';
import { PASSWORD_RULE, sessionToken } from './auth.controller';

export async function getMe(req: Request, res: Response) {
  res.json({ user: toPublicUser(req.user!) });
}

export async function updateMe(req: Request, res: Response) {
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const { name, phone, language, theme, notificationPreferences } = body;
  validate(body, {
    name: { type: 'string', required: name !== undefined, min: 2, max: 80 }, // can't be cleared
    phone: { type: 'string', nullable: true, max: 16, pattern: PHONE_RE },
    language: { type: 'string', required: language !== undefined, enum: SUPPORTED_LANGUAGES },
    theme: { type: 'string', required: theme !== undefined, enum: THEMES },
    notificationPreferences: { type: 'object' },
  });
  const user = req.user!;
  if (typeof name === 'string') user.name = name.trim();
  if (phone !== undefined) user.phone = phone ? String(phone).trim() : ''; // null / "" clears the phone
  if (typeof language === 'string') user.language = language as typeof user.language;
  if (typeof theme === 'string') user.theme = theme as typeof user.theme;
  if (notificationPreferences && typeof notificationPreferences === 'object') {
    const np = notificationPreferences as Record<string, unknown>;
    for (const key of ['email', 'push', 'inApp', 'promotional'] as const) {
      const value = np[key];
      if (value === undefined) continue;
      if (typeof value !== 'boolean') {
        throw badRequest('VALIDATION_ERROR', 'Invalid input', [{ field: `notificationPreferences.${key}`, rule: 'type' }]);
      }
      user.notificationPreferences![key] = value;
    }
  }
  await user.save();
  res.json({ user: toPublicUser(user) });
}

export async function changePassword(req: Request, res: Response) {
  validate(req.body, { currentPassword: { type: 'string', required: true, max: 128 }, newPassword: PASSWORD_RULE });
  const user = await User.findById(req.user!._id).select('+passwordHash');
  if (!user || !(await bcrypt.compare(req.body.currentPassword, user.passwordHash))) {
    throw badRequest('AUTH_WRONG_PASSWORD', 'Current password is incorrect');
  }
  // The new hash and a new token version in one write: every session signed before this one stops working.
  const updated = await User.findByIdAndUpdate(
    user._id,
    { $set: { passwordHash: await bcrypt.hash(req.body.newPassword, 10) }, $inc: { tokenVersion: 1 } },
    { returnDocument: 'after' },
  );
  if (!updated) throw badRequest('AUTH_WRONG_PASSWORD', 'Current password is incorrect');
  closeStreams(String(updated._id), { reason: 'session' }); // live streams of every session; this tab reconnects
  // A fresh token keeps this tab signed in.
  res.json({ token: sessionToken(updated) });
}
