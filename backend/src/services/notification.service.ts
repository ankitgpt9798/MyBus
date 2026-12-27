import { Types } from 'mongoose';
import { env } from '../config/env';
import { DEFAULT_LANGUAGE, isLang } from '../i18n';
import { Channel, Notification, NotificationDoc, NotificationType } from '../models/Notification';
import { PushSubscription } from '../models/PushSubscription';
import { User, UserDoc } from '../models/User';
import { mailTransport, sendMail } from './mail.service';
import { NotificationParams, renderNotification } from './notification.templates';
import { NotificationLean, publicNotification } from './notification.view';
import { sendPushToUser } from './push.service';
import { publish } from './realtime.service';
import { issueVerificationLink } from './verification.service';

/** Wait before the next attempt after the 1st, 2nd, 3rd failure (default 1 min → 5 min → 15 min). */
export const RETRY_DELAYS_MS = env.notifications.retryDelaysMs;
export const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
const RESUME_BATCH = 200;
const STALE_LOCK_MS = 2 * 60 * 1000;
const DISPATCH_CONCURRENCY = 5;
/** Notifications created after this are dispatched by notify() itself, so startup resume leaves them alone. */
const STARTED_AT = new Date();

async function runWithConcurrency<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  if (!items.length) return;
  let idx = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const current = idx++;
      if (current >= items.length) break;
      await worker(items[current]);
    }
  });
  await Promise.all(runners);
}

/** True for errors that retrying cannot fix (e.g. recipient-level 4xx or permanent SMTP 5xx excluding auth/provider 535). */
export function isPermanentDeliveryError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  if ('permanent' in err && (err as { permanent?: boolean }).permanent === true) return true;
  const status = (err as { status?: number; statusCode?: number }).status ?? (err as { statusCode?: number }).statusCode;
  if (typeof status === 'number' && status >= 400 && status < 500 && status !== 401 && status !== 402 && status !== 403 && status !== 408 && status !== 429) {
    return true;
  }
  const smtpCode = (err as { responseCode?: number }).responseCode;
  if (typeof smtpCode === 'number' && smtpCode >= 500 && smtpCode < 600 && smtpCode !== 535) return true;
  return false;
}

type SkipReason = 'no_subscription' | 'undeliverable_address' | 'email_not_verified' | 'no_mail_provider' | 'already_verified' | 'not_available';

/**
 * Email goes only to an address the user has verified: their own account address, once it is verified. (Only the
 * verification email itself is sent to an unverified address.) Nobody can make the site email someone else.
 */
const emailAllowed = (user: UserDoc, to: string) => !!user.emailVerified && to.trim().toLowerCase() === user.email.trim().toLowerCase();
type SendResult = { status: 'sent'; transport: string } | { status: 'skipped'; skipReason: SkipReason };
type Sender = (n: NotificationDoc, user: UserDoc) => Promise<SendResult>;

const SENDERS: Record<Channel, Sender> = {
  // The stored notification *is* the in-app message (bell, history, live stream) — it never needs a retry.
  in_app: async () => ({ status: 'sent', transport: 'inbox' }),
  email: async (n, user) => {
    const verification = n.type === 'email_verification';
    // The verification email goes to the address being verified (that is its purpose); everything else only to the
    // account's own verified address, checked again at send time (also for notifications queued before the rule).
    const to = verification ? user.email : n.emailTo || user.email;
    if (verification && user.emailVerified) return { status: 'skipped', skipReason: 'already_verified' };
    if (!verification && !emailAllowed(user, to)) return { status: 'skipped', skipReason: 'email_not_verified' };
    // A verification link is created now (also on a retry) and only goes into the email itself.
    const verifyUrl = verification ? await issueVerificationLink(user) : undefined;
    const { email } = renderNotification(n.type, n.language, (n.params ?? {}) as NotificationParams, user.name, { verifyUrl });
    // Reserved demo addresses are never sent but are still handed to sendMail(), which prints them outside production.
    const result = await sendMail({ to, ...email });
    if (verifyUrl && !result.delivered && mailTransport() === 'console' && env.nodeEnv !== 'production') {
      console.log(`[auth] verification link for ${to}: ${verifyUrl}`); // local development without an email service only
    }
    if (result.transport === 'suppressed') return { status: 'skipped', skipReason: 'undeliverable_address' };
    if (result.transport === 'console') return { status: 'skipped', skipReason: 'no_mail_provider' };
    return { status: 'sent', transport: result.transport };
  },
  push: async (n) => {
    const params = (n.params ?? {}) as NotificationParams;
    const result = await sendPushToUser(n.user, {
      title: n.title,
      body: n.body,
      url: params.bookingId ? `/bookings/${params.bookingId}` : params.postId ? `/community/posts/${params.postId}` : '/notifications',
      tag: `mybus-${n.type}-${params.pnr ?? String(n._id)}`,
      lang: n.language,
    });
    return result.outcome === 'sent' ? { status: 'sent', transport: `webpush×${result.delivered}` } : { status: 'skipped', skipReason: 'no_subscription' };
  },
};

