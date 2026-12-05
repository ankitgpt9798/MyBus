import crypto from 'node:crypto';
import { env } from '../config/env';

/**
 * Minimal Cloudinary client over its REST API (no SDK): signed image upload, destroy and delivery-type change.
 * Only images inside the configured folder are ever created, changed or deleted.
 */

/**
 * Delivery type of an image: "upload" is public; "authenticated" protects the original and every transformed
 * version, which then need a signed URL (photos of hidden or removed community posts).
 */
export type DeliveryType = 'upload' | 'authenticated';

export class CloudinaryError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

type Params = Record<string, string | number | boolean | undefined>;

/**
 * Cloudinary request signature: every parameter except file, cloud_name, resource_type and api_key, sorted by
 * name, joined as key=value with "&", then the API secret appended and hashed with SHA-1 (hex).
 */
export function signParams(params: Params, secret: string): string {
  const toSign = Object.keys(params)
    .filter((k) => !['file', 'cloud_name', 'resource_type', 'api_key'].includes(k) && params[k] !== undefined && params[k] !== '')
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');
  return crypto.createHash('sha1').update(toSign + secret).digest('hex');
}

/** Cloudinary's message without anything that echoes the signed parameters (it appends "String to sign - ..."). */
const safeMessage = (message: unknown) =>
  String(message ?? '')
    .replace(/String to sign[\s\S]*$/i, '')
    .trim()
    .slice(0, 160);

async function call(action: 'upload' | 'destroy' | 'rename', params: Params, file?: { data: Buffer; name: string }): Promise<Record<string, unknown>> {
  const { cloudName, apiKey, apiSecret, apiBase, timeoutMs } = env.photos.cloudinary;
  const signed: Params = { ...params, timestamp: Math.floor(Date.now() / 1000) };
  const form = new FormData();
  for (const [k, v] of Object.entries(signed)) if (v !== undefined && v !== '') form.append(k, String(v));
  form.append('api_key', apiKey);
  form.append('signature', signParams(signed, apiSecret));
  if (file) form.append('file', new Blob([new Uint8Array(file.data)]), file.name);
  let res: Response;
  try {
    res = await fetch(`${apiBase}/v1_1/${encodeURIComponent(cloudName)}/image/${action}`, { method: 'POST', body: form, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    throw new CloudinaryError(0, timedOut ? `no answer within ${timeoutMs} ms` : 'network error');
  }
  const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
  if (!res.ok || !body) throw new CloudinaryError(res.status, safeMessage(body?.error?.message) || `HTTP ${res.status}`);
  return body as Record<string, unknown>;
}

export interface UploadedImage {
  publicId: string;
  url: string;
  width?: number;
  height?: number;
  format?: string;
  bytes?: number;
  existing: boolean;
}

/**
 * Uploads already checked and cleaned image bytes as <folder>/<id>. With overwrite off, uploading an id that already
 * exists returns the existing image instead of a copy (this makes the photo migration safe to re-run).
 */
export async function uploadImage(data: Buffer, opts: { id: string; ext: string; tags: string[] }): Promise<UploadedImage> {
  const body = await call(
    'upload',
    { folder: env.photos.cloudinary.folder, public_id: opts.id, tags: opts.tags.join(','), overwrite: false },
    { data, name: `${opts.id}.${opts.ext}` },
  );
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  if (typeof body.public_id !== 'string' || typeof body.secure_url !== 'string') throw new CloudinaryError(502, 'unexpected upload response');
  return {
    publicId: body.public_id,
    url: body.secure_url,
    width: num(body.width),
    height: num(body.height),
    format: typeof body.format === 'string' ? body.format : undefined,
    bytes: num(body.bytes),
    existing: body.existing === true,
  };
}

function checkFolder(publicId: string, what: string): void {
  if (!publicId.startsWith(`${env.photos.cloudinary.folder}/`)) throw new CloudinaryError(400, `refusing to ${what} an image outside the MyBus folder`);
}

/**
 * Deletes one image of the given delivery type (and purges it from the CDN). Returns false when there is no such
 * image of that type (already gone, or stored under the other type).
 */
export async function destroyImage(publicId: string, type: DeliveryType = 'upload'): Promise<boolean> {
  checkFolder(publicId, 'delete');
  const body = await call('destroy', { public_id: publicId, type, invalidate: true });
  if (body.result === 'not found') return false;
  if (body.result !== 'ok') throw new CloudinaryError(502, `unexpected destroy result ${safeMessage(body.result)}`);
  return true;
}

/**
 * Moves an image to another delivery type under the same public id (Upload API "rename" with to_type), e.g. upload →
 * authenticated: its public URLs, including every transformed version, stop working, and invalidate=true purges the
 * CDN copies (this takes from a few seconds to a few minutes). Nothing is deleted, so it can be moved back.
 * Returns the image's new delivery URL.
 */
export async function changeDeliveryType(publicId: string, from: DeliveryType, to: DeliveryType): Promise<string> {
  checkFolder(publicId, 'change');
  const body = await call('rename', { from_public_id: publicId, to_public_id: publicId, type: from, to_type: to, invalidate: true });
  if (typeof body.secure_url !== 'string') throw new CloudinaryError(502, 'unexpected rename response');
  return body.secure_url;
}

/**
 * Delivery URL with on-the-fly optimisation: automatic format and quality, longest side limited to `width`
 * (aspect ratio kept, never upscaled). Non-Cloudinary URLs are returned unchanged.
 */
export function deliveryUrl(secureUrl: string, width: number, format: 'auto' | 'jpg' = 'auto'): string {
  return secureUrl.replace('/image/upload/', `/image/upload/c_limit,w_${width},f_${format},q_auto/`);
}

/**
 * Signed delivery URL of an "authenticated" image (for moderators and the post's author), resized like deliveryUrl().
 * The signature is the first 8 characters of the URL-safe base64 SHA-1 of "<transformation>/<public id>.<format>"
 * followed by the API secret, placed as /s--SIGNATURE--/ after the delivery type. Returns '' for URLs it doesn't know.
 */
export function signedDeliveryUrl(secureUrl: string, width: number): string {
  // Cloudinary's own secure_url for an authenticated image already carries a signature (s--…--/v123/…): it is
  // replaced by one over the transformation and public id, so the URL is the same whatever the version.
  const m = /^(https?:\/\/[^/]+\/[^/]+\/image\/authenticated\/)(?:s--[A-Za-z0-9_-]+--\/)?(?:v\d+\/)?(.+)$/.exec(secureUrl);
  if (!m) return '';
  const path = `c_limit,w_${width},f_auto,q_auto/${m[2]}`;
  const signature = crypto.createHash('sha1').update(path + env.photos.cloudinary.apiSecret).digest('base64url').slice(0, 8);
  return `${m[1]}s--${signature}--/${path}`;
}
