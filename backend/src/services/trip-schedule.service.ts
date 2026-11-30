import { Types } from 'mongoose';
import { stopCoords } from '../data/places';
import { Bus } from '../models/Bus';
import { Operator } from '../models/Operator';
import { Route } from '../models/Route';
import { Trip } from '../models/Trip';
import {
  BUS_MODELS,
  CITY_CODES,
  CITY_POINTS,
  DAILY_DEPARTURES,
  DailyDeparture,
  FARE_PER_KM,
  LONG_DEPARTURES,
  OPERATORS,
  ROUTE_PAIRS,
  SHORT_DEPARTURES,
} from '../seed/data';
import { DepartureSlot, HOUR_MS, MINUTE_MS, departureSlot, istDateString, istDateTime, istDayRange } from '../utils/time';

/** Every route stays bookable this many IST days ahead (65 days keeps schedules live past January and rolls forward automatically). */
export const TRIP_DAYS_AHEAD = 65;
/** A slot is taken when the route already has a trip leaving within this much of it (seed jitters ±10 min; slots are 45 min apart). */
const SLOT_TOLERANCE_MS = 20 * MINUTE_MS;
const ROUTE_BATCH_SIZE = 10;
const INSERT_CHUNK_SIZE = 1000;

type Rand = () => number;
type RouteLike = { _id: Types.ObjectId; distanceKm: number; durationMinutes: number };
export type BusLike = {
  _id: Types.ObjectId;
  operator: Types.ObjectId;
  type: string;
  ac: boolean;
  seats: { number: string; ladiesOnly?: boolean | null }[];
};
export type SeatDef = { number: string; deck: 'lower' | 'upper'; row: number; col: number; kind: 'seater' | 'sleeper'; ladiesOnly?: boolean };

export const BUS_CATEGORIES: readonly { type: 'seater' | 'sleeper'; ac: boolean }[] = [
  { type: 'sleeper', ac: true },
  { type: 'seater', ac: true },
  { type: 'sleeper', ac: false },
  { type: 'seater', ac: false },
];

// Women-reserved seats: a window pair in the second row on seaters, a lower-deck pair on sleepers.
const LADIES_SEATS = { seater: ['5', '6'], sleeper: ['L5', 'L6'] } as const;
const ALL_SLOTS: readonly DepartureSlot[] = ['night', 'morning', 'afternoon', 'evening'];

export const busCategoryKey = (type: string, ac: boolean) => `${type}:${ac ? 'ac' : 'nonac'}`;

export function busModelForCategory(type: 'seater' | 'sleeper', ac: boolean, variant = 0) {
  const matches = BUS_MODELS.filter((m) => m.type === type && m.ac === ac);
  return matches[variant % matches.length] ?? BUS_MODELS[0];
}

export function buildSeats(type: 'seater' | 'sleeper'): SeatDef[] {
  const seats: SeatDef[] = [];
  if (type === 'seater') {
    // 2+2 layout, 10 rows, aisle at column 2.
    let n = 1;
    for (let row = 0; row < 10; row++) {
      for (const col of [0, 1, 3, 4]) seats.push({ number: String(n++), deck: 'lower', row, col, kind: 'seater' });
    }
  } else {
    // 2+1 sleeper on two decks, 6 rows each: single berth at column 0, aisle at 1, double at 2-3.
    for (const deck of ['lower', 'upper'] as const) {
      let n = 1;
      const prefix = deck === 'lower' ? 'L' : 'U';
      for (let row = 0; row < 6; row++) {
        for (const col of [0, 2, 3]) seats.push({ number: `${prefix}${n++}`, deck, row, col, kind: 'sleeper' });
      }
    }
  }
  const ladies: readonly string[] = LADIES_SEATS[type];
  return seats.map((s) => (ladies.includes(s.number) ? { ...s, ladiesOnly: true } : s));
}