/** Booking, schedule and reminder messages are the traveller's record and safety information: always kept in-app. */
export const CRITICAL_TYPES: readonly NotificationType[] = [
  'booking_confirmed',
  'booking_cancelled',
  'schedule_changed',
  'journey_reminder',
  // Moderation notices and verification emails are about the user's own account: also always in-app.
  'content_moderated',
  'email_verification',
];

export interface NotifyOptions {
  bookingId?: Types.ObjectId | string;
  pnr?: string | null;
  /** Idempotency key: if a notification with this key exists, nothing is created (returns null). */
  dedupeKey?: string;
  /** Caller runs dispatch() itself (batched sends); otherwise delivery starts in the background. */
  deferDispatch?: boolean;
}

/**
 * Creates a notification for a user in their language and delivers it on every enabled channel.
 * Returns as soon as the record exists: delivery runs in the background and never blocks or fails the caller.
 */
export async function notify(
  userId: Types.ObjectId | string,
  type: NotificationType,
  params: NotificationParams,
  opts: NotifyOptions = {},
): Promise<NotificationDoc | null> {
  const user = await User.findById(userId);
  if (!user) return null;
  const language = isLang(user.language) ? user.language : DEFAULT_LANGUAGE;
  const prefs: { email?: boolean; push?: boolean; inApp?: boolean; promotional?: boolean } = user.notificationPreferences ?? {};
  const rendered = renderNotification(type, language, params, user.name);
  const hasPush = prefs.push !== false && (await PushSubscription.exists({ user: user._id })) !== null;

  const promoOptOut = type === 'promotion' && !prefs.promotional;
  const inAppOn = CRITICAL_TYPES.includes(type) || prefs.inApp !== false;
  // The account's own address; a booking's contact email is shown on the ticket but never emailed.
  const emailTo = user.email;
  // The verification email ignores the email preference and the verified-only rule (it is how an address gets verified).
  const verification = type === 'email_verification';
  const emailOn = verification || prefs.email !== false;
  const emailSkip: SkipReason | undefined = verification ? undefined : !emailAllowed(user, emailTo) ? 'email_not_verified' : undefined;
  const delivery = (channel: Channel, enabled: boolean, missing?: SkipReason) => {
    if (promoOptOut) return { channel, status: 'skipped', skipReason: 'promotions_opt_out' };
    if (!enabled) return { channel, status: 'skipped', skipReason: 'preference_off' };
    if (missing) return { channel, status: 'skipped', skipReason: missing };
    return { channel, status: 'pending' };
  };
  // Every notification is kept in the user's history; `inbox` only decides whether the app alerts them about it
  // (bell, toast and the live event), which the In-app switch turns off for offers.
  const inbox = inAppOn && !promoOptOut;

  let notification: NotificationDoc;
  try {
    notification = await Notification.create({
      user: user._id,
      type,
      templateKey: `notify.${type}`,
      params,
      language,
      title: rendered.title,
      body: rendered.body,
      emailTo,
      booking: opts.bookingId,
      pnr: opts.pnr ?? params.pnr,
      inbox,
      // Not alerted about in the app, so it starts as read: the bell and the history then count unread the same way.
      read: !inbox,
      dedupeKey: opts.dedupeKey,
      deliveries: [
        delivery('in_app', inAppOn),
        delivery('email', emailOn, emailSkip),
        delivery('push', prefs.push !== false, verification ? 'not_available' : hasPush ? undefined : 'no_subscription'),
      ],
    });
  } catch (err) {
    if (opts.dedupeKey && (err as { code?: number }).code === 11000) return null; // already sent
    throw err;
  }

  // Live update for every open tab of this user (in-app channel).
  if (inbox) {
    const unread = await countUnread(user._id);
    publish(String(user._id), 'notification', { notification: publicNotification(notification.toObject() as NotificationLean), unread });
  }

  if (!opts.deferDispatch) {
    setImmediate(() => {
      dispatch(notification._id).catch((err) => console.error('[notify] dispatch failed', err));
    });
  }
  return notification;
}

