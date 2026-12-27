import { env } from '../config/env';
import { CITY_COORDS } from '../data/places';
import { SUPPORTED_LANGUAGES, cityName } from '../i18n';
import { Route } from '../models/Route';
import { AppError } from '../utils/AppError';
import { MAX_ROUTE_POINTS, Point, bbox, distanceM, inIndia, simplify } from './planner.geo';
import { Congestion, congestionLevel } from './planner.rules';

/**
 * Route planner providers (R3). TomTom (Search, Routing with live traffic, Map Display tiles) is used when a working
 * key is configured; the key never leaves the server. Without it, or when TomTom refuses the key (401/403), times out
 * or fails, search falls back to the app's own cities and stops and routing to the public OSRM router (no traffic).
 * Nothing here logs request URLs, so the key cannot end up in a log line.
 */

export type FallbackReason = 'no_key' | 'auth' | 'timeout' | 'unreachable' | 'rate_limited' | 'bad_request';

export class ProviderError extends Error {
  constructor(readonly reason: FallbackReason) {
    super(`provider unavailable: ${reason}`);
  }
}

/** After TomTom refuses the key, skip it for this long instead of failing every request. */
const AUTH_RETRY_MS = 5 * 60 * 1000;
/** A failed reachability check is remembered for this long (status endpoint). */
const PROBE_RETRY_MS = 60 * 1000;
const OK_TTL_MS = 5 * 60 * 1000;

const MAX_TILE_BYTES = 512 * 1024;
const state = { authDownUntil: 0, lastOkAt: 0, lastRoutingOkAt: 0, probeFailedUntil: 0, probeReason: 'unreachable' as FallbackReason };
let probing: Promise<void> | null = null;

const hasKey = () => !!env.planner.tomtomKey;
const tomtomUsable = () => hasKey() && state.authDownUntil <= Date.now();

async function tomtomGet(path: string, params: Record<string, string | number | boolean | undefined>, as: 'json' | 'buffer') {
  if (!hasKey()) throw new ProviderError('no_key');
  if (state.authDownUntil > Date.now()) throw new ProviderError('auth');
  const url = new URL(env.planner.tomtomBaseUrl + path);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));
  url.searchParams.set('key', env.planner.tomtomKey);
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(env.planner.timeoutMs) });
  } catch (err) {
    throw new ProviderError((err as Error).name === 'TimeoutError' ? 'timeout' : 'unreachable');
  }
  if (res.status === 401 || res.status === 403) {
    state.authDownUntil = Date.now() + AUTH_RETRY_MS;
    void res.body?.cancel();
    throw new ProviderError('auth');
  }
  if (!res.ok) {
    if (res.status === 400 && as === 'json') {
      const errBody = (await res.json().catch(() => null)) as { detailedError?: { code?: string }; error?: { description?: string } } | null;
      const code = errBody?.detailedError?.code ?? '';
      const desc = errBody?.error?.description ?? '';
      if (code === 'NO_ROUTE_FOUND' || code === 'MAP_MATCHING_FAILURE' || /NO_ROUTE_FOUND/i.test(desc)) {
        throw new AppError(404, 'PLANNER_NO_ROUTE', 'No road route was found between these places');
      }
      throw new ProviderError('bad_request');
    }
    void res.body?.cancel();
    throw new ProviderError(res.status === 429 ? 'rate_limited' : res.status === 400 ? 'bad_request' : 'unreachable');
  }
  try {
    if (as === 'buffer') {
      const ct = (res.headers.get('content-type') ?? '').toLowerCase();
      if (!ct.startsWith('image/')) {
        void res.body?.cancel();
        throw new ProviderError('unreachable');
      }
      const len = Number(res.headers.get('content-length') ?? 0);
      if (len > MAX_TILE_BYTES) {
        void res.body?.cancel();
        throw new ProviderError('unreachable');
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.byteLength === 0 || buf.byteLength > MAX_TILE_BYTES) throw new ProviderError('unreachable');
      state.lastOkAt = Date.now();
      return buf;
    }
    const body = await res.json();
    state.lastOkAt = Date.now();
    return body;
  } catch (err) {
    if (err instanceof ProviderError) throw err;
    throw new ProviderError((err as Error).name === 'TimeoutError' ? 'timeout' : 'unreachable');
  }
}

