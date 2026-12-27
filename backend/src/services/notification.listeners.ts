import { Types } from 'mongoose';
import { Booking, BookingAttrs } from '../models/Booking';
import { Notification } from '../models/Notification';
import { appEvents } from './events';
import { bookingParams } from './notification.params';
import { notify } from './notification.service';
import { retimeTripReminders, scheduleReminders } from './reminder.service';

type BookingLean = BookingAttrs & { _id: Types.ObjectId };

const RECONCILE_WINDOW_MS = 24 * 60 * 60 * 1000;
const RECONCILE_BATCH = 200;

export function notifyBookingConfirmed(b: BookingLean) {
  const bookingId = String(b._id);
  return notify(b.user, 'booking_confirmed', bookingParams(b), {
    bookingId,
    pnr: b.pnr,
    dedupeKey: `booking_confirmed:${bookingId}`,
  });
}

export function notifyBookingCancelled(b: BookingLean) {
  const bookingId = String(b._id);
  return notify(
    b.user,
    'booking_cancelled',
    {
      ...bookingParams(b),
      refundAmount: b.cancellation?.refundAmount ?? 0,
      refundPercent: b.cancellation?.refundPercent ?? 0,
      paid: b.payment?.status !== 'unpaid',
      tripCancelled: b.cancellation?.reason === 'trip_cancelled',
    },
    { bookingId, pnr: b.pnr, dedupeKey: `booking_cancelled:${bookingId}` },
  );
}

/** Subscribes the notification system to booking events. Called once at server start. */
export function registerNotificationListeners(): void {
  appEvents.on('booking.confirmed', async ({ bookingId }) => {
    const b = await Booking.findById(bookingId).lean<BookingLean>();
    if (!b) return;
    await notifyBookingConfirmed(b);
    await scheduleReminders(bookingId);
  });

  // Covers both a traveller cancelling and an admin cancelling the whole trip (reason 'trip_cancelled').
  appEvents.on('booking.cancelled', async ({ bookingId }) => {
    const b = await Booking.findById(bookingId).lean<BookingLean>();
    if (!b) return;
    await notifyBookingCancelled(b);
  });

  // An admin moved the departure/arrival (a fare-only edit emits nothing): alert every confirmed passenger
  // with old → new times, and move their pending journey reminders to the new departure.
  appEvents.on('trip.rescheduled', async ({ tripId, oldDepartureTime, oldArrivalTime, newDepartureTime, newArrivalTime }) => {
    await retimeTripReminders(tripId, newDepartureTime);
    const bookings = await Booking.find({ trip: tripId, status: 'confirmed' }).lean<BookingLean[]>();
    const depMoved = new Date(oldDepartureTime).getTime() !== new Date(newDepartureTime).getTime();
    for (const b of bookings) {
      await notify(
        b.user,
        'schedule_changed',
        {
          ...bookingParams(b),
          arrivalTime: new Date(newArrivalTime).toISOString(),
          ...(depMoved && { oldDepartureTime: new Date(oldDepartureTime).toISOString() }),
          oldArrivalTime: new Date(oldArrivalTime).toISOString(),
        },
        { bookingId: String(b._id), pnr: b.pnr, dedupeKey: `reschedule:${b._id}:${new Date(newDepartureTime).getTime()}:${new Date(newArrivalTime).getTime()}` },
      );
    }
  });
}

/**
 * On server start: creates missing confirmation or cancellation notifications for recent bookings whose in-memory
 * domain event was lost to a crash right after saving. Checks existing records (even older ones without a dedupeKey)
 * and relies on per-booking dedupe keys so no duplicate is ever sent.
 */
export async function reconcileBookingNotifications(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - RECONCILE_WINDOW_MS);
  let recovered = 0;

  let lastConfirmed: Types.ObjectId | null = null;
  for (;;) {
    const filter: Record<string, unknown> = {
      status: { $in: ['confirmed', 'completed'] },
      'payment.paidAt': { $gte: cutoff, $lte: now },
      'payment.transactionId': { $not: /^TXNSEED/ },
      ...(lastConfirmed && { _id: { $gt: lastConfirmed } }),
    };
    const batch = await Booking.find(filter).sort({ _id: 1 }).limit(RECONCILE_BATCH).lean<BookingLean[]>();
    if (!batch.length) break;
    for (const b of batch) {
      if (await Notification.exists({ booking: b._id, type: 'booking_confirmed' })) continue;
      const created = await notifyBookingConfirmed(b);
      if (created) {
        recovered++;
        if (b.status === 'confirmed') await scheduleReminders(b._id);
      }
    }
    lastConfirmed = batch[batch.length - 1]._id;
  }

  let lastCancelled: Types.ObjectId | null = null;
  for (;;) {
    const filter: Record<string, unknown> = {
      status: 'cancelled',
      'cancellation.cancelledAt': { $gte: cutoff, $lte: now },
      // User-released unpaid holds do not send a cancellation notification; paid bookings and operator-cancelled trips do.
      $or: [{ 'payment.status': { $ne: 'unpaid' } }, { 'cancellation.reason': 'trip_cancelled' }],
      ...(lastCancelled && { _id: { $gt: lastCancelled } }),
    };
    const batch = await Booking.find(filter).sort({ _id: 1 }).limit(RECONCILE_BATCH).lean<BookingLean[]>();
    if (!batch.length) break;
    for (const b of batch) {
      if (await Notification.exists({ booking: b._id, type: 'booking_cancelled' })) continue;
      const created = await notifyBookingCancelled(b);
      if (created) recovered++;
    }
    lastCancelled = batch[batch.length - 1]._id;
  }

  return recovered;
}
