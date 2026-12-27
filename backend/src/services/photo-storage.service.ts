import crypto from 'node:crypto';
import { Types } from 'mongoose';
import { env } from '../config/env';
import { Post } from '../models/Post';
import { AppError } from '../utils/AppError';
import { withKeyLock } from '../utils/keyed-lock';
import { CloudinaryError, DeliveryType, changeDeliveryType, deliveryUrl, destroyImage, signedDeliveryUrl, uploadImage } from './cloudinary.service';
import { ImageType, imageSize } from './image-info';
import { UncleanImageError, deletePhotos, photoUrl, savePhotos, stripMetadata, uncleanPhotoError } from './upload.service';

/**
 * Community photo storage: the local uploads folder or Cloudinary (PHOTO_STORAGE). Photos stored before Cloudinary
 * support have no `storage` field (they are local) and keep their size in `type` / `size`.
 */
export interface StoredPhoto {
  storage?: 'local' | 'cloudinary' | null;
  file?: string | null;
  url?: string | null;
  publicId?: string | null;
  access?: 'public' | 'private' | null;
  width?: number | null;
  height?: number | null;
  format?: string | null;
  bytes?: number | null;
  type?: string | null;
  size?: number | null;
  seed?: boolean | null;
  alt?: string | null;
}

export const isCloudinary = (p: StoredPhoto) => p.storage === 'cloudinary' && !!p.publicId && !!p.url;

/** Identifies a post's photo when editing (photos to keep): the file name of a local photo, the public id on Cloudinary. */
export const photoKey = (p: StoredPhoto) => (isCloudinary(p) ? p.publicId! : (p.file ?? ''));

const CARD_WIDTH = 800;
const FULL_WIDTH = 1600;
const SHARE_WIDTH = 1200;

// ---------- Photos of hidden or removed posts (R1: no longer public; still visible to moderators and the author)

/** A Cloudinary photo that is currently "authenticated" (its post is hidden or removed). */
const isPrivate = (p: StoredPhoto) => isCloudinary(p) && p.access === 'private';
const deliveryType = (p: StoredPhoto): DeliveryType => (isPrivate(p) ? 'authenticated' : 'upload');

/** Signed links to local photos of hidden posts last a few hours; the expiry is rounded to the hour so browsers can cache. */
const LOCAL_LINK_TTL_S = 6 * 60 * 60;
const localSignature = (file: string, exp: number) => crypto.createHmac('sha256', env.jwtSecret).update(`photo:${file}:${exp}`).digest('base64url');

function signedLocalUrl(file: string, now = Date.now()): string {
  const exp = Math.ceil((now / 1000 + LOCAL_LINK_TTL_S) / 3600) * 3600;
  return `${photoUrl(file)}?exp=${exp}&sig=${localSignature(file, exp)}`;
}

