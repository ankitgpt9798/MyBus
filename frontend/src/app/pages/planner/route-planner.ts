import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, TitleStrategy } from '@angular/router';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ApiService } from '../../core/api.service';
import { HttpErrorResponse } from '@angular/common/http';
import { errorCode, errorKey } from '../../core/api-error';
import { AuthService } from '../../core/auth.service';
import { PlanResponse, PlannedRoute, PlannerPlace, PlannerStatus, SavedPlace, SavedRoute, TrafficSection } from '../../core/models';
import { TranslatedTitleStrategy } from '../../core/title.strategy';
import { ToastService } from '../../core/toast.service';
import { Dialog } from '../../shared/dialog';
import { FieldError } from '../../shared/field-error';
import { Icon } from '../../shared/icons';
import { AppDatePipe, CityPipe, DurationPipe, NumPipe, canonicalCity } from '../../shared/pipes';
import { PluralPipe } from '../../shared/plural.pipe';
import { TranslateOrPipe } from '../../shared/translate-or.pipe';
import { CompareTable } from './compare-table';
import { PlaceInput } from './place-input';
import { MapStop, PlannerMap } from './planner-map';
import { CHANGE_THRESHOLD_S, DEFAULT_REFRESH_MS, IDLE_STOP_MS, fasterAlternative, isSameRoad, matchRoute, trafficLevel, trafficPick } from './planner.traffic';
import { SAVED_NAME_MAX, SavedRoutesPanel } from './saved-routes';

type Field = 'start' | 'end' | number; // a number is a waypoint key
type City = { name: string; lat: number; lon: number };
type PlanBody = { start: { lat: number; lon: number }; end: { lat: number; lon: number }; waypoints: { lat: number; lon: number }[]; departAt?: string };
const MAX_WAYPOINTS = 5;
const MAX_DEPART_AHEAD_MS = 14 * 24 * 60 * 60 * 1000;
const COORD = /^(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)(?:,(.*))?$/;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const toLocalInput = (ms: number) => new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 16);
const parseIstInput = (val: string): Date | undefined => {
  if (!val) return undefined;
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(val)) return new Date(val);
  return new Date(val.length === 16 ? `${val}:00+05:30` : `${val}+05:30`);
};

