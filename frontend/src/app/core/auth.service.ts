import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, Injector, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { LanguageService } from './language.service';
import { readPendingPrefs, takeVisitPrefs, writePendingPrefs } from './pending-prefs';
import { PreferencesService } from './preferences.service';
import { NotificationService } from './notification.service';
import { PushService } from './push.service';
import { AuthResponse, Lang, NotificationPreferences, Theme, User } from './models';
import { STORAGE_KEYS, readStorage, writeStorage } from './storage';
import { ThemeService } from './theme.service';
import { apiUrl } from './config';

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly language = inject(LanguageService);
  private readonly theme = inject(ThemeService);
  private readonly injector = inject(Injector);

  readonly token = signal<string | null>(readStorage(STORAGE_KEYS.token));
  readonly user = signal<User | null>(null);
  readonly isLoggedIn = computed(() => !!this.user());
  readonly isAdmin = computed(() => this.user()?.role === 'admin');
  readonly isVerified = computed(() => !!this.user()?.emailVerified);

  private restoreTimer: ReturnType<typeof setTimeout> | null = null;
  private restoreDelayMs = 3_000;
  private readonly onOnline = () => {
    if (this.token() && !this.user()) void this.restore();
  };

  /**
   * Called once at startup: restores the session from a stored token.
   * Only clears the session on 401; transient errors (cold start, 502/503, offline) keep the token and retry in the background.
   */
  async restore(): Promise<void> {
    const token = this.token();
    if (!token) return;
    this.cancelRestoreRetry();
    try {
      const { user } = await firstValueFrom(this.http.get<{ user: User }>(apiUrl('/api/users/me')));
      if (this.token() !== token) return; // signed out or switched account while the request was in flight
      this.restoreDelayMs = 3_000;
      const wasOnAuthPage = this.router.navigated && /^\/(login|register)(\?|$)/.test(this.router.url);
      await this.setSession(token, user);
      if (wasOnAuthPage) {
        const ret = this.router.parseUrl(this.router.url).queryParams['returnUrl'];
        const target = typeof ret === 'string' && ret.startsWith('/') && !ret.startsWith('//') ? ret : '/';
        void this.router.navigateByUrl(target);
      }
    } catch (err) {
      if (this.token() !== token) return;
      if (err instanceof HttpErrorResponse && err.status === 401) {
        this.clearSession();
      } else {
        this.scheduleRestoreRetry();
      }
    }
  }

  private scheduleRestoreRetry(): void {
    if (!this.token() || this.user() || this.restoreTimer) return;
    window.addEventListener('online', this.onOnline, { once: true });
    const delay = this.restoreDelayMs;
    this.restoreDelayMs = Math.min(this.restoreDelayMs * 2, 30_000);
    this.restoreTimer = setTimeout(() => {
      this.restoreTimer = null;
      void this.restore();
    }, delay);
  }

  private cancelRestoreRetry(): void {
    if (this.restoreTimer) clearTimeout(this.restoreTimer);
    this.restoreTimer = null;
    window.removeEventListener('online', this.onOnline);
  }

  async login(email: string, password: string): Promise<User> {
    const res = await firstValueFrom(this.http.post<AuthResponse>(apiUrl('/api/auth/login'), { email, password }));
    await this.setSession(res.token, res.user, true);
    return res.user;
  }

  /** New accounts start with the language and theme the guest was already using. */
  async register(data: { name: string; email: string; password: string }): Promise<User> {
    const res = await firstValueFrom(
      this.http.post<AuthResponse>(apiUrl('/api/auth/register'), { ...data, language: this.language.current(), theme: this.theme.current() }),
    );
    await this.setSession(res.token, res.user, true);
    return res.user;
  }

  async logout(): Promise<void> {
    // Stop push to this browser first, while the session can still unregister it on the server.
    await this.injector
      .get(PushService)
      .disable()
      .catch(() => undefined);
    // Close the live notification stream before the session ends (the server also ends this session's streams).
    this.injector.get(NotificationService).stop();
    try {
      await firstValueFrom(this.http.post(apiUrl('/api/auth/logout'), {}));
    } catch {
      /* token may already be invalid — the local session is cleared either way */
    }
    this.clearSession();
    await this.router.navigateByUrl('/login');
  }

  /** Consumes the emailed verification token. Updates the session if the verified account is the one logged in. */
  async verifyEmail(token: string): Promise<User> {
    const { user } = await firstValueFrom(this.http.post<{ user: User }>(apiUrl('/api/auth/verify-email'), { token }));
    if (this.user()?.id === user.id) this.user.set(user);
    return user;
  }

  async resendVerification(): Promise<void> {
    await firstValueFrom(this.http.post(apiUrl('/api/auth/resend-verification'), {}));
  }

  async updateProfile(
    patch: Partial<Pick<User, 'name' | 'phone'>> & { language?: Lang; theme?: Theme; notificationPreferences?: Partial<NotificationPreferences> },
  ): Promise<User> {
    const { user } = await firstValueFrom(this.http.patch<{ user: User }>(apiUrl('/api/users/me'), patch));
    this.user.set(user);
    return user;
  }

  /** Keeps the local copy in sync after a preference changed through another endpoint (push subscribe/unsubscribe). */
  setLocalPreferences(patch: Partial<NotificationPreferences>): void {
    const user = this.user();
    if (user) this.user.set({ ...user, notificationPreferences: { ...user.notificationPreferences, ...patch } });
  }

  /** Changing the password ends every other session; the API returns a fresh token that keeps this tab signed in. */
  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    const { token } = await firstValueFrom(this.http.post<{ token: string }>(apiUrl('/api/users/me/password'), { currentPassword, newPassword }));
    this.token.set(token);
    writeStorage(STORAGE_KEYS.token, token);
  }

  clearSession(): void {
    this.cancelRestoreRetry();
    this.token.set(null);
    this.user.set(null);
    writeStorage(STORAGE_KEYS.token, null);
  }

  /**
   * The profile's saved preferences win on login and on revisit, so they follow the user across devices. A choice this
   * browser couldn't save to the account yet wins over it instead, and is sent again now. So does a language or theme
   * picked before signing in during this visit (`signedIn`: a login or registration in this tab); values merely left in
   * the browser, possibly by another account, never override the profile.
   */
  private async setSession(token: string, user: User, signedIn = false): Promise<void> {
    this.cancelRestoreRetry();
    this.token.set(token);
    writeStorage(STORAGE_KEYS.token, token);
    this.user.set(user);
    if (signedIn) {
      const visit = takeVisitPrefs();
      const changed = {
        ...(visit.language && visit.language !== user.language && { language: visit.language }),
        ...(visit.theme && visit.theme !== user.theme && { theme: visit.theme }),
      };
      if (changed.language || changed.theme) writePendingPrefs(user.id, { ...readPendingPrefs(user.id), ...changed });
    }
    const pending = readPendingPrefs(user.id);
    this.theme.apply(pending.theme ?? user.theme);
    await this.language.use(pending.language ?? user.language);
    if (pending.theme || pending.language) this.injector.get(PreferencesService).resume();
  }
}
