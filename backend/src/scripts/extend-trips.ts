/**
 * Ensures the full city-to-city route catalogue and per-operator bus fleet exist, then adds missing future
 * trips so every route stays bookable for the next 65 days (covering all search filters past January).
 *
 *   npm run trips:extend -- --dry-run    counts only, nothing is written
 *   npm run trips:extend                 inserts missing routes, buses, and trips
 *   npm run trips:extend -- --days=90    looks further ahead (max 120)
 *
 * Only INSERTS into the database in MONGODB_URI; never updates or deletes, and skips every slot that already
 * has a trip (seeded, admin-made or cancelled), so it is safe to re-run.
 */
import { connectDb, disconnectDb } from '../config/db';
import { TRIP_DAYS_AHEAD, ensureTripsAhead } from '../services/trip-schedule.service';

const dryRun = process.argv.includes('--dry-run');
const daysArg = process.argv.find((a) => a.startsWith('--days='));
const daysAhead = Math.min(120, Math.max(1, Number(daysArg?.slice('--days='.length)) || TRIP_DAYS_AHEAD));

async function main() {
  await connectDb(); // logs the database name only, never the URI
  console.log(`[trips] ${daysAhead} days ahead${dryRun ? ' (dry run: nothing is written)' : ''}`);
  const r = await ensureTripsAhead({ daysAhead, dryRun });
  const verb = dryRun ? 'would be added' : 'added';
  console.log(
    `[trips] ${r.routes} total routes (+${r.routesAdded} routes, +${r.busesAdded} buses, +${r.operatorsAdded} operators ${verb}); ${r.missing} trips ${verb}`,
  );
}

main()
  .catch((err) => {
    console.error('[trips] failed', err);
    process.exitCode = 1;
  })
  .finally(() => disconnectDb());
