import { Injectable, inject } from '@angular/core';
import { AuthService } from './auth.service';
import { LanguageService } from './language.service';
import { Lang, Theme } from './models';
import { PendingPrefs, noteVisitPrefs, readPendingPrefs, writePendingPrefs } from './pending-prefs';
import { ThemeService } from './theme.service';
import { ToastService } from './toast.service';

/** saved: the account has it · local: a guest, kept in this browser only · failed: kept here and sent again later. */
export type SaveResult = 'saved' | 'local' | 'failed';

/**
 * Applies language/theme instantly and, for signed-in users, saves them to the profile so they follow the user.
 * A choice is remembered in the browser until the account has it: if saving fails the user is told, the choice
 * stays applied, and it is sent again on the next visit (instead of the account's older value coming back).
 * Only one save runs at a time and each sends the latest choice, so quick repeated clicks can't arrive out of order.
 */
@Injectable({ providedIn: 'root' })
export class PreferencesService {
  private readonly auth = inject(AuthService);
  private readonly language = inject(LanguageService);
  private readonly theme = inject(ThemeService);
  private readonly toast = inject(ToastService);
  /** The pending choice (also kept in memory, for browsers that block storage). */
  private pending: { user: string; prefs: PendingPrefs } | null = null;
  private saving: Promise<boolean> | null = null;
  private reported: Promise<boolean> | null = null;

  async setLanguage(lang: Lang): Promise<SaveResult> {
    if (!(await this.language.use(lang))) {
      this.toast.error('ERRORS.NETWORK');
      return 'failed';
    }
    return this.save({ language: lang });
  }

  setTheme(theme: Theme): Promise<SaveResult> {
    this.theme.apply(theme);
    return this.save({ theme });
  }

  toggleTheme(): Promise<SaveResult> {
    return this.setTheme(this.theme.current() === 'dark' ? 'light' : 'dark');
  }

  /** After sign-in or on a revisit: sends a choice that didn't reach the account last time (quietly; retried next visit). */
  resume(): void {
    const user = this.auth.user();
    if (!user) return;
    const stored = readPendingPrefs(user.id);
    if (this.pending?.user !== user.id) this.pending = { user: user.id, prefs: stored };
    else this.pending.prefs = { ...stored, ...this.pending.prefs };
    if (!this.pending.prefs.language && !this.pending.prefs.theme) return;
    void this.flush();
  }

  private async save(patch: PendingPrefs): Promise<SaveResult> {
    const user = this.auth.user();
    if (!user) {
      this.pending = null;
      noteVisitPrefs(patch); // carried over to the account at the next sign-in in this tab
      return 'local';
    }
    const stored = readPendingPrefs(user.id);
    if (this.pending?.user !== user.id) this.pending = { user: user.id, prefs: stored };
    else this.pending.prefs = { ...stored, ...this.pending.prefs };
    Object.assign(this.pending.prefs, patch);
    writePendingPrefs(user.id, this.pending.prefs);
    const run = this.flush();
    if (await run) return 'saved';
    // Clicks that shared one failed save get one message.
    if (this.reported !== run) this.toast.error('PROFILE.PREFS_SAVE_FAILED');
    this.reported = run;
    return 'failed';
  }

  /** Callers that arrive while a save is running share it; their newer choice goes out in its next round. */
  private flush(): Promise<boolean> {
    this.saving ??= this.drain().finally(() => (this.saving = null));
    return this.saving;
  }

  private async drain(): Promise<boolean> {
    for (;;) {
      const user = this.auth.user();
      if (!user || this.pending?.user !== user.id) return !!user;
      const sent = { ...this.pending.prefs };
      if (!sent.language && !sent.theme) return true;
      try {
        await this.auth.updateProfile(sent);
      } catch {
        return false; // stays pending, in memory and in the browser
      }
      // Forget what the account now has; a different choice made meanwhile stays and goes out in the next round.
      const left = this.pending;
      if (left?.user !== user.id) return true;
      if (left.prefs.language === sent.language) delete left.prefs.language;
      if (left.prefs.theme === sent.theme) delete left.prefs.theme;
      writePendingPrefs(user.id, left.prefs);
    }
  }
}