/** True for an unexpired link made by signedLocalUrl() for this file. */
export function validLocalPhotoLink(file: string, exp: unknown, sig: unknown, now = Date.now()): boolean {
  const e = Number(exp);
  if (!Number.isInteger(e) || e * 1000 < now || typeof sig !== 'string') return false;
  const expected = Buffer.from(localSignature(file, e));
  const given = Buffer.from(sig);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

/**
 * What the web app gets: an id for editing, a card-size and a full-size URL, the size when known, and the alt text.
 * A hidden or removed post (`hidden`) is only shown to moderators and its author, who get signed URLs: signed
 * delivery URLs of the authenticated Cloudinary image, or short-lived links to a local file.
 */
export function photoView(p: StoredPhoto, hidden = false) {
  let url: string;
  let fullUrl: string;
  if (isPrivate(p)) {
    url = signedDeliveryUrl(p.url!, CARD_WIDTH);
    fullUrl = signedDeliveryUrl(p.url!, FULL_WIDTH);
  } else if (isCloudinary(p)) {
    url = deliveryUrl(p.url!, CARD_WIDTH);
    fullUrl = deliveryUrl(p.url!, FULL_WIDTH);
  } else {
    url = fullUrl = p.file ? (hidden ? signedLocalUrl(p.file) : photoUrl(p.file)) : '';
  }
  return { id: photoKey(p), url, fullUrl, width: p.width ?? null, height: p.height ?? null, alt: p.alt ?? '' };
}

/** Absolute image URL for link previews (og:image); on Cloudinary a JPEG of at most 1200 px that any crawler can fetch. */
export function shareImageUrl(p: StoredPhoto): string {
  if (!isCloudinary(p)) return `${env.frontendUrl}${photoUrl(p.file ?? '')}`;
  const cleanUrl = p.url!.replace(/\/image\/(?:upload|authenticated)\/(?:s--[A-Za-z0-9_-]+--\/)?/, '/image/upload/');
  return deliveryUrl(cleanUrl, SHARE_WIDTH, 'jpg');
}

export interface NewImage {
  data: Buffer;
  type: ImageType;
}

/**
 * Stores already checked images with the configured driver. Camera / GPS metadata is stripped first, so only the
 * cleaned bytes ever leave the server. If one image fails, those already stored are removed again; a Cloudinary
 * failure becomes COMMUNITY_PHOTO_UPLOAD_FAILED.
 */
export async function storeImages(input: NewImage[], opts: { seed?: boolean } = {}): Promise<StoredPhoto[]> {
  if (!input.length) return [];
  // Metadata is removed here too (removing it twice changes nothing), so every caller stores only cleaned bytes; an
  // image that can't be cleaned is refused before anything is stored.
  const images = input.map((img, i) => {
    try {
      return { ...img, data: stripMetadata(img.data, img.type) };
    } catch (err) {
      throw err instanceof UncleanImageError ? uncleanPhotoError(i) : err;
    }
  });
  const seed = opts.seed ? { seed: true } : {};
  const dims = (img: NewImage) => imageSize(img.data, img.type) ?? {};
  if (env.photos.storage === 'local') {
    const saved = await savePhotos(images.map((img) => ({ buffer: img.data }) as Express.Multer.File), images.map((img) => img.type));
    return saved.map((s, i) => ({ storage: 'local', file: s.file, format: s.type, bytes: s.size, ...dims(images[i]), ...seed }));
  }
  const stored: StoredPhoto[] = [];
  try {
    for (const img of images) {
      const data = img.data;
      const id = crypto.randomBytes(16).toString('hex');
      let up;
      try {
        up = await uploadImage(data, { id, ext: img.type, tags: opts.seed ? ['mybus', 'mybus-seed'] : ['mybus'] });
      } catch (err) {
        if (err instanceof CloudinaryError && err.status === 0) deleteLater(`${env.photos.cloudinary.folder}/${id}`);
        throw err;
      }
      const size = imageSize(data, img.type);
      stored.push({ storage: 'cloudinary', url: up.url, publicId: up.publicId, width: up.width ?? size?.width, height: up.height ?? size?.height, format: img.type, bytes: up.bytes ?? data.length, ...seed });
    }
    return stored;
  } catch (err) {
    await removePhotos(stored);
    if (err instanceof CloudinaryError) {
      console.warn(`[photos] Cloudinary upload failed (${err.status ? `HTTP ${err.status}: ` : ''}${err.message})`);
      throw new AppError(502, 'COMMUNITY_PHOTO_UPLOAD_FAILED', 'The photos could not be uploaded, please try again');
    }
    throw err;
  }
}

/**
 * After a timeout Cloudinary may still finish the upload, so the image (whose id we chose) is deleted now and once more
 * a little later, leaving no orphan behind.
 */
function deleteLater(publicId: string): void {
  const attempt = () => destroyImage(publicId).catch(() => undefined);
  void attempt();
  setTimeout(attempt, Math.max(env.photos.cloudinary.timeoutMs * 4, 5_000)).unref();
}

/**
 * Deletes photos: local files, or Cloudinary images (destroyed and purged from the CDN). Failures are logged, never
 * thrown. A photo copied to Cloudinary by the migration keeps its original local file as a backup.
 */
export async function removePhotos(photos: StoredPhoto[]): Promise<void> {
  await deletePhotos(photos.filter((p) => !isCloudinary(p) && p.file).map((p) => p.file!));
  await Promise.all(
    photos.filter(isCloudinary).map(async (p) => {
      try {
        // Deleted under its recorded delivery type; if it isn't there (an interrupted change), under the other one.
        const type = deliveryType(p);
        if (!(await destroyImage(p.publicId!, type))) await destroyImage(p.publicId!, type === 'upload' ? 'authenticated' : 'upload');
      } catch (err) {
        console.warn(`[photos] could not delete a Cloudinary image (${err instanceof Error ? err.message : 'error'})`);
      }
    }),
  );
}

/**
 * Makes a post's Cloudinary photos match its status: public while the post is visible, "authenticated" (no public
 * URL, CDN copies purged) while it is hidden or removed. Idempotent; only the delivery type changes, nothing is
 * deleted. Local photos need nothing here: they are checked against their post whenever they are served.
 */
export async function syncPhotoAccess(postId: Types.ObjectId | string): Promise<{ changed: number; failed: number }> {
  return withKeyLock(`photo-access:${String(postId)}`, async () => {
    const post = await Post.findById(postId).select('status photos').lean();
    const result = { changed: 0, failed: 0 };
    if (!post) return result;
    const want = post.status === 'visible' ? 'public' : 'private';
    // A post has at most 4 photos; each change takes Cloudinary a few seconds, so they run side by side.
    await Promise.all(
      (post.photos as StoredPhoto[])
        .filter((p) => isCloudinary(p) && (p.access ?? 'public') !== want)
        .map(async (p) => {
          try {
            const url = await moveImage(p, want);
            await Post.updateOne({ _id: post._id, 'photos.publicId': p.publicId }, { $set: { 'photos.$.access': want, 'photos.$.url': url } });
            result.changed++;
          } catch (err) {
            result.failed++;
            console.warn(`[photos] could not make a photo of post ${String(post._id)} ${want} (${err instanceof Error ? err.message : 'error'})`);
          }
        }),
    );
    return result;
  });
}

/**
 * Changes the delivery type and returns the new URL. "Not found" under the old type means an earlier change already
 * went through (and only the database update was missed) or the image is gone: either way nothing is public, so the
 * URL is just switched to the wanted type.
 */
async function moveImage(p: StoredPhoto, want: 'public' | 'private'): Promise<string> {
  const [from, to]: DeliveryType[] = want === 'private' ? ['upload', 'authenticated'] : ['authenticated', 'upload'];
  try {
    return await changeDeliveryType(p.publicId!, from, to);
  } catch (err) {
    if (!(err instanceof CloudinaryError) || err.status !== 404) throw err;
    // (an authenticated URL from Cloudinary carries a signature segment, which a public URL must not have)
    return p.url!.replace(/\/image\/(?:upload|authenticated)\/(?:s--[A-Za-z0-9_-]+--\/)?/, `/image/${to}/`);
  }
}

/**
 * Runs syncPhotoAccess after a post's status changed (moderation, automatic hiding, an edit adding photos to a hidden
 * post). A failure is retried once a minute later; anything still left is fixed by `npm run photos:sync-visibility`.
 */
export async function syncPhotoAccessSoon(postId: Types.ObjectId | string): Promise<void> {
  const first = await syncPhotoAccess(postId).catch(() => ({ changed: 0, failed: 1 }));
  if (!first.failed) return;
  setTimeout(() => {
    void syncPhotoAccess(postId)
      .then((r) => r.failed && console.warn(`[photos] photos of post ${String(postId)} still don't match its status; run npm run photos:sync-visibility`))
      .catch(() => undefined);
  }, 60_000).unref();
}