export function buildStops(from: string, to: string, durationMinutes: number, via: string[]) {
  const boarding = CITY_POINTS[from].slice(0, 3).map((name, i) => ({ name: `${name}, ${from}`, type: 'boarding' as const, offsetMinutes: i * 15 }));
  const viaStops = via.map((name, i) => ({
    name,
    type: 'via' as const,
    offsetMinutes: Math.round(((i + 1) * durationMinutes) / (via.length + 1) / 5) * 5,
  }));
  const drops = CITY_POINTS[to].slice(0, 3);
  const dropping = drops.map((name, i) => ({
    name: `${name}, ${to}`,
    type: 'dropping' as const,
    offsetMinutes: durationMinutes - (drops.length - 1 - i) * 15,
  }));
  // Each stop gets its map position (route planner search and quick picks).
  return [...boarding, ...viaStops, ...dropping].map((s) => {
    const at = stopCoords(s.name);
    return at ? { ...s, lat: at[0], lon: at[1] } : s;
  });
}

export const departuresFor = (route: RouteLike) => (route.durationMinutes > 360 ? LONG_DEPARTURES : SHORT_DEPARTURES);

export function fareFor(distanceKm: number, type: 'seater' | 'sleeper', ac: boolean, rand: Rand = Math.random) {
  const base = distanceKm * FARE_PER_KM[type][ac ? 'ac' : 'nonac'] * (0.9 + rand() * 0.25);
  return Math.max(199, Math.round(base / 10) * 10 - 1);
}

/** One trip, built exactly as the seed does (jitter, duration spread, fare, some seats already sold on future trips). */
export function buildTrip(route: RouteLike, bus: BusLike, day: string, [h, m]: [number, number], rand: Rand = Math.random, now = Date.now()) {
  const departureTime = new Date(istDateTime(day, h, m).getTime() + Math.round(rand() * 4 - 2) * 5 * MINUTE_MS);
  const durationMinutes = route.durationMinutes + Math.round((rand() * 40 - 20) / 5) * 5;
  const occupancy = departureTime.getTime() > now ? rand() * 0.55 : 0;
  // Women-reserved seats are left free (there is no passenger record to say who holds them).
  const bookedSeats = bus.seats.filter((s) => !s.ladiesOnly && rand() < occupancy).map((s) => s.number);
  return {
    _id: new Types.ObjectId(),
    route: route._id,
    bus: bus._id,
    operator: bus.operator,
    departureTime,
    arrivalTime: new Date(departureTime.getTime() + durationMinutes * MINUTE_MS),
    fare: fareFor(route.distanceKm, bus.type as 'seater' | 'sleeper', bus.ac, rand),
    status: 'scheduled' as const,
    bookedSeats,
  };
}

/** Groups buses by category and operator so schedules rotate across all operators and cover every bus filter. */
export function indexFleet(buses: BusLike[]) {
  const operatorIds = [...new Set(buses.map((b) => String(b.operator)))].sort();
  const byCatOp = new Map<string, Map<string, BusLike[]>>();
  const byCat = new Map<string, BusLike[]>();
  const byId = new Map<string, BusLike>();
  for (const b of buses) {
    byId.set(String(b._id), b);
    const cat = busCategoryKey(b.type, b.ac);
    const op = String(b.operator);
    let opMap = byCatOp.get(cat);
    if (!opMap) {
      opMap = new Map();
      byCatOp.set(cat, opMap);
    }
    const list = opMap.get(op) ?? [];
    list.push(b);
    opMap.set(op, list);
    const catList = byCat.get(cat) ?? [];
    catList.push(b);
    byCat.set(cat, catList);
  }
  return { operatorIds, byCatOp, byCat, byId, all: buses };
}

export type FleetIndex = ReturnType<typeof indexFleet>;

export function pickFleetBus(fleet: FleetIndex, category: string, opTurn: number, variant = 0): BusLike {
  if (fleet.operatorIds.length) {
    const opId = fleet.operatorIds[opTurn % fleet.operatorIds.length];
    const opBuses = fleet.byCatOp.get(category)?.get(opId);
    if (opBuses?.length) return opBuses[variant % opBuses.length];
  }
  const catBuses = fleet.byCat.get(category);
  if (catBuses?.length) return catBuses[opTurn % catBuses.length];
  return fleet.all[opTurn % fleet.all.length];
}

function slotOfHour(hour: number): DepartureSlot {
  if (hour < 6) return 'night';
  if (hour < 12) return 'morning';
  if (hour < 18) return 'afternoon';
  return 'evening';
}

