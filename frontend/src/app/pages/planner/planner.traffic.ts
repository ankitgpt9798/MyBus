import { PlannedRoute, TrafficSection } from '../../core/models';

/** Traffic levels drawn on the selected route (legend order). */
export const TRAFFIC_LEVELS = ['free', 'slow', 'queuing', 'stationary', 'closed', 'roadworks'] as const;
export type TrafficLevel = (typeof TRAFFIC_LEVELS)[number];

/** Route line colours: free-flowing parts keep the route colour; congested sections are drawn over it. */
export const TRAFFIC_COLORS: Record<TrafficLevel, string> = {
  free: '#1c6dd0',
  slow: '#f2b705',
  queuing: '#f76707',
  stationary: '#d6336c',
  closed: '#868e96',
  roadworks: '#5c7080',
};

/**
 * Level of a traffic section: road closures are "closed"; road works without a delay get a neutral "roadworks" style;
 * otherwise TomTom's magnitude of delay (1 minor → slow, 2 moderate → queuing, 3 major → stationary), with unknown
 * magnitudes (0, 4) judged by effective speed.
 */
export function trafficLevel(s: TrafficSection): Exclude<TrafficLevel, 'free'> {
  if (s.simpleCategory === 'ROAD_CLOSURE') return 'closed';
  if (s.simpleCategory === 'ROAD_WORK' && Math.round(s.delayS / 60) < 1) return 'roadworks';
  if (s.magnitude === 3) return 'stationary';
  if (s.magnitude === 2) return 'queuing';
  if (s.magnitude === 1) return 'slow';
  const v = s.effectiveSpeedKmh;
  return v !== null && v <= 10 ? 'stationary' : v !== null && v <= 30 ? 'queuing' : 'slow';
}

/** A faster route is suggested when it saves at least 5 minutes or 10 % (and at least 1 minute) of the selected route's travel time. */
export const SUGGEST_RULE = { minSavingS: 5 * 60, minSavingRatio: 0.1, minRatioSavingS: 60 } as const;

/**
 * Why the selected route comes first: it is the quickest with traffic, while another route would be quicker on free-flowing
 * roads. Returns that other route and the time the selected one saves over it with traffic (at least a minute), or null.
 */
export function trafficPick(routes: PlannedRoute[], selectedId: string | null): { route: PlannedRoute; savingS: number } | null {
  const selected = routes.find((r) => r.id === selectedId);
  if (!selected || routes.length < 2) return null;
  const quickest = routes.reduce((a, b) => (b.summary.travelTimeS < a.summary.travelTimeS ? b : a));
  const freeFlow = routes.reduce((a, b) => (b.summary.noTrafficTimeS < a.summary.noTrafficTimeS ? b : a));
  const saving = freeFlow.summary.travelTimeS - selected.summary.travelTimeS;
  return quickest.id === selected.id && freeFlow.id !== selected.id && saving >= SUGGEST_RULE.minRatioSavingS ? { route: freeFlow, savingS: saving } : null;
}

/** The fastest alternative with less traffic delay than the selected route when traffic makes it clearly faster, or null. */
export function fasterAlternative(routes: PlannedRoute[], selectedId: string | null): { route: PlannedRoute; savingS: number } | null {
  const selected = routes.find((r) => r.id === selectedId);
  if (!selected) return null;
  // Consider every faster route that loses less time to traffic (not only the single fastest overall).
  const candidates = routes.filter(
    (r) => r.id !== selected.id && r.summary.travelTimeS < selected.summary.travelTimeS && r.summary.trafficDelayS < selected.summary.trafficDelayS,
  );
  if (!candidates.length) return null;
  const best = candidates.reduce((a, b) => (b.summary.travelTimeS < a.summary.travelTimeS ? b : a));
  const saving = selected.summary.travelTimeS - best.summary.travelTimeS;
  return saving >= SUGGEST_RULE.minSavingS || (saving >= SUGGEST_RULE.minRatioSavingS && saving / selected.summary.travelTimeS >= SUGGEST_RULE.minSavingRatio)
    ? { route: best, savingS: saving }
    : null;
}

/** A change in travel time of the selected route worth telling the user about after a refresh. */
export const CHANGE_THRESHOLD_S = 3 * 60;
/** Live updates stop after this long without any interaction on the page. */
export const IDLE_STOP_MS = 60 * 60 * 1000;
/** Used when the server does not say how often to refresh. */
export const DEFAULT_REFRESH_MS = 60_000;

const samplePoints = (r: PlannedRoute) => Array.from({ length: 12 }, (_, i) => r.points[Math.floor(((r.points.length - 1) * i) / 11)]);
const routeGap = (a: [number, number][], b: [number, number][]) => a.reduce((sum, p, i) => sum + Math.hypot(p[0] - b[i][0], p[1] - b[i][1]), 0);

/** True when two routes follow essentially the same road (used to remember dismissed suggestions across refreshes). */
export function isSameRoad(a: PlannedRoute, b: PlannedRoute): boolean {
  if (!a.points.length || !b.points.length) return a.id === b.id;
  const distDiff = Math.abs(a.summary.distanceM - b.summary.distanceM);
  const maxDistDiff = Math.max(1000, Math.max(a.summary.distanceM, b.summary.distanceM) * 0.05);
  if (distDiff > maxDistDiff) return false;
  return routeGap(samplePoints(a), samplePoints(b)) / 12 <= 0.03;
}

/** The route in a refreshed answer that is the same road as `prev` (closest geometry, preferring same id on near ties). */
export function matchRoute(prev: PlannedRoute, next: PlannedRoute[]): PlannedRoute | null {
  if (!next.length) return null;
  if (!prev.points.length) return next.find((r) => r.id === prev.id) ?? next[0];
  const validNext = next.filter((r) => r.points.length > 0);
  if (!validNext.length) return next[0];
  const a = samplePoints(prev);
  const gap = (r: PlannedRoute) => routeGap(a, samplePoints(r));
  const closest = validNext.reduce((best, r) => (gap(r) < gap(best) ? r : best));
  const sameId = validNext.find((r) => r.id === prev.id && Math.abs(r.summary.distanceM - prev.summary.distanceM) <= Math.max(500, prev.summary.distanceM * 0.02));
  return sameId && gap(sameId) <= gap(closest) * 1.05 ? sameId : closest;
}