function warn(what: string, reason: FallbackReason) {
  console.warn(`[planner] TomTom ${what} unavailable (${reason}); using the fallback`);
}

// ---------- Status

export interface PlannerStatus {
  provider: 'tomtom' | 'osrm';
  liveTraffic: boolean;
  tiles: 'tomtom' | 'osm';
  /** How often the web app refreshes an open plan (live traffic only). */
  refreshMs: number;
  reason?: FallbackReason;
}

/** Which provider the planner will use right now (checks TomTom once with a tiny search when unsure). */
export async function plannerStatus(): Promise<PlannerStatus> {
  const fallback = (reason: FallbackReason): PlannerStatus => ({ provider: 'osrm', liveTraffic: false, tiles: 'osm', refreshMs: env.planner.refreshMs, reason });
  if (!hasKey()) return fallback('no_key');
  if (state.authDownUntil > Date.now()) return fallback('auth');
  if (Date.now() - state.lastOkAt > OK_TTL_MS) {
    if (state.probeFailedUntil > Date.now()) return fallback(state.probeReason);
    probing ??= tomtomGet('/search/2/search/Mumbai.json', { limit: 1, countrySet: 'IN' }, 'json')
      .then(() => undefined)
      .catch((err) => {
        if (err instanceof ProviderError && err.reason !== 'auth') {
          state.probeFailedUntil = Date.now() + PROBE_RETRY_MS;
          state.probeReason = err.reason;
        }
      })
      .finally(() => (probing = null));
    await probing;
    if (state.authDownUntil > Date.now()) return fallback('auth');
    if (Date.now() - state.lastOkAt > OK_TTL_MS) return fallback(state.probeReason);
  }
  return { provider: 'tomtom', liveTraffic: true, tiles: 'tomtom', refreshMs: env.planner.refreshMs };
}

// ---------- Search

export interface Place {
  id: string;
  label: string;
  address: string;
  lat: number;
  lon: number;
  type: 'city' | 'stop' | 'poi' | 'street' | 'address';
}

const SEARCH_TTL_MS = 10 * 60 * 1000;
const searchCache = new Map<string, { at: number; results: Place[] }>();
/**
 * TomTom labels are asked for in English: it refuses hi-IN and offers none of the other app languages. Cities typed in an
 * Indian script are found by the app's own search instead, which knows their translated names.
 */
const TOMTOM_LANGUAGE = 'en-GB';

interface TomtomResult {
  id: string;
  type: string;
  poi?: { name?: string };
  address?: Record<string, string | undefined>;
  position?: { lat: number; lon: number };
}

function fromTomtom(r: TomtomResult): Place | null {
  if (!r.position || !inIndia(r.position)) return null;
  const a = r.address ?? {};
  const label =
    r.poi?.name ??
    (r.type === 'Geography'
      ? (a.municipality ?? a.countrySecondarySubdivision ?? a.countrySubdivision ?? a.freeformAddress)
      : a.streetName
        ? [a.streetNumber, a.streetName].filter(Boolean).join(' ')
        : a.freeformAddress);
  const type: Place['type'] = r.type === 'POI' ? 'poi' : r.type === 'Geography' ? 'city' : r.type === 'Street' || r.type === 'Cross Street' ? 'street' : 'address';
  return { id: `tt:${r.id}`, label: label ?? a.freeformAddress ?? '', address: a.freeformAddress ?? '', lat: r.position.lat, lon: r.position.lon, type };
}

const DUPLICATE_PLACE_M = 2_000;

/** Drops duplicate place suggestions sharing the same label within ~2 km of an earlier result. */
export function dedupePlaces(places: Place[]): Place[] {
  const out: Place[] = [];
  for (const p of places) {
    const label = p.label.trim().toLowerCase();
    if (out.some((e) => e.label.trim().toLowerCase() === label && distanceM(e, p) <= DUPLICATE_PLACE_M)) continue;
    out.push(p);
  }
  return out;
}