const DEPARTURES_BY_SLOT: Record<DepartureSlot, readonly DailyDeparture[]> = {
  night: DAILY_DEPARTURES.filter((d) => slotOfHour(d.time[0]) === 'night'),
  morning: DAILY_DEPARTURES.filter((d) => slotOfHour(d.time[0]) === 'morning'),
  afternoon: DAILY_DEPARTURES.filter((d) => slotOfHour(d.time[0]) === 'afternoon'),
  evening: DAILY_DEPARTURES.filter((d) => slotOfHour(d.time[0]) === 'evening'),
};

/**
 * Ensures every city-to-city route pair and every operator's 4 bus categories (AC/Non-AC × Seater/Sleeper) exist.
 * Insert-only and idempotent: never updates or deletes existing operators, buses, routes, users, bookings, or reviews.
 */
export async function ensureCatalogue(opts: { dryRun?: boolean } = {}) {
  const { dryRun = false } = opts;

  // 1. Missing operators
  const existingOps = await Operator.find().select('name').lean();
  const existingOpNames = new Set(existingOps.map((o) => o.name));
  const missingOps = OPERATORS.filter((o) => !existingOpNames.has(o.name));
  if (!dryRun && missingOps.length) await Operator.insertMany(missingOps, { ordered: false });
  const allOps = !dryRun && missingOps.length ? await Operator.find().select('name').sort({ name: 1 }).lean() : [...existingOps].sort((a, b) => a.name.localeCompare(b.name));

  // 2. Missing bus categories per operator (guarantees every operator owns AC/Non-AC Seater and Sleeper buses)
  const existingBuses = await Bus.find().select('operator type ac registrationNumber').lean();
  const usedRegs = new Set(existingBuses.map((b) => b.registrationNumber));
  const opCats = new Map<string, Set<string>>();
  for (const b of existingBuses) {
    const key = String(b.operator);
    const set = opCats.get(key) ?? new Set<string>();
    set.add(busCategoryKey(b.type, b.ac));
    opCats.set(key, set);
  }
  const missingBuses = [];
  for (const [opIdx, op] of allOps.entries()) {
    const have = opCats.get(String(op._id)) ?? new Set<string>();
    for (const [catIdx, cat] of BUS_CATEGORIES.entries()) {
      if (have.has(busCategoryKey(cat.type, cat.ac))) continue;
      const model = busModelForCategory(cat.type, cat.ac, opIdx);
      const seats = buildSeats(model.type);
      const stateCode = String(20 + (opIdx % 70)).padStart(2, '0');
      const series = `${cat.type === 'sleeper' ? 'S' : 'E'}${cat.ac ? 'A' : 'N'}`;
      let seq = 5100 + opIdx * 10 + catIdx;
      let reg = `MH${stateCode}-${series}-${seq}`;
      while (usedRegs.has(reg)) {
        seq++;
        reg = `MH${stateCode}-${series}-${seq}`;
      }
      usedRegs.add(reg);
      missingBuses.push({
        operator: op._id,
        name: model.name,
        registrationNumber: reg,
        type: model.type,
        ac: model.ac,
        amenities: [...model.amenities],
        seats,
        totalSeats: seats.length,
      });
    }
  }
  if (!dryRun && missingBuses.length) await Bus.insertMany(missingBuses, { ordered: false });
  const busesNeeded = missingBuses.length + (dryRun ? missingOps.length * BUS_CATEGORIES.length : 0);

  // 3. Missing directed routes (all 45 city pairs = 90 directed routes)
  const existingRoutes = await Route.find().select('from to code').lean();
  const existingPairs = new Set(existingRoutes.map((r) => `${r.from.toLowerCase()}->${r.to.toLowerCase()}`));
  const existingCodes = new Set(existingRoutes.map((r) => r.code));
  const missingRoutes = [];
  for (const [a, b, km, mins, via] of ROUTE_PAIRS) {
    const dirs: [string, string, string[]][] = [
      [a, b, via],
      [b, a, [...via].reverse()],
    ];
    for (const [from, to, stops] of dirs) {
      const pairKey = `${from.toLowerCase()}->${to.toLowerCase()}`;
      const code = `${CITY_CODES[from]}-${CITY_CODES[to]}`;
      if (existingPairs.has(pairKey) || existingCodes.has(code)) continue;
      existingPairs.add(pairKey);
      existingCodes.add(code);
      missingRoutes.push({
        from,
        to,
        code,
        distanceKm: km,
        durationMinutes: mins,
        stops: buildStops(from, to, mins, stops),
      });
    }
  }
  if (!dryRun && missingRoutes.length) await Route.insertMany(missingRoutes, { ordered: false });

  return {
    operatorsAdded: missingOps.length,
    busesAdded: busesNeeded,
    routesAdded: missingRoutes.length,
    pendingRoutes: dryRun ? missingRoutes : [],
  };
}

