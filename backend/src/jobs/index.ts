import { env } from '../config/env';
import { completeArrivedBookings, expireStaleHolds } from '../services/booking.service';
import { reconcileBookingNotifications } from '../services/notification.listeners';
import { processDueRetries, resumePending } from '../services/notification.service';
import { resumePromotions } from '../services/promotion.service';
import { processReminders } from '../services/reminder.service';
import { TRIP_DAYS_AHEAD, ensureTripsAhead } from '../services/trip-schedule.service';

const INTERVAL_MS = 60 * 1000;
// Daily is enough; every 6 h (plus once at start) also covers restarts and Render's free-plan sleep.
const TRIP_TOPUP_MS = 6 * 60 * 60 * 1000;
let timer: NodeJS.Timeout | null = null;
let retryTimer: NodeJS.Timeout | null = null;
let retrying = false;
let reminderTimer: NodeJS.Timeout | null = null;
let reminding = false;
let tripTimer: NodeJS.Timeout | null = null;
let toppingUp = false;
const activeJobs = new Set<Promise<unknown>>();

function track<T>(promise: Promise<T>): Promise<T> {
  activeJobs.add(promise);
  promise.finally(() => activeJobs.delete(promise));
  return promise;
}

export async function waitForJobs(): Promise<void> {
  while (activeJobs.size) {
    await Promise.allSettled([...activeJobs]);
  }
}

async function tripTick() {
  if (toppingUp) return;
  toppingUp = true;
  try {
    const { operatorsAdded, busesAdded, routesAdded, inserted } = await ensureTripsAhead();
    if (operatorsAdded || busesAdded || routesAdded || inserted) {
      console.log(
        `[jobs] catalogue top-up: +${operatorsAdded} operators, +${busesAdded} buses, +${routesAdded} routes, +${inserted} trips (${TRIP_DAYS_AHEAD} days bookable)`,
      );
    }
  } catch (err) {
    console.error('[jobs] adding trips failed', err);
  } finally {
    toppingUp = false;
  }
}

/** Journey reminder scheduler (~24 h and ~2 h before departure). */
async function reminderTick() {
  if (reminding) return;
  reminding = true;
  try {
    const n = await processReminders();
    if (n) console.log(`[jobs] sent ${n} journey reminder(s)`);
  } catch (err) {
    console.error('[jobs] journey reminders failed', err);
  } finally {
    reminding = false;
  }
}

/** Notification retry worker: failed email/push deliveries whose next attempt is due. */
async function retryTick() {
  if (retrying) return; // never overlap runs
  retrying = true;
  try {
    const n = await processDueRetries();
    if (n) console.log(`[jobs] retried deliveries of ${n} notification(s)`);
  } catch (err) {
    console.error('[jobs] notification retry failed', err);
  } finally {
    retrying = false;
  }
}

async function tick() {
  try {
    const expired = await expireStaleHolds();
    const completed = await completeArrivedBookings();
    if (expired || completed) console.log(`[jobs] expired ${expired} holds, completed ${completed} bookings`);
  } catch (err) {
    console.error('[jobs] booking maintenance failed', err);
  }
}

/** Background maintenance: releases expired seat holds and completes bookings after arrival. */
export function startJobs() {
  void track(tick());
  timer = setInterval(() => void track(tick()), INTERVAL_MS);
  // Deliveries interrupted by a restart are resumed, missing recent booking notices are recreated, then failed ones retry.
  void track(
    resumePending()
      .then((n) => n && console.log(`[jobs] resumed ${n} pending notification(s)`))
      .catch((err) => console.error('[jobs] resuming notifications failed', err)),
  );
  void track(
    reconcileBookingNotifications()
      .then((n) => n && console.log(`[jobs] recovered ${n} missing booking notification(s)`))
      .catch((err) => console.error('[jobs] reconciling booking notifications failed', err)),
  );
  retryTimer = setInterval(() => void track(retryTick()), env.notifications.retryIntervalMs);
  void track(reminderTick());
  reminderTimer = setInterval(() => void track(reminderTick()), env.reminders.intervalMs);
  void track(
    resumePromotions()
      .then((n) => n && console.log(`[jobs] resumed ${n} offer campaign(s)`))
      .catch((err) => console.error('[jobs] resuming offers failed', err)),
  );
  void track(tripTick());
  tripTimer = setInterval(() => void track(tripTick()), TRIP_TOPUP_MS);
}

export function stopJobs() {
  if (timer) clearInterval(timer);
  if (retryTimer) clearInterval(retryTimer);
  if (reminderTimer) clearInterval(reminderTimer);
  if (tripTimer) clearInterval(tripTimer);
  timer = retryTimer = reminderTimer = tripTimer = null;
}