async function tomtomSearch(q: string, near: Point | null): Promise<Place[]> {
  const params = { typeahead: true, limit: 8, countrySet: 'IN', view: 'IN', language: TOMTOM_LANGUAGE, ...(near && { lat: near.lat, lon: near.lon }) };
  const data = (await tomtomGet(`/search/2/search/${encodeURIComponent(q)}.json`, params, 'json')) as { results?: TomtomResult[] };
  return dedupePlaces((data.results ?? []).map(fromTomtom).filter((p): p is Place => !!p));
}

type LocalPlace = { id: string; name: string; city: string; lat: number; lon: number; type: 'city' | 'stop' };
let localPlaces: { at: number; list: LocalPlace[] } | null = null;

/** MyBus cities and the stops of its routes that have coordinates (no external geocoder). */
async function mybusPlaces(): Promise<LocalPlace[]> {
  if (localPlaces && Date.now() - localPlaces.at < 5 * 60 * 1000) return localPlaces.list;
  const routes = await Route.find().select('from to stops').lean();
  const cities = [...new Set(routes.flatMap((r) => [r.from, r.to]))].filter((c) => CITY_COORDS[c]);
  const list: LocalPlace[] = cities.map((c) => ({ id: `city:${c}`, name: c, city: c, lat: CITY_COORDS[c][0], lon: CITY_COORDS[c][1], type: 'city' }));
  const seen = new Set<string>();
  for (const r of routes) {
    for (const s of r.stops) {
      if (typeof s.lat !== 'number' || typeof s.lon !== 'number' || seen.has(s.name)) continue;
      seen.add(s.name);
      const [base, city] = s.name.split(',').map((v) => v.trim());
      list.push({ id: `stop:${s.name}`, name: base, city: city ?? '', lat: s.lat, lon: s.lon, type: 'stop' });
    }
  }
  localPlaces = { at: Date.now(), list };
  return list;
}

const fold = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Extra spellings / non-MyBus major Indian cities so Indian-script searches (e.g. "কলকাতা", "মুম্বাই") always find a match. */
const EXTRA_CITY_ALIASES: Record<string, string[]> = {
  Mumbai: ['মুম্বাই', 'बम्बई'],
  Bengaluru: ['Bangalore', 'बैंगलोर', 'बेंगलोर', 'बंगलौर', 'బెంగళూరు'],
  Delhi: ['New Delhi', 'नई दिल्ली', 'নয়াদিল্লি'],
};
const EXTRA_PLANNER_CITIES: { name: string; lat: number; lon: number; labels: Record<string, string>; aliases: string[] }[] = [
  {
    name: 'Kolkata',
    lat: 22.5726,
    lon: 88.3639,
    labels: { en: 'Kolkata', hi: 'कोलकाता', mr: 'कोलकाता', bn: 'কলকাতা', te: 'కోల్‌కతా' },
    aliases: ['Calcutta', 'कोलकता'],
  },
];

/** A city's name in every app language, so "কলকাতা" or "मुंबई" finds it whatever language the page is in. */
const allNames = (city: string) => [...new Set([...SUPPORTED_LANGUAGES.map((l) => cityName(l, city)), ...(EXTRA_CITY_ALIASES[city] ?? [])])];

/** Localizes a TomTom city hit that matches a MyBus city so it displays in the user's language and follows language switches. */
function localizeTomtomPlace(p: Place, lang: string): Place {
  if (p.type !== 'city') return p;
  const label = p.label.trim().toLowerCase();
  for (const [city, [lat, lon]] of Object.entries(CITY_COORDS)) {
    const names = [city.toLowerCase(), ...(EXTRA_CITY_ALIASES[city] ?? []).map((a) => a.toLowerCase())];
    if (names.includes(label) && distanceM(p, { lat, lon }) <= 25_000) {
      return { ...p, id: `city:${city}`, label: cityName(lang, city) };
    }
  }
  return p;
}

