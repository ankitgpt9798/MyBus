import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import webpush from 'web-push';
import { Types } from 'mongoose';
import { env } from '../config/env';
import { PushSubscription } from '../models/PushSubscription';
import { isAllowedPushEndpoint } from './push-endpoint';

const KEY_FILE = path.resolve(__dirname, '../../.vapid-keys.json');
let vapid: { publicKey: string; privateKey: string; subject: string } | null = null;

/**
 * VAPID keys come from the environment; otherwise they are generated once and stored in
 * backend/.vapid-keys.json (gitignored), so existing browser subscriptions keep working across restarts.
 */
export function vapidKeys() {
  if (vapid) return vapid;
  let { publicKey, privateKey } = env.vapid;
  if ((publicKey && !privateKey) || (!publicKey && privateKey)) {
    throw new Error('Both VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must be set together');
  }
  if (!publicKey || !privateKey) {
    try {
      ({ publicKey, privateKey } = JSON.parse(fs.readFileSync(KEY_FILE, 'utf8')));
    } catch {
      ({ publicKey, privateKey } = webpush.generateVAPIDKeys());
      fs.writeFileSync(KEY_FILE, JSON.stringify({ publicKey, privateKey }, null, 2));
      console.log(`[push] generated VAPID keys in ${KEY_FILE} (set VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY to use your own)`);
    }
  }
  const defaultSubject = /^https:\/\//i.test(env.frontendUrl) ? env.frontendUrl : `mailto:${env.admin.email}`;
  const subject = env.vapid.subject || defaultSubject;
  webpush.setVapidDetails(subject, publicKey, privateKey);
  vapid = { publicKey, privateKey, subject };
  return vapid;
}

export interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
  lang: string;
}

export type PushResult = { outcome: 'sent'; delivered: number } | { outcome: 'no_subscription' };

/** Web Push Topic header (RFC 8030, max 32 URL-safe chars). Hash the tag so long tags (e.g. same-second offers) never collide. */
export function pushTopic(tag: string): string {
  return crypto.createHash('sha256').update(tag).digest('base64url').slice(0, 32);
}

/**
 * Sends an encrypted push to every subscription of the user. Subscriptions the push service reports as
 * gone (404/410) are deleted. Throws when nothing could be delivered because of another error.
 */
export async function sendPushToUser(userId: Types.ObjectId | string, payload: PushPayload): Promise<PushResult> {
  vapidKeys();
  const subs = await PushSubscription.find({ user: userId });
  if (!subs.length) return { outcome: 'no_subscription' };

  let delivered = 0;
  let transient = false;
  const errors: string[] = [];
  const topic = pushTopic(payload.tag);
  for (const sub of subs) {
    // Checked again at send time: a subscription stored before the check existed is dropped, never sent to.
    if (!isAllowedPushEndpoint(sub.endpoint)) {
      await PushSubscription.deleteOne({ _id: sub._id });
      continue;
    }
    try {
      await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.keys!.p256dh, auth: sub.keys!.auth } }, JSON.stringify(payload), {
        TTL: 24 * 60 * 60,
        urgency: 'normal',
        topic,
        timeout: 10_000,
      });
      delivered++;
      await PushSubscription.updateOne({ _id: sub._id }, { $set: { lastUsedAt: new Date() } });
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        await PushSubscription.deleteOne({ _id: sub._id }); // expired / unsubscribed in the browser
      } else {
        const permanent = typeof status === 'number' && status >= 400 && status < 500 && status !== 408 && status !== 429;
        if (!permanent) transient = true;
        errors.push(status ? `push service returned ${status}` : err instanceof Error ? err.message : String(err));
      }
    }
  }
  if (delivered) {
    if (errors.length) console.warn(`[push] delivered to ${delivered} device(s) for ${userId}, but ${errors.length} failed: ${errors.join('; ')}`);
    return { outcome: 'sent', delivered };
  }
  if (errors.length) {
    const error = new Error(errors.join('; ')) as Error & { permanent?: boolean };
    if (!transient) error.permanent = true;
    throw error;
  }
  return { outcome: 'no_subscription' }; // every subscription was gone
}
