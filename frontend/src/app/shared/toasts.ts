import { Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { ToastService } from '../core/toast.service';
import { Icon } from './icons';
import { NotificationText } from './notification-text';
import { PluralPipe } from './plural.pipe';
import { TranslateOrPipe } from './translate-or.pipe';

@Component({
  selector: 'app-toasts',
  imports: [TranslatePipe, Icon, RouterLink, NotificationText, PluralPipe, TranslateOrPipe],
  template: `
    <div class="toasts" aria-live="polite">
      @for (t of toast.toasts(); track t.id) {
        <div [class]="'toast toast-' + t.kind" role="status" [attr.data-toast]="t.notification ? 'notification' : t.key">
          <app-icon [name]="t.kind === 'error' ? 'alert' : t.notification ? 'bell' : t.kind === 'info' ? 'info' : 'check'" [size]="18" />
          @if (t.notification; as n) {
            <span class="sr-only">{{ t.key | translate }}</span>
            @if (n.bookingId) {
              <a class="toast-link" [routerLink]="['/bookings', n.bookingId]" (click)="toast.dismiss(t.id)"><app-notification-text [n]="n" /></a>
            } @else if (n.params?.['postId']) {
              <a class="toast-link" [routerLink]="['/community/posts', n.params['postId']]" (click)="toast.dismiss(t.id)"><app-notification-text [n]="n" /></a>
            } @else {
              <span><app-notification-text [n]="n" /></span>
            }
          } @else if (t.count !== undefined) {
            <span>{{ t.key | plural: t.count : t.params ?? {} }}</span>
          } @else {
            <span>{{ t.kind === 'error' && !t.params ? (t.key | translateOr: 'ERRORS.GENERIC') : (t.key | translate: t.params) }}</span>
          }
          <button type="button" (click)="toast.dismiss(t.id)" [attr.aria-label]="'COMMON.CLOSE' | translate">
            <app-icon name="close" [size]="16" />
          </button>
        </div>
      }
    </div>
  `,
})
export class Toasts {
  protected readonly toast = inject(ToastService);
}