/**
 * Ensures the full city-pair catalogue exists and inserts missing trips for every route from now through
 * today + daysAhead (IST). Idempotent and insert-only: skips any slot within ±30 min of an existing trip
 * and prioritises missing bus categories inside each time slot so every search filter stays populated.
 */
export async function ensureTripsAhead(opts: { daysAhead?: number; dryRun?: boolean; now?: number } = {}) {
  const { daysAhead = TRIP_DAYS_AHEAD, dryRun = false, now = Date.now() } = opts;

  // Repair any trips previously bulk-inserted without schema defaults (e.g. missing status/timestamps).
  if (!dryRun) {
    const ts = new Date(now);
    const repaired = await Trip.updateMany(
      { status: { $exists: false } },
      { $set: { status: 'scheduled', createdAt: ts, updatedAt: ts } },
    );
    if (repaired.modifiedCount) {
      console.log(`[trips] repaired ${repaired.modifiedCount} trip(s) missing status`);
    }
  }

  const catalogue = await ensureCatalogue({ dryRun });

  const [routes, buses] = await Promise.all([
    Route.find().select('distanceKm durationMinutes').sort({ code: 1 }).lean(),
    Bus.find().select('operator type ac seats.number seats.ladiesOnly').sort({ registrationNumber: 1 }).lean(),
  ]);

  const dayStrings: string[] = [];
  for (let d = 0; d <= daysAhead; d++) dayStrings.push(istDateString(new Date(now + d * 24 * HOUR_MS)));
  const from = istDayRange(dayStrings[0]).start;
  const to = istDayRange(dayStrings[daysAhead]).end;

  let totalMissing = 0;
  let totalInserted = 0;

  if (routes.length && buses.length) {
    const fleet = indexFleet(buses as BusLike[]);
    for (let start = 0; start < routes.length; start += ROUTE_BATCH_SIZE) {
      const batch = routes.slice(start, start + ROUTE_BATCH_SIZE);
      const batchIds = batch.map((r) => r._id);
      const existingTrips = await Trip.find({
        route: { $in: batchIds },
        departureTime: { $gte: new Date(from.getTime() - SLOT_TOLERANCE_MS), $lt: new Date(to.getTime() + SLOT_TOLERANCE_MS) },
      })
        .select('route departureTime bus')
        .lean();

      const byRoute = new Map<string, Map<string, { at: number; slot: DepartureSlot; cat: string }[]>>();
      for (const t of existingTrips) {
        const rid = String(t.route);
        const day = istDateString(t.departureTime);
        let dayMap = byRoute.get(rid);
        if (!dayMap) {
          dayMap = new Map();
          byRoute.set(rid, dayMap);
        }
        const bus = fleet.byId.get(String(t.bus));
        const list = dayMap.get(day) ?? [];
        list.push({ at: t.departureTime.getTime(), slot: departureSlot(t.departureTime), cat: bus ? busCategoryKey(bus.type, bus.ac) : '' });
        dayMap.set(day, list);
      }

      const batchDocs: ReturnType<typeof buildTrip>[] = [];
      for (let i = 0; i < batch.length; i++) {
        const route = batch[i];
        const routeIdx = start + i;
        const dayMap = byRoute.get(String(route._id));

        for (let d = 0; d <= daysAhead; d++) {
          const day = dayStrings[d];
          const dayTrips = dayMap?.get(day) ?? [];
          const prevDayTrips = d > 0 ? (dayMap?.get(dayStrings[d - 1]) ?? []) : (dayMap?.get(istDateString(new Date(now - 24 * HOUR_MS))) ?? []);
          const nextDayTrips =
            d < daysAhead ? (dayMap?.get(dayStrings[d + 1]) ?? []) : (dayMap?.get(istDateString(new Date(now + (daysAhead + 1) * 24 * HOUR_MS))) ?? []);

          const hasNearby = (at: number) =>
            dayTrips.some((t) => Math.abs(t.at - at) <= SLOT_TOLERANCE_MS) ||
            prevDayTrips.some((t) => Math.abs(t.at - at) <= SLOT_TOLERANCE_MS) ||
            nextDayTrips.some((t) => Math.abs(t.at - at) <= SLOT_TOLERANCE_MS);

          for (const slot of ALL_SLOTS) {
            const slotDeps = DEPARTURES_BY_SLOT[slot];
            const openDeps = slotDeps.filter((dep) => {
              const at = istDateTime(day, dep.time[0], dep.time[1]).getTime();
              return at >= now + HOUR_MS && !hasNearby(at);
            });
            if (!openDeps.length) continue;

            // Prefer bus categories that have not yet reached their target count in this time slot on this route/day.
            const coveredCounts = new Map<string, number>();
            for (const t of dayTrips) {
              if (t.slot === slot && t.cat) coveredCounts.set(t.cat, (coveredCounts.get(t.cat) ?? 0) + 1);
            }
            const remainingMissing: string[] = [];
            for (const dep of slotDeps) {
              const cat = busCategoryKey(dep.type, dep.ac);
              const covered = coveredCounts.get(cat) ?? 0;
              if (covered > 0) coveredCounts.set(cat, covered - 1);
              else remainingMissing.push(cat);
            }
            const chosenCats = new Array<string>(openDeps.length);
            for (let k = 0; k < openDeps.length; k++) {
              const defCat = busCategoryKey(openDeps[k].type, openDeps[k].ac);
              const idx = remainingMissing.indexOf(defCat);
              if (idx >= 0) {
                chosenCats[k] = defCat;
                remainingMissing.splice(idx, 1);
              }
            }
            for (let k = 0; k < openDeps.length; k++) {
              if (!chosenCats[k]) chosenCats[k] = remainingMissing.shift() ?? busCategoryKey(openDeps[k].type, openDeps[k].ac);
              const dep = openDeps[k];
              const bus = pickFleetBus(fleet, chosenCats[k], routeIdx + d + dep.opSlot, routeIdx + d);
              batchDocs.push(buildTrip(route, bus, day, dep.time, Math.random, now));
            }
          }
        }
      }

      totalMissing += batchDocs.length;
      if (!dryRun && batchDocs.length) {
        for (let offset = 0; offset < batchDocs.length; offset += INSERT_CHUNK_SIZE) {
          const chunk = batchDocs.slice(offset, offset + INSERT_CHUNK_SIZE);
          await Trip.insertMany(chunk, { ordered: false, rawResult: true });
          totalInserted += chunk.length;
          if (offset + INSERT_CHUNK_SIZE < batchDocs.length) await new Promise<void>((resolve) => setImmediate(resolve));
        }
      }
    }
  }

  // In dry-run mode, also count trips that would be generated for not-yet-inserted routes.
  if (dryRun && catalogue.pendingRoutes.length) {
    let slotsPerRoute = 0;
    for (let d = 0; d <= daysAhead; d++) {
      for (const dep of DAILY_DEPARTURES) {
        if (istDateTime(dayStrings[d], dep.time[0], dep.time[1]).getTime() >= now + HOUR_MS) slotsPerRoute++;
      }
    }
    totalMissing += catalogue.pendingRoutes.length * slotsPerRoute;
  }

  return {
    routes: routes.length + (dryRun ? catalogue.pendingRoutes.length : 0),
    operatorsAdded: catalogue.operatorsAdded,
    busesAdded: catalogue.busesAdded,
    routesAdded: catalogue.routesAdded,
    missing: totalMissing,
    inserted: dryRun ? 0 : totalInserted,
  };
}