async function localSearch(q: string, near: Point | null, lang: string): Promise<Place[]> {
  const query = fold(q.trim());
  const scored: { place: Place; score: number; dist: number }[] = [];
  for (const p of await mybusPlaces()) {
    const label = p.type === 'city' ? cityName(lang, p.name) : p.name;
    const names = [p.name, ...(p.type === 'city' ? allNames(p.name) : [`${p.name} ${p.city}`, ...(p.city ? allNames(p.city) : [])])].map(fold);
    const score = names.some((n) => n.startsWith(query)) ? 0 : names.some((n) => n.split(/[\s,]+/).some((w) => w.startsWith(query))) ? 1 : names.some((n) => n.includes(query)) ? 2 : -1;
    if (score < 0) continue;
    const address = p.type === 'stop' && p.city ? `${p.name}, ${cityName(lang, p.city)}` : label;
    scored.push({ place: { id: p.id, label, address, lat: p.lat, lon: p.lon, type: p.type }, score, dist: near ? distanceM(near, p) : 0 });
  }
  for (const c of EXTRA_PLANNER_CITIES) {
    const names = [c.name, ...Object.values(c.labels), ...c.aliases].map(fold);
    const score = names.some((n) => n.startsWith(query)) ? 0 : names.some((n) => n.includes(query)) ? 2 : -1;
    if (score < 0) continue;
    const label = c.labels[lang] ?? c.name;
    scored.push({ place: { id: `extra:${c.name}`, label, address: label, lat: c.lat, lon: c.lon, type: 'city' }, score, dist: near ? distanceM(near, c) : 0 });
  }
  return scored
    .sort((a, b) => a.score - b.score || (a.place.type === 'city' ? 0 : 1) - (b.place.type === 'city' ? 0 : 1) || a.dist - b.dist || a.place.label.localeCompare(b.place.label))
    .slice(0, 8)
    .map((s) => s.place);
}

/**
 * Typeahead search: TomTom when available (cached 10 min), with MyBus cities localized to the user's language.
 * The app's own places are used when TomTom is not available or finds nothing (e.g. a city typed in Bengali or Devanagari script).
 */
export async function searchPlaces(q: string, near: Point | null, lang: string): Promise<{ results: Place[]; provider: 'tomtom' | 'mybus' }> {
  if (tomtomUsable()) {
    const key = `${q.trim().toLowerCase()}|${near ? `${near.lat.toFixed(2)},${near.lon.toFixed(2)}` : ''}`;
    const hit = searchCache.get(key);
    let results = hit && Date.now() - hit.at < SEARCH_TTL_MS ? hit.results : null;
    if (!results) {
      try {
        results = await tomtomSearch(q.trim(), near);
        if (searchCache.size > 500) searchCache.delete(searchCache.keys().next().value!);
        searchCache.set(key, { at: Date.now(), results });
      } catch (err) {
        if (!(err instanceof ProviderError)) throw err;
        warn('search', err.reason);
      }
    }
    if (results?.length) return { results: results.map((p) => localizeTomtomPlace(p, lang)), provider: 'tomtom' };
  }
  return { results: await localSearch(q, near, lang), provider: 'mybus' };
}

export async function cityPlaces() {
  const list = await mybusPlaces();
  return list.filter((p) => p.type === 'city').map((p) => ({ name: p.name, lat: p.lat, lon: p.lon }));
}

// ---------- Routing

export interface TrafficSection {
  startIndex: number;
  endIndex: number;
  delayS: number;
  /** TomTom magnitudeOfDelay: 0 unknown, 1 minor, 2 moderate, 3 major, 4 undefined (e.g. road closure). */
  magnitude: number;
  simpleCategory: string;
  effectiveSpeedKmh: number | null;
}

export interface PlannedRoute {
  id: string;
  kind: 'fastest' | 'alternative';
  summary: {
    distanceM: number;
    travelTimeS: number;
    noTrafficTimeS: number;
    historicTrafficTimeS: number | null;
    liveIncidentsTimeS: number | null;
    /** Travel time minus free-flow time: all slow traffic, not only the incidents TomTom gives a delay for. */
    trafficDelayS: number;
    trafficLengthM: number;
    departureTime: string;
    arrivalTime: string;
    /** Live traffic only (null without): congestion label, share of the route in traffic (%) and traffic incidents. */
    congestion: Congestion | null;
    congestedPct: number | null;
    incidents: number | null;
  };
  points: [number, number][];
  bbox: [[number, number], [number, number]];
  legs: { distanceM: number; travelTimeS: number; trafficDelayS: number; startIndex: number }[];
  trafficSections: TrafficSection[];
}

