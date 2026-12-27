import { env } from './env';
import { isUndeliverableAddress, parseSender } from '../services/mail.service';

const EXAMPLE_SECRETS = new Set(['change-me-to-a-long-random-string', 'changeme', 'secret', 'mybus', 'jwt-secret']);
const MIN_SECRET_LENGTH = 32;

/** A JWT secret that is too short to resist guessing, or a well-known example value (e.g. from .env.example). */
export const isWeakJwtSecret = (secret: string) => secret.trim().length < MIN_SECRET_LENGTH || EXAMPLE_SECRETS.has(secret.trim().toLowerCase());
const WEAK_SECRET = `JWT_SECRET is missing, the example value or shorter than ${MIN_SECRET_LENGTH} characters: anyone who guesses it can sign in as any user; set a long random string`;

/**
 * Settings the API refuses to start with on a hosted server (NODE_ENV=production). Values are never included in the
 * messages. In development the same problem is only a warning (see startupWarnings).
 */
export function productionErrors(): string[] {
  if (env.nodeEnv !== 'production') return [];
  return isWeakJwtSecret(env.jwtSecret) ? [WEAK_SECRET] : [];
}
const isLocal = (url: string) => /\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(url);

/**
 * Settings that work locally but cause trouble on a hosted server (NODE_ENV=production). Only warnings: the server
 * still starts. Values are never included in the messages. In development only a weak JWT secret is reported.
 */
export function startupWarnings(): string[] {
  if (env.nodeEnv !== 'production') return isWeakJwtSecret(env.jwtSecret) ? [`${WEAK_SECRET} (the API refuses to start like this in production)`] : [];
  const warnings: string[] = [];
  if (env.photos.storage === 'local') {
    warnings.push('community photos are stored on the server disk (PHOTO_STORAGE=local): hosting platforms like Render wipe it on every deploy or restart; set the CLOUDINARY_* variables');
  }
  if (!env.brevo.apiKey && env.smtp.host) {
    warnings.push("email goes out over SMTP only: SMTP ports are blocked on Render's free plan; set BREVO_API_KEY to send through Brevo's HTTPS API");
  }
  if (!env.brevo.apiKey && !env.smtp.host) warnings.push('no email transport is configured (BREVO_API_KEY or SMTP_HOST): no emails are sent');
  if ((env.brevo.apiKey || env.smtp.host) && isUndeliverableAddress(parseSender(env.smtp.from).email)) {
    warnings.push('MAIL_FROM uses a reserved or invalid domain: email providers will reject outgoing messages; set a verified sender address');
  }
  if (!env.vapid.publicKey || !env.vapid.privateKey) {
    warnings.push('VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY are not set: keys generated on the server are lost on the next deploy, which breaks existing push subscriptions');
  }
  if (!env.vapid.subject && !/^https:\/\//i.test(env.frontendUrl)) {
    warnings.push('VAPID_SUBJECT is not set: push services get mailto:<ADMIN_EMAIL>; set it to the site URL or a real email address');
  }
  if (isLocal(env.frontendUrl)) warnings.push('FRONTEND_URL points to localhost: links in emails and shared posts will not open the deployed site');
  if (env.corsOrigins.some((o) => typeof o === 'string' && isLocal(o))) warnings.push('CORS_ORIGINS includes a localhost origin');
  if (!env.corsOrigins.some((o) => typeof o !== 'string' || !isLocal(o))) warnings.push('CORS_ORIGINS has no public origin: the deployed web app cannot call the API');
  return warnings;
}