/** "lat,lon,label" in the URL so a plan can be bookmarked and shared. */
const encodePlace = (p: PlannerPlace) => `${p.lat.toFixed(5)},${p.lon.toFixed(5)},${p.label}`;
function decodePlace(value: string | undefined): PlannerPlace | null {
  const m = value?.match(COORD);
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const label = (m[3] ?? '').trim().slice(0, 120) || `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
  return { id: `url:${lat},${lon}`, label, address: '', lat, lon, type: 'pin' };
}
const point = (p: PlannerPlace) => ({ lat: p.lat, lon: p.lon });
const savedPlace = (p: PlannerPlace): SavedPlace => ({ label: p.label, lat: p.lat, lon: p.lon });
const fromSaved = (p: SavedPlace): PlannerPlace => ({ id: `saved:${p.lat},${p.lon}`, label: p.label, address: '', lat: p.lat, lon: p.lon, type: 'pin' });

/**
 * Route planner (R3): start, destination and up to five stops with typeahead search; suggested routes with live
 * traffic (coloured on the map), a compare table, faster-route suggestions, saved routes and live updates while
 * the plan is open. The plan lives in the URL (?start&end&via, or ?saved=<id>).
 */
@Component({
  selector: 'app-route-planner',
  imports: [
    ReactiveFormsModule,
    TranslatePipe,
    Icon,
    Dialog,
    FieldError,
    PlaceInput,
    PlannerMap,
    CompareTable,
    SavedRoutesPanel,
    AppDatePipe,
    CityPipe,
    DurationPipe,
    NumPipe,
    PluralPipe,
    TranslateOrPipe,
  ],
  templateUrl: './route-planner.html',
  styleUrl: './route-planner.scss',
})
export class RoutePlannerPage {
  readonly startParam = input<string | undefined>(undefined, { alias: 'start' });
  readonly endParam = input<string | undefined>(undefined, { alias: 'end' });
  readonly viaParam = input<string | string[] | undefined>(undefined, { alias: 'via' });
  /** City names from links on route and trip pages (?from=Mumbai&to=Pune). */
  readonly fromCity = input<string | undefined>(undefined, { alias: 'from' });
  readonly toCity = input<string | undefined>(undefined, { alias: 'to' });
  /** A saved route to open (quick access links). */
  readonly savedParam = input<string | undefined>(undefined, { alias: 'saved' });

  private readonly api = inject(ApiService);
  private readonly router = inject(Router);
  private readonly translate = inject(TranslateService);
  private readonly toast = inject(ToastService);
  private readonly titles = inject(TitleStrategy) as TranslatedTitleStrategy;
  protected readonly auth = inject(AuthService);
  protected readonly maxWaypoints = MAX_WAYPOINTS;
  protected readonly nameMax = SAVED_NAME_MAX;

  protected readonly status = signal<PlannerStatus | null>(null);
  protected readonly cities = signal<City[]>([]);
  protected readonly start = signal<PlannerPlace | null>(null);
  protected readonly end = signal<PlannerPlace | null>(null);
  protected readonly waypoints = signal<{ key: number; place: PlannerPlace | null }[]>([]);
  protected readonly activeField = signal<Field>('start');
  protected readonly departLater = signal(false);
  protected readonly departAt = signal('');
  protected readonly result = signal<PlanResponse | null>(null);
  protected readonly selectedId = signal<string | null>(null);
  protected readonly planning = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly tilesFallback = signal(false);
  protected readonly view = signal<'list' | 'compare'>('list');
  /** Changes on every new plan so the map fits it (refreshes keep the user's view). */
  protected readonly fitKey = signal(0);

  // Live updates
  protected readonly lastUpdated = signal<string | null>(null);
  protected readonly refreshing = signal(false);
  protected readonly updates = signal<'off' | 'live' | 'paused' | 'offline' | 'stopped'>('off');
  /** The last traffic change of the selected route worth mentioning (seconds, + slower / − faster). */
  protected readonly change = signal<number | null>(null);
  /** Live traffic dropped out at the last refresh: the routes keep their last traffic figures until it is back. */
  protected readonly stale = signal(false);
  /** Dismissed suggestion remembered by road geometry (not list index), so refreshes don't forget it or hide a different road. */
  private readonly dismissed = signal<{ route: PlannedRoute; savingS: number } | null>(null);
  private readonly now = signal(Date.now());

  // Saving
  protected readonly saveOpen = signal(false);
  protected readonly saveSubmitted = signal(false);
  protected readonly saveBusy = signal(false);
  protected readonly saveError = signal<{ key: string; params?: Record<string, unknown> } | null>(null);
  protected readonly savedVersion = signal(0);
  protected readonly saveName = new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.maxLength(SAVED_NAME_MAX)] });

  protected readonly canPlan = computed(() => !!this.start() && !!this.end() && !this.planning());
  /** False while the planner works without live traffic (no provider key or provider unavailable). */
  protected readonly liveTraffic = computed(() => this.result()?.liveTraffic ?? this.status()?.liveTraffic ?? true);
  protected readonly tiles = computed(() => (this.tilesFallback() ? 'osm' : (this.status()?.tiles ?? null)));
  private readonly refreshMs = computed(() => this.status()?.refreshMs ?? DEFAULT_REFRESH_MS);
  /** A plan for a later departure: times use the typical traffic for then, and there are no live updates. */
  protected readonly later = computed(() => !!this.result()?.departAt);
  /** Fallback routing with stops gives a single route (the fallback router offers alternatives only from A to B). */
  protected readonly noAlternatives = computed(() => {
    const r = this.result();
    return !!r && !r.liveTraffic && r.routes.length === 1 && r.routes[0].legs.length > 1;
  });
  /** Id of the quickest suggested route (labelled "Fastest"); the others are numbered alternatives. */
  protected readonly fastestId = computed(() => {
    const routes = this.result()?.routes ?? [];
    return routes.length ? routes.reduce((best, r) => (r.summary.travelTimeS < best.summary.travelTimeS ? r : best)).id : null;
  });
  protected readonly selectedRoute = computed(() => this.result()?.routes.find((r) => r.id === this.selectedId()) ?? null);
  /** The selected route is first because of traffic: another route would be quicker without it. */
  protected readonly trafficPick = computed(() => {
    const res = this.result();
    return res?.liveTraffic ? trafficPick(res.routes, this.selectedId()) : null;
  });
  /** Traffic-based suggestion: a clearly faster alternative, unless dismissed and not significantly better since. */
  protected readonly suggestion = computed(() => {
    const res = this.result();
    if (!res?.liveTraffic) return null;
    const s = fasterAlternative(res.routes, this.selectedId());
    const d = this.dismissed();
    if (!s || (d && isSameRoad(d.route, s.route) && s.savingS < d.savingS + CHANGE_THRESHOLD_S)) return null;
    return s;
  });
  protected readonly stops = computed<MapStop[]>(() => {
    const list: MapStop[] = [];
    const s = this.start();
    if (s) list.push({ place: s, role: 'start', badge: 'A' });
    this.waypoints().forEach((w, i) => w.place && list.push({ place: w.place, role: 'via', badge: String(i + 1) }));
    const e = this.end();
    if (e) list.push({ place: e, role: 'end', badge: 'B' });
    return list;
  });
  protected readonly minDepart = computed(() => toLocalInput(this.now() + 5 * 60_000));
  protected readonly maxDepart = computed(() => toLocalInput(this.now() + MAX_DEPART_AHEAD_MS));
  protected readonly titleFor = (r: PlannedRoute) => {
    const t = this.routeTitle(r);
    return this.translate.instant(t.key, { n: t.n });
  };

  private nextKey = 1;
  private restored = false;
  private lastBody: PlanBody | null = null;
  private baselineTimeS: number | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastActivity = Date.now();
  private destroyed = false;
  private readonly citiesLoaded: Promise<City[]>;

  constructor() {
    void this.api
      .plannerStatus()
      .then((s) => this.status.set(s))
      .catch(() => this.status.set({ provider: 'osrm', liveTraffic: false, tiles: 'osm' }));
    this.citiesLoaded = this.api
      .plannerCities()
      .then((r) => {
        this.cities.set(r.cities);
        return r.cities;
      })
      .catch(() => [] as City[]);
    // Restore the plan once from the URL; later URL changes come from this page itself.
    effect(() => {
      const q = { start: this.startParam(), end: this.endParam(), via: this.viaParam(), from: this.fromCity(), to: this.toCity(), saved: this.savedParam() };
      if (this.restored) return;
      this.restored = true;
      untracked(() => void this.restore(q, this.citiesLoaded));
    });

    // Live updates pause while the tab is hidden or offline and resume when the user is back.
    const onVisibility = () => (document.visibilityState === 'visible' ? this.resume() : this.pause());
    const onOnline = () => this.resume();
    const onOffline = () => this.pause();
    const onActivity = () => {
      this.lastActivity = Date.now();
      if (this.updates() === 'stopped') this.resume();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('focus', onOnline);
    for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) document.addEventListener(type, onActivity, { passive: true });
    const clock = setInterval(() => this.now.set(Date.now()), 30_000);
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      clearInterval(clock);
      this.stopUpdates();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('focus', onOnline);
      for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) document.removeEventListener(type, onActivity);
    });
    // Seeded city picks are re-labelled when the language changes (search results keep the provider's text).
    this.translate.onLangChange.pipe(takeUntilDestroyed()).subscribe(() => {
      const relabel = (p: PlannerPlace | null) => (p?.id.startsWith('city:') ? { ...p, label: this.cityLabel(p.id.slice(5)) } : p);
      this.start.update(relabel);
      this.end.update(relabel);
      this.waypoints.update((list) => list.map((w) => ({ ...w, place: relabel(w.place) })));
      // The title was re-rendered before the places were re-labelled: render it again with the new names.
      this.titles.refresh();
    });
  }

  private cityLabel(name: string): string {
    const key = `CITY.${name}`;
    const t = this.translate.instant(key);
    return t === key ? name : t;
  }

  private cityPlace(c: City): PlannerPlace {
    return { id: `city:${c.name}`, label: this.cityLabel(c.name), address: '', lat: c.lat, lon: c.lon, type: 'city' };
  }

  /** Recognises the 10 MyBus cities in URL links or saved routes so their labels follow language switches. */
  private resolvePlace(place: PlannerPlace | null, cities: City[]): PlannerPlace | null {
    if (!place) return null;
    if (place.type !== 'city' && place.type !== 'pin') return place;
    const byName = canonicalCity(place.label);
    const byCoords =
      !byName && !/^-?\d/.test(place.label) && !place.label.includes(',')
        ? cities.find((c) => Math.abs(c.lat - place.lat) < 0.001 && Math.abs(c.lon - place.lon) < 0.001)?.name
        : undefined;
    const city = byName ?? byCoords;
    if (!city) return place;
    return { ...place, id: `city:${city}`, label: this.cityLabel(city), type: 'city' };
  }

  private async restore(
    q: { start?: string; end?: string; via?: string | string[]; from?: string; to?: string; saved?: string; departAt?: string },
    citiesLoaded: Promise<City[]>,
  ): Promise<void> {
    if (q.saved && this.auth.isLoggedIn()) {
      const saved = (await this.api.savedRoutes().catch(() => ({ saved: [] as SavedRoute[] }))).saved.find((s) => s.id === q.saved);
      if (saved) return this.openSaved(saved);
    }
    const list = await citiesLoaded;
    let start = this.resolvePlace(decodePlace(q.start), list);
    let end = this.resolvePlace(decodePlace(q.end), list);
    const via = (Array.isArray(q.via) ? q.via : q.via ? [q.via] : [])
      .map((v) => this.resolvePlace(decodePlace(v), list))
      .filter((p): p is PlannerPlace => !!p)
      .slice(0, MAX_WAYPOINTS);
    if ((!start && q.from) || (!end && q.to)) {
      const find = (name?: string) => {
        const key = canonicalCity(name) ?? name;
        return list.find((c) => c.name === key);
      };
      if (!start && find(q.from)) start = this.cityPlace(find(q.from)!);
      if (!end && find(q.to)) end = this.cityPlace(find(q.to)!);
    }
    if (q.departAt) {
      const d = parseIstInput(q.departAt);
      if (d && !Number.isNaN(d.getTime())) {
        this.departLater.set(true);
        this.departAt.set(toLocalInput(d.getTime()));
      }
    }
    this.start.set(start);
    this.end.set(end);
    this.waypoints.set(via.map((place) => ({ key: this.nextKey++, place })));
    this.activeField.set(!start ? 'start' : !end ? 'end' : 'start');
    if (start && end) await this.plan();
  }

  private clearResult(): void {
    this.result.set(null);
    this.selectedId.set(null);
    this.baselineTimeS = null;
    this.change.set(null);
    this.dismissed.set(null);
    this.stale.set(false);
    this.stopUpdates();
  }

  protected setDepartLater(later: boolean): void {
    this.departLater.set(later);
    if (later) {
      const now = Date.now();
      this.now.set(now);
      if (!this.departAt()) this.departAt.set(toLocalInput(now + 60 * 60_000));
    }
    this.clearResult();
  }

  protected setDepartAt(value: string): void {
    this.departAt.set(value);
    this.clearResult();
  }

  protected departAtIso(): string | null {
    const d = parseIstInput(this.departAt());
    return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
  }

  protected setField(field: Field, place: PlannerPlace | null): void {
    const resolved = this.resolvePlace(place, this.cities());
    if (field === 'start') this.start.set(resolved);
    else if (field === 'end') this.end.set(resolved);
    else this.waypoints.update((list) => list.map((w) => (w.key === field ? { ...w, place: resolved } : w)));
    // The suggested routes no longer match the places.
    this.clearResult();
    this.error.set(null);
  }

  /** Quick picks and map clicks fill the field in focus, then move on to the destination. */
  private fillActive(place: PlannerPlace): void {
    const field = this.activeField();
    this.setField(field, place);
    if (field === 'start' && !this.end()) this.activeField.set('end');
  }

  protected pickCity(c: City): void {
    this.fillActive(this.cityPlace(c));
  }

  protected onMapClick(p: { lat: number; lon: number }): void {
    this.fillActive({ id: `pin:${p.lat},${p.lon}`, label: `${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}`, address: '', lat: p.lat, lon: p.lon, type: 'pin' });
  }

  protected swap(): void {
    const [s, e] = [this.start(), this.end()];
    const had = !!this.result();
    this.start.set(e);
    this.end.set(s);
    this.waypoints.update((list) => [...list].reverse());
    this.clearResult();
    if (had && e && s) void this.plan();
  }

  protected addWaypoint(): void {
    if (this.waypoints().length >= MAX_WAYPOINTS) return;
    const key = this.nextKey++;
    this.waypoints.update((list) => [...list, { key, place: null }]);
    this.activeField.set(key);
    setTimeout(() => document.getElementById(`via-${key}`)?.focus());
  }

  protected removeWaypoint(key: number): void {
    const hadPlace = !!this.waypoints().find((w) => w.key === key)?.place;
    this.waypoints.update((list) => list.filter((w) => w.key !== key));
    if (this.activeField() === key) this.activeField.set('end');
    if (hadPlace) this.clearResult();
  }

  protected moveWaypoint(key: number, step: -1 | 1): void {
    const list = [...this.waypoints()];
    const i = list.findIndex((w) => w.key === key);
    const j = i + step;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    this.waypoints.set(list);
    this.clearResult();
    setTimeout(() => {
      const row = document.querySelector<HTMLElement>(`[data-key="${key}"]`);
      const target =
        row?.querySelector<HTMLElement>(`.${step < 0 ? 'via-up' : 'via-down'}:not([disabled])`) ??
        row?.querySelector<HTMLElement>(`.${step < 0 ? 'via-down' : 'via-up'}:not([disabled])`) ??
        row?.querySelector<HTMLElement>('.via-remove');
      target?.focus();
    });
  }

  protected async plan(): Promise<void> {
    const s = this.start();
    const e = this.end();
    if (!s || !e || this.planning()) return;
    const via = this.waypoints()
      .map((w) => w.place)
      .filter((p): p is PlannerPlace => !!p);
    const departRaw = this.departLater() && this.departAt() ? parseIstInput(this.departAt()) : undefined;
    if (departRaw) {
      const t = departRaw.getTime();
      const now = Date.now();
      this.now.set(now);
      if (Number.isNaN(t) || t < now - 60_000 || t > now + MAX_DEPART_AHEAD_MS) {
        this.error.set('ERRORS.PLANNER_DEPART_RANGE');
        return;
      }
    }
    this.planning.set(true);
    this.error.set(null);
    this.stopUpdates();
    try {
      const departAt = departRaw?.toISOString();
      const body: PlanBody = { start: point(s), end: point(e), waypoints: via.map(point), departAt };
      const res = await this.api.planRoutes(body);
      if (this.destroyed) return;
      this.lastBody = body;
      this.result.set(res);
      this.selectedId.set(this.fastestId());
      this.baselineTimeS = this.selectedRoute()?.summary.travelTimeS ?? null;
      this.change.set(null);
      this.dismissed.set(null);
      this.stale.set(false);
      this.fitKey.update((k) => k + 1);
      this.lastUpdated.set(res.fetchedAt);
      // Live updates are for leaving now; a later departure already uses the typical traffic for that time.
      if (res.liveTraffic && !res.departAt) this.startUpdates();
      // The URL update is a navigation, which resets the page title; the plan's title is set after it.
      void this.router
        .navigate([], {
          queryParams: {
            start: encodePlace(s),
            end: encodePlace(e),
            via: via.length ? via.map(encodePlace) : null,
            departAt: departAt ?? null,
            from: null,
            to: null,
            saved: null,
          },
          replaceUrl: true,
        })
        .then(() => {
          if (!this.destroyed) {
            this.titles.setDynamicTitle(() => this.translate.instant('PLANNER.TAB_TITLE', { from: this.start()?.label ?? s.label, to: this.end()?.label ?? e.label }));
          }
        });
    } catch (err) {
      this.result.set(null);
      this.error.set(errorKey(err));
    } finally {
      this.planning.set(false);
    }
  }

  protected submit(event: Event): void {
    event.preventDefault();
    void this.plan();
  }

  // ---------- Live updates

  private startUpdates(): void {
    this.lastActivity = Date.now();
    this.updates.set(document.visibilityState === 'visible' && navigator.onLine ? 'live' : 'paused');
    this.schedule();
  }

  private stopUpdates(): void {
    clearTimeout(this.timer);
    this.updates.set('off');
  }

  private schedule(): void {
    clearTimeout(this.timer);
    if (this.updates() !== 'live') return;
    this.timer = setTimeout(() => void this.refresh(false), this.refreshMs());
  }

  private pause(): void {
    if (this.updates() === 'off') return;
    clearTimeout(this.timer);
    if (this.updates() === 'live') this.updates.set(navigator.onLine ? 'paused' : 'offline');
  }

  /** Back on the page (visible, online, focused or active again): refresh now if the data is due, then keep going. */
  private resume(): void {
    if (this.updates() === 'off' || document.visibilityState !== 'visible' || !navigator.onLine) return;
    const wasLive = this.updates() === 'live';
    this.updates.set('live');
    this.lastActivity = Date.now();
    const age = Date.now() - new Date(this.lastUpdated() ?? 0).getTime();
    if (!wasLive && age >= this.refreshMs()) void this.refresh(false);
    else if (!wasLive) this.schedule();
  }

  /** Re-fetches the open plan and updates times, delays and colours in place (selection and map view are kept). */
  protected async refresh(manual: boolean): Promise<void> {
    const res = this.result();
    if (!res || !this.lastBody || this.planning() || this.refreshing()) return;
    if (!manual) {
      if (document.visibilityState !== 'visible' || !navigator.onLine) return this.pause();
      if (Date.now() - this.lastActivity > IDLE_STOP_MS) {
        clearTimeout(this.timer);
        this.updates.set('stopped');
        return;
      }
    }
    this.refreshing.set(true);
    const body = this.lastBody;
    try {
      const next = await this.api.planRoutes(manual ? { ...body, fresh: true } : body);
      if (this.destroyed || this.lastBody !== body || !this.result()) return; // left or plan changed meanwhile
      // Live traffic dropped out (the answer is the fallback without traffic): comparing it with the last traffic times
      // would report a false change. Keep the last figures, marked as out of date, and try again at the next interval.
      this.stale.set(!next.liveTraffic);
      if (!next.liveTraffic) return;
      const prev = res.routes.find((r) => r.id === this.selectedId());
      const same = prev ? matchRoute(prev, next.routes) : null;
      this.result.set(next);
      this.selectedId.set(same?.id ?? next.routes[0]?.id ?? null);
      this.lastUpdated.set(next.fetchedAt);
      if (prev && same) {
        // Compare against the last announced (or initial) time so gradual traffic drift still triggers an update.
        const baseline = this.baselineTimeS ?? prev.summary.travelTimeS;
        const delta = same.summary.travelTimeS - baseline;
        if (Math.abs(delta) >= CHANGE_THRESHOLD_S) {
          const minutes = Math.round(Math.abs(delta) / 60);
          this.baselineTimeS = same.summary.travelTimeS;
          this.change.set(delta);
          this.toast.show(delta > 0 ? 'PLANNER.UPDATE_SLOWER' : 'PLANNER.UPDATE_FASTER', 'info', { count: minutes }, { count: minutes }, 6000);
        }
      } else {
        this.baselineTimeS = this.selectedRoute()?.summary.travelTimeS ?? null;
      }
      if (manual && this.updates() !== 'off') this.updates.set(document.visibilityState === 'visible' ? 'live' : 'paused');
    } catch (err) {
      // Keep showing the last routes, marked stale so the UI doesn't look live after a failed refresh.
      this.stale.set(true);
      if (manual) this.toast.error(errorKey(err));
    } finally {
      this.refreshing.set(false);
      this.schedule();
    }
  }

  // ---------- Suggestions

  protected selectRoute(id: string): void {
    if (this.selectedId() === id) return;
    this.selectedId.set(id);
    this.baselineTimeS = this.selectedRoute()?.summary.travelTimeS ?? null;
    this.change.set(null);
  }

  protected switchTo(id: string): void {
    this.selectRoute(id);
    this.dismissed.set(null);
  }

  protected dismissSuggestion(): void {
    const s = this.suggestion();
    if (s) this.dismissed.set({ route: s.route, savingS: s.savingS });
  }

  // ---------- Saved routes

  protected openSave(): void {
    if (!this.auth.isLoggedIn()) {
      void this.router.navigate(['/login'], { queryParams: { returnUrl: this.router.url } });
      return;
    }
    const s = this.start();
    const e = this.end();
    this.saveName.reset(`${s?.label ?? ''} → ${e?.label ?? ''}`.slice(0, SAVED_NAME_MAX));
    this.saveSubmitted.set(false);
    this.saveError.set(null);
    this.saveOpen.set(true);
  }

  protected async save(event: Event): Promise<void> {
    event.preventDefault();
    const s = this.start();
    const e = this.end();
    this.saveSubmitted.set(true);
    this.saveName.setValue(this.saveName.value.trim());
    if (!s || !e || this.saveName.invalid) return;
    this.saveBusy.set(true);
    this.saveError.set(null);
    try {
      const via = this.waypoints()
        .map((w) => w.place)
        .filter((p): p is PlannerPlace => !!p);
      await this.api.saveRoute({ name: this.saveName.value, start: savedPlace(s), end: savedPlace(e), waypoints: via.map(savedPlace) });
      this.saveOpen.set(false);
      this.savedVersion.update((v) => v + 1);
      this.toast.success('PLANNER.SAVED_TOAST');
    } catch (err) {
      const existing = errorCode(err) === 'PLANNER_SAVED_DUPLICATE' ? (err as HttpErrorResponse).error?.details?.[0]?.params?.name : undefined;
      this.saveError.set(typeof existing === 'string' ? { key: 'PLANNER.ALREADY_SAVED_AS', params: { name: existing } } : { key: errorKey(err) });
    } finally {
      this.saveBusy.set(false);
    }
  }

  /** One click on a saved route: fill the planner with it, count the use and plan. */
  protected async openSaved(saved: SavedRoute): Promise<void> {
    const list = this.cities().length ? this.cities() : await this.citiesLoaded;
    this.start.set(this.resolvePlace(fromSaved(saved.start), list));
    this.end.set(this.resolvePlace(fromSaved(saved.end), list));
    this.waypoints.set(saved.waypoints.map((p) => ({ key: this.nextKey++, place: this.resolvePlace(fromSaved(p), list) })));
    this.clearResult();
    void this.api
      .useSavedRoute(saved.id)
      .then(() => this.savedVersion.update((v) => v + 1))
      .catch(() => undefined);
    await this.plan();
  }

  // ---------- Display helpers

  /** "Fastest route" or "Alternative n" (the server lists the routes quickest first, so alternatives are numbered in list order). */
  protected routeTitle(r: PlannedRoute): { key: string; n: number } {
    if (r.id === this.fastestId()) return { key: 'PLANNER.FASTEST', n: 0 };
    const others = (this.result()?.routes ?? []).filter((x) => x.id !== this.fastestId());
    return { key: 'PLANNER.ALTERNATIVE', n: others.findIndex((x) => x.id === r.id) + 1 };
  }

  protected minutes(seconds: number): number {
    return Math.round(seconds / 60);
  }

  protected round(value: number): number {
    return Math.round(value);
  }

  protected km(meters: number): number {
    return Math.round(meters / 100) / 10;
  }

  protected level(s: TrafficSection): string {
    return trafficLevel(s);
  }

  protected category(s: TrafficSection): string {
    const key = `PLANNER.CATEGORY.${s.simpleCategory}`;
    return this.translate.instant(key) === key ? 'PLANNER.CATEGORY.OTHER' : key;
  }

  /** Arrival as a time, or with the date when it is not on the departure day (IST). */
  protected arrivalStyle(r: PlannedRoute): 'time' | 'datetime' {
    const day = (iso: string) => new Date(new Date(iso).getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);
    return day(r.summary.arrivalTime) === day(r.summary.departureTime) ? 'time' : 'datetime';
  }
}
