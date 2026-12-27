import { Component, computed, inject, input } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { LanguageService } from '../core/language.service';
import { AppNotification } from '../core/models';
import { AppDatePipe, CityPipe, InrPipe, StopPipe } from './pipes';
import { PluralPipe } from './plural.pipe';
import { TranslateOrPipe } from './translate-or.pipe';

/** Title + one-line summary of a notification, rendered from its stored params in the current UI language. */
@Component({
  selector: 'app-notification-text',
  imports: [TranslatePipe, AppDatePipe, CityPipe, StopPipe, InrPipe, PluralPipe, TranslateOrPipe],
  template: `
    @if (offer(); as o) {
      <strong [attr.lang]="o.fallback ? 'en' : null">{{ o.title }}</strong>
      <span class="body" [attr.lang]="o.fallback ? 'en' : null">{{ o.body }}</span>
    } @else {
      <strong>{{ 'NOTIFY.TYPES.' + n().type | translate }}</strong>
      <span class="body">
        @if (n().type === 'journey_reminder') {
          {{ bodyKey() | plural: (n().params.seats?.length ?? 0) : {
          route: (n().params.from | city) + ' → ' + (n().params.to | city),
          date: (n().params.departureTime | appDate: 'datetime'),
          oldDate: (n().params.oldDepartureTime | appDate: 'datetime'),
          arrival: (n().params.arrivalTime | appDate: 'datetime'),
          boarding: (n().params.boardingPoint | stop),
          boardingTime: (n().params.boardingTime | appDate: 'time'),
          seats: (n().params.seats ?? []).join(', '),
          pnr: n().pnr,
          refund: (n().params.refundAmount | inr),
          title: n().params.postTitle ?? '',
          reason: ('COMMUNITY.REMOVE_REASONS.' + (n().params.reason ?? 'other') | translateOr: ('COMMUNITY.REMOVE_REASONS.other' | translate)),
          email: n().params.email ?? ''
        } }}
        } @else {
          {{ bodyKey() | translate: {
          route: (n().params.from | city) + ' → ' + (n().params.to | city),
          date: (n().params.departureTime | appDate: 'datetime'),
          oldDate: (n().params.oldDepartureTime | appDate: 'datetime'),
          arrival: (n().params.arrivalTime | appDate: 'datetime'),
          boarding: (n().params.boardingPoint | stop),
          boardingTime: (n().params.boardingTime | appDate: 'time'),
          seats: (n().params.seats ?? []).join(', '),
          pnr: n().pnr,
          refund: (n().params.refundAmount | inr),
          title: n().params.postTitle ?? '',
          reason: ('COMMUNITY.REMOVE_REASONS.' + (n().params.reason ?? 'other') | translateOr: ('COMMUNITY.REMOVE_REASONS.other' | translate)),
          email: n().params.email ?? ''
        } }}
        }
      </span>
    }
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: 0.1rem; min-width: 0; }
    .body { font-size: 0.86rem; overflow-wrap: anywhere; }
  `,
})
export class NotificationText {
  private readonly language = inject(LanguageService);
  readonly n = input.required<AppNotification>();

  /** Offers carry every language version; show the current UI language, falling back to English (marked lang="en"). */
  protected readonly offer = computed(() => {
    const n = this.n();
    if (n.type !== 'promotion') return null;
    const lang = this.language.current();
    const tr = n.params.translations?.[lang];
    if (tr?.title?.trim() && tr.body?.trim()) return { title: tr.title, body: tr.body, fallback: false };
    return { title: n.params.title || n.title, body: n.params.body || n.body, fallback: lang !== 'en' };
  });

  protected readonly bodyKey = computed(() => {
    const n = this.n();
    if (n.type === 'content_moderated') {
      const variant = n.params.action === 'removed' ? 'removed' : n.params.reason === 'reports' ? 'hidden_reports' : 'hidden';
      return `NOTIFY.BODY.content_moderated_${n.params.contentKind === 'comment' ? 'comment' : 'post'}_${variant}`;
    }
    if (n.type === 'booking_cancelled' && n.params.tripCancelled) {
      // Cancelled by the operator: a paid booking gets a full refund; a seat hold just ends (nothing was charged).
      return n.pnr ? 'NOTIFY.BODY.booking_cancelled_trip' : 'NOTIFY.BODY.booking_cancelled_trip_hold';
    }
    if (n.type === 'booking_cancelled') {
      if (!n.pnr) return 'NOTIFY.BODY.booking_cancelled_hold'; // a seat hold: nothing was paid
      return n.params.paid && n.params.refundAmount ? 'NOTIFY.BODY.booking_cancelled' : 'NOTIFY.BODY.booking_cancelled_plain';
    }
    if (n.type === 'schedule_changed' && !n.params.oldDepartureTime) return 'NOTIFY.BODY.schedule_changed_arrival';
    if (n.type === 'journey_reminder' && n.params.reminderKind === '2h') return 'NOTIFY.BODY.journey_reminder_soon';
    return `NOTIFY.BODY.${n.type}`;
  });
}
