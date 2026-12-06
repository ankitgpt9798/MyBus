import { env } from '../config/env';
import { User, UserDoc } from '../models/User';
import { createOpaqueToken } from './token.service';

const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * A fresh email verification link for the user, created when the email is actually sent (also on each retry): only
 * the token's hash is stored on the user, and the link itself only ever goes into that email (and, in local console
 * mode, the server log). A newer link replaces the older one.
 */
export async function issueVerificationLink(user: UserDoc): Promise<string> {
  const { token, hash } = createOpaqueToken();
  await User.updateOne({ _id: user._id }, { $set: { verificationTokenHash: hash, verificationExpires: new Date(Date.now() + VERIFY_TTL_MS) } });
  return `${env.frontendUrl}/verify-email?token=${token}`;
}
