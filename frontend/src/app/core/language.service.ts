import { Injectable, inject, signal } from '@angular/core';
import { InterpolatableTranslationObject, TranslateCompiler, TranslateService, TranslationObject } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { Lang } from './models';
import { STORAGE_KEYS, readStorage, writeStorage } from './storage';

export const DEFAULT_LANG: Lang = 'en';
/** Language names are shown in their own script, as is usual for a language picker. */
export const LANGUAGES: { code: Lang; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'hi', label: 'हिन्दी' },
  { code: 'mr', label: 'मराठी' },
  { code: 'bn', label: 'বাংলা' },
  { code: 'te', label: 'తెలుగు' },
];

export const isLang = (v: unknown): v is Lang => LANGUAGES.some((l) => l.code === v);

/** Drops empty or blank string entries from loaded translation tables so they fall back to English as missing keys. */
export function stripEmptyTranslations(translations: TranslationObject): InterpolatableTranslationObject {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(translations)) {
    if (typeof v === 'string' && v.trim() === '') continue;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const nested = stripEmptyTranslations(v as TranslationObject);
      if (Object.keys(nested).length) out[k] = nested;
    } else {
      out[k] = v;
    }
  }
  return out as InterpolatableTranslationObject;
}

@Injectable()
export class NonEmptyTranslateCompiler extends TranslateCompiler {
  override compile(value: string): string {
    return value;
  }

  override compileTranslations(translations: TranslationObject): InterpolatableTranslationObject {
    return stripEmptyTranslations(translations);
  }
}

/**
 * Applies the UI language locally: ngx-translate, <html lang> and localStorage (for guests and revisits).
 * Switching re-renders every translate pipe and the locale-aware pipes without a reload.
 * Saving to the user profile lives in PreferencesService.
 */
@Injectable({ providedIn: 'root' })
export class LanguageService {
  private readonly translate = inject(TranslateService);
  readonly current = signal<Lang>(this.initialLang());

  constructor() {
    // Another open tab switched the language: follow it here too, without a reload (and without writing it back).
    window.addEventListener('storage', (e) => {
      if (e.key === STORAGE_KEYS.lang && isLang(e.newValue) && e.newValue !== this.current()) void this.use(e.newValue, false);
    });
  }

  private initialLang(): Lang {
    const stored = readStorage(STORAGE_KEYS.lang);
    if (isLang(stored)) return stored;
    const browser = (navigator.language || '').slice(0, 2);
    return isLang(browser) ? browser : DEFAULT_LANG;
  }

  /**
   * Unknown codes fall back to English; missing keys fall back to English via ngx-translate's fallbackLang.
   * Returns true if the requested language loaded; if loading fails, keeps whatever language is actually showing.
   */
  async use(lang: string, persist = true): Promise<boolean> {
    const next = isLang(lang) ? lang : DEFAULT_LANG;
    try {
      await firstValueFrom(this.translate.use(next));
      this.current.set(next);
      if (persist) writeStorage(STORAGE_KEYS.lang, next);
      document.documentElement.lang = next;
      return true;
    } catch {
      // Translation file failed to load: keep the language ngx-translate is actually showing (or English on first load).
      const showing = this.translate.getCurrentLang();
      const actual: Lang = isLang(showing) ? showing : DEFAULT_LANG;
      this.current.set(actual);
      document.documentElement.lang = actual;
      return false;
    }
  }
}
