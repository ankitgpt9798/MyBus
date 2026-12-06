import { isLang } from './language.service';
import { Lang, Theme } from './models';
import { STORAGE_KEYS, readStorage, writeStorage } from './storage';
import { isTheme } from './theme.service';

/** A language / theme choice of a signed-in user that the account doesn't have yet (the save failed or is on its way). */
export interface PendingPrefs {
  language?: Lang;
  theme?: Theme;
}

/** The pending choice of this user, as remembered in the browser (another account's leftovers are ignored). */
export function readPendingPrefs(userId: string): PendingPrefs {
  try {
    const stored = JSON.parse(readStorage(STORAGE_KEYS.pendingPrefs) ?? 'null') as { user?: unknown; language?: unknown; theme?: unknown } | null;
    if (!stored || stored.user !== userId) return {};
    return { ...(isLang(stored.language) && { language: stored.language }), ...(isTheme(stored.theme) && { theme: stored.theme }) };
  } catch {
    return {};
  }
}

export function writePendingPrefs(userId: string, prefs: PendingPrefs): void {
  writeStorage(STORAGE_KEYS.pendingPrefs, prefs.language || prefs.theme ? JSON.stringify({ user: userId, ...prefs }) : null);
}

/**
 * A language / theme explicitly picked during this visit before signing in. It is kept in sessionStorage (this tab only),
 * so values a previous visit or another account left in localStorage never count as a choice; the next sign-in in this
 * tab applies it and saves it to that account, then forgets it.
 */
export function noteVisitPrefs(patch: PendingPrefs): void {
  try {
    sessionStorage.setItem(STORAGE_KEYS.visitPrefs, JSON.stringify({ ...takeVisitPrefs(false), ...patch }));
  } catch {
    /* storage blocked: the choice still applies to this page */
  }
}

/** The choice of this visit (see noteVisitPrefs), forgotten once read unless `forget` is false. */
export function takeVisitPrefs(forget = true): PendingPrefs {
  try {
    const stored = JSON.parse(sessionStorage.getItem(STORAGE_KEYS.visitPrefs) ?? 'null') as { language?: unknown; theme?: unknown } | null;
    if (forget) sessionStorage.removeItem(STORAGE_KEYS.visitPrefs);
    return { ...(isLang(stored?.language) && { language: stored.language }), ...(isTheme(stored?.theme) && { theme: stored.theme }) };
  } catch {
    return {};
  }
}