/** Unread notifications counted on the bell (those the user is alerted about in the app). */
export const countUnread = (user: Types.ObjectId | string) => Notification.countDocuments({ user, read: false, inbox: { $ne: false } });

/**
 * Attempts the deliveries of one notification and records each outcome on its channel entry.
 *  - default: pending deliveries (a new notification, or one interrupted by a restart)
 *  - retry:   also failed deliveries whose nextAttemptAt is due (retry worker)
 *  - force:   also any failed delivery, even one that gave up (admin "Retry now")
 */
export async function dispatch(notificationId: Types.ObjectId | string, mode: { retry?: boolean; force?: boolean } = {}): Promise<void> {
  const n = await Notification.findById(notificationId);
  if (!n) return;
  const user = await User.findById(n.user);
  if (!user) return;
  const now = new Date();

  for (const d of n.deliveries) {
    const stalePending = d.status === 'pending' && !!d.lockedAt && d.lockedAt.getTime() <= now.getTime() - STALE_LOCK_MS;
    const dueRetry = mode.retry && ((d.status === 'failed' && !d.gaveUp && (!d.nextAttemptAt || d.nextAttemptAt <= now)) || stalePending);
    const forced = mode.force && (d.status === 'failed' || stalePending);
    const fresh = !mode.retry && !mode.force && d.status === 'pending' && (!d.lockedAt || stalePending);
    if (!fresh && !dueRetry && !forced) continue;

    // Atomically claim the delivery so overlapping workers/instances never send it twice.
    const staleCutoff = new Date(now.getTime() - STALE_LOCK_MS);
    const claimMatch =
      d.status === 'failed'
        ? { channel: d.channel, status: 'failed' }
        : { channel: d.channel, status: 'pending', $or: [{ lockedAt: { $exists: false } }, { lockedAt: null }, { lockedAt: { $lte: staleCutoff } }] };
    const claimed = await Notification.updateOne(
      { _id: n._id, deliveries: { $elemMatch: claimMatch } },
      { $set: { 'deliveries.$.status': 'pending', 'deliveries.$.lockedAt': new Date() } },
    );
    if (!claimed.modifiedCount) continue;

    const where = { _id: n._id, 'deliveries.channel': d.channel };
    const prefs = (user.notificationPreferences ?? {}) as Record<string, boolean | undefined>;
    if (d.channel !== 'in_app') {
      const exemptEmailPref = n.type === 'email_verification' && d.channel === 'email';
      const skipReason =
        n.type === 'promotion' && !prefs.promotional ? 'promotions_opt_out' : !exemptEmailPref && prefs[d.channel] === false ? 'preference_off' : null;
      if (skipReason) {
        await Notification.updateOne(where, {
          $set: { 'deliveries.$.status': 'skipped', 'deliveries.$.skipReason': skipReason, 'deliveries.$.gaveUp': false },
          $unset: { 'deliveries.$.nextAttemptAt': 1, 'deliveries.$.lastError': 1, 'deliveries.$.lockedAt': 1 },
        });
        continue;
      }
    }
    try {
      const result = await SENDERS[d.channel](n, user);
      if (result.status === 'sent') {
        await Notification.updateOne(where, {
          $set: { 'deliveries.$.status': 'sent', 'deliveries.$.sentAt': new Date(), 'deliveries.$.transport': result.transport, 'deliveries.$.gaveUp': false },
          $inc: { 'deliveries.$.attempts': 1 },
          $unset: { 'deliveries.$.lastError': 1, 'deliveries.$.nextAttemptAt': 1, 'deliveries.$.lockedAt': 1 },
        });
      } else {
        await Notification.updateOne(where, {
          $set: { 'deliveries.$.status': 'skipped', 'deliveries.$.skipReason': result.skipReason, 'deliveries.$.gaveUp': false },
          $unset: { 'deliveries.$.nextAttemptAt': 1, 'deliveries.$.lastError': 1, 'deliveries.$.lockedAt': 1 },
        });
      }
    } catch (err) {
      const attempts = (d.attempts ?? 0) + 1;
      const permanent = isPermanentDeliveryError(err);
      const gaveUp = permanent || attempts >= MAX_ATTEMPTS;
      await Notification.updateOne(where, {
        $set: {
          'deliveries.$.status': 'failed',
          'deliveries.$.lastError': (err instanceof Error ? err.message : String(err)).slice(0, 300),
          'deliveries.$.gaveUp': gaveUp,
          'deliveries.$.nextAttemptAt': gaveUp ? null : new Date(Date.now() + RETRY_DELAYS_MS[attempts - 1]),
        },
        $inc: { 'deliveries.$.attempts': 1 },
        $unset: { 'deliveries.$.lockedAt': 1 },
      });
      console.error(
        `[notify] ${d.channel} attempt ${attempts}/${MAX_ATTEMPTS} failed for ${n._id}: ${err instanceof Error ? err.message : err}${gaveUp ? (permanent ? ' (permanent error, giving up)' : ' (giving up)') : ''}`,
      );
    }
  }
  const fresh = await Notification.findById(n._id).lean();
  if (fresh) publish(String(n.user), 'delivery', { id: String(n._id), deliveries: publicNotification(fresh as NotificationLean).deliveries });
}

