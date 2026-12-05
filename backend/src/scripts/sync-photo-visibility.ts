/**
 * Makes community photos on Cloudinary match their post's status: photos of hidden or removed posts become
 * "authenticated" (no public URL any more, CDN copies purged), photos of visible posts are public.
 * The API does this itself whenever a post is hidden, removed or restored; this script applies it to posts that were
 * hidden or removed before that, and to any change that failed.
 *
 *   npm run photos:sync-visibility -- --dry-run   counts what would change, changes nothing
 *   npm run photos:sync-visibility                applies it
 *
 * - Only the photos' delivery type changes. Nothing is deleted or uploaded, and no other data is changed.
 * - Safe to re-run: photos that already match their post are skipped.
 * - Local photos need nothing: the API checks the post's status whenever it serves one.
 * - Uses MONGODB_URI and the CLOUDINARY_* settings from the environment or backend/.env.
 */
import { connectDb, disconnectDb } from '../config/db';
import { env } from '../config/env';
import { Post } from '../models/Post';
import { StoredPhoto, isCloudinary, syncPhotoAccess } from '../services/photo-storage.service';

const dryRun = process.argv.includes('--dry-run');

async function main(): Promise<number> {
  const cfg = env.photos.cloudinary;
  if (!dryRun && !(cfg.cloudName && cfg.apiKey && cfg.apiSecret)) {
    console.error('[sync] set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET first');
    return 1;
  }
  await connectDb(); // logs the database name only
  console.log(dryRun ? '[sync] dry run: nothing is changed' : '[sync] matching photo visibility to post status');
  const posts = await Post.find({ photos: { $elemMatch: { storage: 'cloudinary' } } }).select('status photos').lean();
  const counts = { posts: posts.length, photos: 0, toPrivate: 0, toPublic: 0, changed: 0, failed: 0 };
  for (const post of posts) {
    const want = post.status === 'visible' ? 'public' : 'private';
    const photos = (post.photos as StoredPhoto[]).filter(isCloudinary);
    const off = photos.filter((p) => (p.access ?? 'public') !== want).length;
    counts.photos += photos.length;
    if (!off) continue;
    if (want === 'private') counts.toPrivate += off;
    else counts.toPublic += off;
    if (dryRun) continue;
    const r = await syncPhotoAccess(post._id);
    counts.changed += r.changed;
    counts.failed += r.failed;
  }
  console.log(`[sync] ${counts.posts} posts with Cloudinary photos, ${counts.photos} photos`);
  console.log(`[sync] ${counts.toPrivate} photos of hidden/removed posts ${dryRun ? 'would be made private' : 'to make private'}, ${counts.toPublic} of visible posts ${dryRun ? 'would be made public' : 'to make public'}`);
  if (!dryRun) console.log(`[sync] changed ${counts.changed}, failed ${counts.failed}${counts.failed ? ' (run it again to retry)' : ''}`);
  return counts.failed ? 1 : 0;
}

main()
  .then((code) => (process.exitCode = code))
  .catch((err) => {
    console.error('[sync] failed', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => disconnectDb());
