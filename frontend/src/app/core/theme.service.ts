import { Injectable, signal } from '@angular/core';
import { Theme } from './models';
import { STORAGE_KEYS, readStorage, writeStorage } from './storage';

export const DEFAULT_THEME: Theme = 'light';
export const isTheme = (v: unknown): v is Theme => v === 'light' || v === 'dark';

/**
 * Applies the theme by setting <html data-theme>; all colours are CSS variables, so the switch is instant.
 * index.html runs the same lookup inline before Angular boots, so the first paint already has the right theme.
 * With no stored preference the default is light.
 */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  readonly current = signal<Theme>(this.initialTheme());

  private initialTheme(): Theme {
    const stored = readStorage(STORAGE_KEYS.theme);
    if (isTheme(stored)) return stored;
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) return 'dark';
    return DEFAULT_THEME;
  }

  init(): void {
    this.apply(this.current(), false);
    // Follow OS theme changes while the user has not chosen a theme explicitly.
    if (typeof window !== 'undefined' && window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      mq.addEventListener?.('change', (e) => {
        if (!isTheme(readStorage(STORAGE_KEYS.theme))) this.apply(e.matches ? 'dark' : 'light', false);
      });
    }
    // Another open tab switched the theme (the storage event fires only in the other tabs): follow it without a reload.
    window.addEventListener('storage', (e) => {
      if (e.key === STORAGE_KEYS.theme && isTheme(e.newValue) && e.newValue !== this.current()) this.apply(e.newValue, false);
    });
    // Tickets are printed on white paper: print with the light colours, then put the chosen theme back.
    window.addEventListener('beforeprint', () => (document.documentElement.dataset['theme'] = 'light'));
    window.addEventListener('afterprint', () => (document.documentElement.dataset['theme'] = this.current()));
  }

  apply(theme: string, persist = true): void {
    const next = isTheme(theme) ? theme : DEFAULT_THEME;
    this.current.set(next);
    document.documentElement.dataset['theme'] = next;
    if (persist) writeStorage(STORAGE_KEYS.theme, next);
  }
}