/** Retry worker: re-dispatches failed email/push deliveries whose next attempt is due and recovers stale pending locks. */
export async function processDueRetries(): Promise<number> {
  const now = new Date();
  const staleCutoff = new Date(now.getTime() - STALE_LOCK_MS);
  const due = await Notification.find({
    $or: [
      { deliveries: { $elemMatch: { status: 'failed', gaveUp: { $ne: true }, nextAttemptAt: { $lte: now } } } },
      { deliveries: { $elemMatch: { status: 'pending', lockedAt: { $lte: staleCutoff } } } },
    ],
  })
    .sort({ 'deliveries.nextAttemptAt': 1, _id: 1 })
    .select('_id')
    .limit(100)
    .lean();
  await runWithConcurrency(due, DISPATCH_CONCURRENCY, ({ _id }) => dispatch(_id, { retry: true }));
  return due.length;
}

/** On server start: finish deliveries that were still pending when the process stopped, in batches until none are left. */
export async function resumePending(): Promise<number> {
  let total = 0;
  let lastId: Types.ObjectId | null = null;
  for (;;) {
    const filter: Record<string, unknown> = { 'deliveries.status': 'pending', createdAt: { $lt: STARTED_AT } };
    if (lastId) filter._id = { $gt: lastId };
    const batch = await Notification.find(filter).sort({ _id: 1 }).select('_id').limit(RESUME_BATCH).lean();
    if (!batch.length) break;
    await runWithConcurrency(batch, DISPATCH_CONCURRENCY, ({ _id }) => dispatch(_id));
    total += batch.length;
    lastId = batch[batch.length - 1]._id;
  }
  return total;
}