export interface PlanInput {
  start: Point;
  end: Point;
  waypoints: Point[];
  departAt?: Date;
  /** Skip the short route cache (used by the user's manual "Refresh now" button). */
  fresh?: boolean;
}

export interface PlanResult {
  routes: PlannedRoute[];
  provider: 'tomtom' | 'osrm';
  liveTraffic: boolean;
  fallbackReason?: FallbackReason;
  /** When the provider computed these routes (answers are shared for a few seconds between identical requests). */
  fetchedAt: string;
}

interface TomtomRoute {
  summary: Record<string, number | string | undefined>;
  legs: { summary: Record<string, number | undefined>; points: { latitude: number; longitude: number }[] }[];
  sections?: {
    sectionType: string;
    startPointIndex: number;
    endPointIndex: number;
    simpleCategory?: string;
    effectiveSpeedInKmh?: number;
    delayInSeconds?: number;
    magnitudeOfDelay?: number;
  }[];
}

const n = (v: unknown, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/**
 * Travel time, free-flow time and traffic delay of a TomTom route or leg. TomTom's trafficDelayInSeconds counts only
 * traffic incidents, which leaves out ordinary slow traffic (and the typical traffic of a later departure), so the delay
 * is the travel time minus the free-flow time instead, never below zero.
 */
function timing(s: Record<string, number | string | undefined>): { travel: number; noTraffic: number; delay: number } {
  const travel = n(s.travelTimeInSeconds);
  const noTraffic = n(s.noTrafficTravelTimeInSeconds, travel - n(s.trafficDelayInSeconds));
  return { travel, noTraffic, delay: Math.max(0, travel - noTraffic) };
}

function normaliseTomtom(r: TomtomRoute, i: number, departAt?: Date): PlannedRoute {
  if (!r || typeof r !== 'object' || !r.summary || !Array.isArray(r.legs) || !r.legs.length) {
    throw new ProviderError('unreachable');
  }
  const raw: [number, number][] = [];
  const legStarts: number[] = [];
  for (const leg of r.legs) {
    if (!leg || !leg.summary || !Array.isArray(leg.points) || !leg.points.length) throw new ProviderError('unreachable');
    legStarts.push(raw.length);
    for (const p of leg.points) {
      if (!p || !Number.isFinite(p.latitude) || !Number.isFinite(p.longitude)) throw new ProviderError('unreachable');
      raw.push([p.latitude, p.longitude]);
    }
  }
  if (!raw.length) throw new ProviderError('unreachable');
  const sections = (Array.isArray(r.sections) ? r.sections : []).filter(
    (s) => s && s.sectionType === 'TRAFFIC' && Number.isInteger(s.startPointIndex) && Number.isInteger(s.endPointIndex),
  );
  const clampRaw = (idx: number) => Math.max(0, Math.min(raw.length - 1, idx));
  const keep = new Set([...legStarts, ...legStarts.map((s) => s - 1), ...sections.flatMap((s) => [clampRaw(s.startPointIndex), clampRaw(s.endPointIndex)])]);
  const { points, index } = simplify(raw, keep, MAX_ROUTE_POINTS);
  const s = r.summary;
  const trafficSections = sections.map((sec) => {
    const si = index(clampRaw(sec.startPointIndex));
    const ei = Math.max(si, index(clampRaw(sec.endPointIndex)));
    return {
      startIndex: si,
      endIndex: ei,
      delayS: n(sec.delayInSeconds),
      magnitude: Math.max(0, Math.min(4, n(sec.magnitudeOfDelay))),
      simpleCategory: sec.simpleCategory ?? 'OTHER',
      effectiveSpeedKmh: typeof sec.effectiveSpeedInKmh === 'number' ? sec.effectiveSpeedInKmh : null,
    };
  });
  const { travel, noTraffic, delay } = timing(s);
  const depDate = departAt ?? new Date();
  return {
    id: `tomtom-${i}`,
    kind: 'alternative', // set once the routes are ordered (byTravelTime)
    summary: {
      distanceM: n(s.lengthInMeters),
      travelTimeS: travel,
      noTrafficTimeS: noTraffic,
      historicTrafficTimeS: typeof s.historicTrafficTravelTimeInSeconds === 'number' ? s.historicTrafficTravelTimeInSeconds : null,
      liveIncidentsTimeS: typeof s.liveTrafficIncidentsTravelTimeInSeconds === 'number' ? s.liveTrafficIncidentsTravelTimeInSeconds : null,
      trafficDelayS: delay,
      trafficLengthM: n(s.trafficLengthInMeters),
      departureTime: String(s.departureTime ?? depDate.toISOString()),
      arrivalTime: String(s.arrivalTime ?? new Date(depDate.getTime() + travel * 1000).toISOString()),
      congestion: congestionLevel(delay, noTraffic, trafficSections),
      congestedPct: n(s.lengthInMeters) > 0 ? Math.round((n(s.trafficLengthInMeters) / n(s.lengthInMeters)) * 1000) / 10 : 0,
      incidents: trafficSections.length,
    },
    points,
    bbox: bbox(points),
    legs: r.legs.map((leg, li) => ({
      distanceM: n(leg.summary.lengthInMeters),
      travelTimeS: n(leg.summary.travelTimeInSeconds),
      trafficDelayS: timing(leg.summary).delay,
      startIndex: index(legStarts[li]),
    })),
    trafficSections,
  };
}

async function tomtomRoutes(input: PlanInput): Promise<PlannedRoute[]> {
  const locations = [input.start, ...input.waypoints, input.end].map((p) => `${p.lat},${p.lon}`).join(':');
  const params = (maxAlternatives: number) => ({
    traffic: true,
    travelMode: 'bus',
    routeType: 'fastest',
    maxAlternatives,
    computeTravelTimeFor: 'all',
    sectionType: 'traffic',
    routeRepresentation: 'polyline',
    ...(input.departAt && { departAt: input.departAt.toISOString() }),
  });
  const path = `/routing/1/calculateRoute/${locations}/json`;
  let data: { routes?: TomtomRoute[] };
  try {
    data = await tomtomGet(path, params(2), 'json');
  } catch (err) {
    // If alternatives are refused for this request (e.g. with waypoints), still give the main route with traffic.
    if (err instanceof ProviderError && err.reason === 'bad_request') data = await tomtomGet(path, params(0), 'json');
    else throw err;
  }
  if (!Array.isArray(data?.routes) || !data.routes.length) throw new ProviderError('unreachable');
  const routes = data.routes.slice(0, 3).map((r, i) => normaliseTomtom(r, i, input.departAt));
  state.lastRoutingOkAt = Date.now();
  return routes;
}

interface OsrmRoute {
  distance: number;
  duration: number;
  geometry: { coordinates: [number, number][] };
  legs: { distance: number; duration: number }[];
}

interface OsrmWaypoint {
  location?: [number, number];
  distance?: number;
}

/** Reject OSRM routes whose requested points were snapped farther than this onto a distant road network. */
export const MAX_OSRM_SNAP_M = 5_000;

async function osrmRoutes(input: PlanInput): Promise<PlannedRoute[]> {
  const all = [input.start, ...input.waypoints, input.end];
  const coords = all.map((p) => `${p.lon},${p.lat}`).join(';');
  // OSRM only offers alternatives for plain A → B requests.
  const url = `${env.planner.osrmBaseUrl}/route/v1/driving/${coords}?overview=full&geometries=geojson&steps=false&alternatives=${input.waypoints.length ? 'false' : '2'}`;
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(env.planner.timeoutMs), headers: { 'User-Agent': 'MyBus route planner' } });
  } catch (err) {
    throw new ProviderError((err as Error).name === 'TimeoutError' ? 'timeout' : 'unreachable');
  }
  const data = (await res.json().catch(() => null)) as { code?: string; routes?: OsrmRoute[]; waypoints?: OsrmWaypoint[] } | null;
  if (data?.code === 'NoRoute' || data?.code === 'NoSegment') throw new AppError(404, 'PLANNER_NO_ROUTE', 'No road route was found between these places');
  if (!res.ok || data?.code !== 'Ok' || !data.routes?.length) throw new ProviderError('unreachable');
  if (data.waypoints?.length === all.length) {
    const snappedTooFar = data.waypoints.some((w, i) => {
      const dist =
        typeof w.distance === 'number' && Number.isFinite(w.distance)
          ? w.distance
          : w.location
            ? distanceM(all[i], { lat: w.location[1], lon: w.location[0] })
            : 0;
      return dist > MAX_OSRM_SNAP_M;
    });
    if (snappedTooFar) throw new AppError(404, 'PLANNER_NO_ROUTE', 'No road route was found between these places');
  }
  const departure = input.departAt ?? new Date();
  return data.routes.slice(0, 3).map((r, i) => {
    if (!r || !Number.isFinite(r.distance) || !Number.isFinite(r.duration) || !Array.isArray(r.geometry?.coordinates) || !r.geometry.coordinates.length) {
      throw new ProviderError('unreachable');
    }
    const raw = r.geometry.coordinates
      .filter((c): c is [number, number] => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]))
      .map(([lon, lat]) => [lat, lon] as [number, number]);
    if (!raw.length) throw new ProviderError('unreachable');
    const first = raw[0];
    const last = raw[raw.length - 1];
    if (
      first &&
      last &&
      (distanceM(input.start, { lat: first[0], lon: first[1] }) > MAX_OSRM_SNAP_M || distanceM(input.end, { lat: last[0], lon: last[1] }) > MAX_OSRM_SNAP_M)
    ) {
      throw new AppError(404, 'PLANNER_NO_ROUTE', 'No road route was found between these places');
    }
    // Leg boundaries: monotonic nearest point starting from the previous leg index (handles looping routes).
    let prevIdx = 0;
    const legStarts = [0, ...input.waypoints.map((w) => (prevIdx = nearestIndex(raw, w, prevIdx)))];
    const { points, index } = simplify(raw, new Set(legStarts), MAX_ROUTE_POINTS);
    const legs = Array.isArray(r.legs) ? r.legs : [];
    return {
      id: `osrm-${i}`,
      kind: 'alternative', // set once the routes are ordered (byTravelTime)
      summary: {
        distanceM: Math.round(r.distance),
        travelTimeS: Math.round(r.duration),
        noTrafficTimeS: Math.round(r.duration),
        historicTrafficTimeS: null,
        liveIncidentsTimeS: null,
        trafficDelayS: 0,
        trafficLengthM: 0,
        departureTime: departure.toISOString(),
        arrivalTime: new Date(departure.getTime() + r.duration * 1000).toISOString(),
        congestion: null,
        congestedPct: null,
        incidents: null,
      },
      points,
      bbox: bbox(points),
      legs: legs.map((leg, li) => ({ distanceM: Math.round(n(leg?.distance)), travelTimeS: Math.round(n(leg?.duration)), trafficDelayS: 0, startIndex: index(legStarts[li] ?? 0) })),
      trafficSections: [],
    } satisfies PlannedRoute;
  });
}

