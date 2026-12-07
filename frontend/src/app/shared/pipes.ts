import { Pipe, PipeTransform, inject } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';

// Formatting follows the active UI language: the pipes read ngx-translate's currentLang signal,
// so templates re-render with the new locale when the language changes.

// Marathi, Bengali and Telugu keep their month/day names but use Latin digits (-u-nu-latn),
// matching seat numbers and times elsewhere in the UI.
const LOCALES: Record<string, string> = {
  en: 'en-IN',
  hi: 'hi-IN',
  mr: 'mr-IN-u-nu-latn',
  bn: 'bn-IN-u-nu-latn',
  te: 'te-IN-u-nu-latn',
};
const localeOf = (translate: TranslateService) => LOCALES[translate.currentLang() ?? 'en'] ?? 'en-IN';

type DateStyle = 'time' | 'date' | 'datetime' | 'day';
const DATE_OPTIONS: Record<DateStyle, Intl.DateTimeFormatOptions> = {
  // 24-hour times (as on Indian bus tickets) also avoid Latin "am/pm" inside Hindi and Marathi text.
  time: { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
  date: { day: 'numeric', month: 'short', year: 'numeric' },
  datetime: { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
  day: { weekday: 'short', day: 'numeric', month: 'short' },
};
const formatters = new Map<string, Intl.DateTimeFormat>();

/** Locale-aware date/time, always in IST: {{ value | appDate:'time' }}. A bare YYYY-MM-DD is treated as an IST calendar day. */
@Pipe({ name: 'appDate', pure: false })
export class AppDatePipe implements PipeTransform {
  private readonly translate = inject(TranslateService);

  transform(value: string | Date | null | undefined, style: DateStyle = 'datetime'): string {
    if (!value) return '';
    const locale = localeOf(this.translate);
    const key = `${locale}|${style}`;
    let fmt = formatters.get(key);
    if (!fmt) {
      fmt = new Intl.DateTimeFormat(locale, { ...DATE_OPTIONS[style], timeZone: 'Asia/Kolkata' });
      formatters.set(key, fmt);
    }
    const date = typeof value === 'string' ? new Date(value.length === 10 ? `${value}T12:00:00+05:30` : value) : value;
    return Number.isNaN(date.getTime()) ? '' : fmt.format(date);
  }
}

/** Rupee amount: {{ 499 | inr }} -> ₹499 */
@Pipe({ name: 'inr', pure: false })
export class InrPipe implements PipeTransform {
  private readonly translate = inject(TranslateService);

  transform(value: number | null | undefined): string {
    if (value === null || value === undefined) return '';
    return new Intl.NumberFormat(localeOf(this.translate), { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(value);
  }
}

/** Localized number: {{ 12 | num }} */
@Pipe({ name: 'num', pure: false })
export class NumPipe implements PipeTransform {
  private readonly translate = inject(TranslateService);

  /** fixed: exact number of decimals (e.g. 1 → "4.0" for ratings). */
  transform(value: number | null | undefined, fixed?: number): string {
    if (value === null || value === undefined) return '';
    const digits = fixed === undefined ? { maximumFractionDigits: 1 } : { minimumFractionDigits: fixed, maximumFractionDigits: fixed };
    return new Intl.NumberFormat(localeOf(this.translate), digits).format(value);
  }
}

/** Minutes -> "5h 30m" or "54m" with translated units (COMMON.DURATION / COMMON.DURATION_MIN). */
@Pipe({ name: 'duration', pure: false })
export class DurationPipe implements PipeTransform {
  private readonly translate = inject(TranslateService);

  transform(minutes: number | null | undefined): string {
    if (minutes === null || minutes === undefined) return '';
    const total = Math.max(0, Math.round(minutes));
    const h = Math.floor(total / 60);
    const m = total % 60;
    return h > 0 ? this.translate.instant('COMMON.DURATION', { h, m }) : this.translate.instant('COMMON.DURATION_MIN', { m });
  }
}

/** A member's public name; an account without a name is shown as a translated "Traveller" (COMMON.TRAVELLER). */
@Pipe({ name: 'person', pure: false })
export class PersonPipe implements PipeTransform {
  private readonly translate = inject(TranslateService);

  transform(name: string | null | undefined): string {
    return name?.trim() || this.translate.instant('COMMON.TRAVELLER');
  }
}

/**
 * Maps any of the 10 MyBus city names (in any supported language) back to its canonical English key.
 * Lets saved routes, shared planner URLs and stops translate cleanly regardless of the language they were saved in.
 */
const CITY_ALIASES: Record<string, string[]> = {
  Agra: ['Agra', 'आगरा', 'आग्रा', 'আগ্রা', 'ఆగ్రా'],
  Ahmedabad: ['Ahmedabad', 'अहमदाबाद', 'আহমেদাবাদ', 'అహ్మదాబాద్'],
  Bengaluru: ['Bengaluru', 'बेंगलुरु', 'बंगळुरू', 'বেঙ্গালুরু', 'బెంగళూరు'],
  Chennai: ['Chennai', 'चेन्नई', 'চেন্নাই', 'చెన్నై'],
  Delhi: ['Delhi', 'दिल्ली', 'দিল্লি', 'ఢిల్లీ'],
  Goa: ['Goa', 'गोवा', 'গোয়া', 'గోవా'],
  Hyderabad: ['Hyderabad', 'हैदराबाद', 'হায়দরাবাদ', 'హైదరాబాద్'],
  Jaipur: ['Jaipur', 'जयपुर', 'जयपूर', 'জয়পুর', 'జైపూర్'],
  Mumbai: ['Mumbai', 'मुंबई', 'মুম্বই', 'ముంబై'],
  Pune: ['Pune', 'पुणे', 'পুনে', 'పుణె'],
};
const CANONICAL_CITY = new Map<string, string>(
  Object.entries(CITY_ALIASES).flatMap(([canonical, names]) => names.map((n) => [n.toLowerCase(), canonical] as const)),
);

/** Returns the canonical MyBus city key (e.g. 'Mumbai') if `name` matches one of the 10 cities in any language, else null. */
export function canonicalCity(name: string | null | undefined): string | null {
  if (!name) return null;
  return CANONICAL_CITY.get(name.trim().toLowerCase()) ?? null;
}

/** City names are translated via CITY.<name>; unknown cities are shown as stored. */
@Pipe({ name: 'city', pure: false })
export class CityPipe implements PipeTransform {
  private readonly translate = inject(TranslateService);

  transform(name: string | null | undefined): string {
    if (!name) return '';
    const canonical = canonicalCity(name) ?? name;
    const key = `CITY.${canonical}`;
    const value = this.translate.instant(key);
    return value === key ? name : value;
  }
}

/**
 * Boarding / dropping points are stored as "<stop>, <city>" (e.g. "Dadar East, Mumbai"): the city part is translated
 * via CITY.<name> ("Dadar East, मुंबई"), the stop name is kept. A stop that is just a city name is translated too;
 * anything else is shown as stored.
 */
@Pipe({ name: 'stop', pure: false })
export class StopPipe implements PipeTransform {
  private readonly translate = inject(TranslateService);

  transform(name: string | null | undefined): string {
    if (!name) return '';
    const at = name.lastIndexOf(', ');
    const city = at < 0 ? name : name.slice(at + 2);
    const canonical = canonicalCity(city) ?? city;
    const key = `CITY.${canonical}`;
    const value = this.translate.instant(key);
    if (value === key) return name;
    return at < 0 ? value : `${name.slice(0, at)}, ${value}`;
  }
}