function nearestIndex(points: [number, number][], p: Point, fromIndex = 0): number {
  let best = fromIndex;
  let bestD = Infinity;
  for (let i = fromIndex; i < points.length; i++) {
    const [lat, lon] = points[i];
    const d = (lat - p.lat) ** 2 + (lon - p.lon) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/** Quickest first, so "Fastest route" heads the list and the alternatives are numbered after it (providers don't sort them). */
function byTravelTime(routes: PlannedRoute[]): PlannedRoute[] {
  return [...routes].sort((a, b) => a.summary.travelTimeS - b.summary.travelTimeS).map((r, i) => ({ ...r, kind: i === 0 ? 'fastest' : 'alternative' }));
}

const routeCache = new Map<string, { at: number; result: PlanResult }>();
const osrmCache = new Map<string, { at: number; result: PlanResult }>();
const routeKey = (input: PlanInput) =>
  [input.start, ...input.waypoints, input.end].map((p) => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`).join(';') + `|${input.departAt?.toISOString() ?? 'now'}`;

/**
 * Suggested routes with live traffic from TomTom, or OSRM routes without traffic when TomTom is not available.
 * Identical requests within PLANNER_ROUTE_CACHE_MS share one provider answer.
 */
export async function planRoutes(input: PlanInput): Promise<PlanResult> {
  const key = routeKey(input);
  const hit = input.fresh ? undefined : routeCache.get(key);
  if (hit && Date.now() - hit.at < env.planner.routeCacheMs) return hit.result;
  let reason: FallbackReason;
  try {
    const result: PlanResult = { routes: byTravelTime(await tomtomRoutes(input)), provider: 'tomtom', liveTraffic: true, fetchedAt: new Date().toISOString() };
    if (env.planner.routeCacheMs > 0) {
      if (routeCache.size > 200) routeCache.delete(routeCache.keys().next().value!);
      routeCache.set(key, { at: Date.now(), result });
    }
    return result;
  } catch (err) {
    if (!(err instanceof ProviderError)) throw err;
    reason = err.reason;
    if (reason !== 'no_key') warn('routing', reason);
  }
  const osrmHit = input.fresh ? undefined : osrmCache.get(key);
  if (osrmHit && Date.now() - osrmHit.at < env.planner.routeCacheMs) return { ...osrmHit.result, fallbackReason: reason };
  try {
    const result: PlanResult = { routes: byTravelTime(await osrmRoutes(input)), provider: 'osrm', liveTraffic: false, fallbackReason: reason, fetchedAt: new Date().toISOString() };
    if (env.planner.routeCacheMs > 0) {
      if (osrmCache.size > 200) osrmCache.delete(osrmCache.keys().next().value!);
      osrmCache.set(key, { at: Date.now(), result });
    }
    return result;
  } catch (err) {
    if (err instanceof ProviderError) {
      console.warn(`[planner] OSRM routing unavailable (${err.reason})`);
      throw new AppError(503, 'PLANNER_UNAVAILABLE', 'Route planning is not available right now');
    }
    throw err;
  }
}

// ---------- Map tiles

const TILE_TTL_MS = 60 * 60 * 1000;
const tileCache = new Map<string, { at: number; png: Buffer }>();

/** A TomTom raster tile (basic main or night style, India view), cached in memory for an hour. */
export async function mapTile(style: 'main' | 'night', z: number, x: number, y: number): Promise<Buffer> {
  const key = `${style}/${z}/${x}/${y}`;
  const hit = tileCache.get(key);
  if (hit && Date.now() - hit.at < TILE_TTL_MS) return hit.png;
  const png = (await tomtomGet(`/map/1/tile/basic/${style}/${z}/${x}/${y}.png`, { tileSize: 256, view: 'IN' }, 'buffer')) as Buffer;
  if (tileCache.size >= 400) tileCache.delete(tileCache.keys().next().value!);
  tileCache.set(key, { at: Date.now(), png });
  return png;
}

// ---------- Traffic flow tiles

export const TRAFFIC_STYLES = ['relative0', 'relative0-dark', 'absolute'] as const;
const TRAFFIC_TILE_TTL_MS = 60 * 1000;
const trafficTileCache = new Map<string, { at: number; png: Buffer }>();

/** A TomTom Traffic Flow raster tile (transparent overlay), cached for one minute because traffic changes. */
export async function trafficTile(style: (typeof TRAFFIC_STYLES)[number], z: number, x: number, y: number): Promise<Buffer> {
  const key = `${style}/${z}/${x}/${y}`;
  const hit = trafficTileCache.get(key);
  if (hit && Date.now() - hit.at < TRAFFIC_TILE_TTL_MS) return hit.png;
  const png = (await tomtomGet(`/traffic/map/4/tile/flow/${style}/${z}/${x}/${y}.png`, { tileSize: 256 }, 'buffer')) as Buffer;
  if (trafficTileCache.size >= 400) trafficTileCache.delete(trafficTileCache.keys().next().value!);
  trafficTileCache.set(key, { at: Date.now(), png });
  return png;
}
