import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { env } from '../config/env';
import { AppError } from '../utils/AppError';

export const MAX_PHOTOS = 4;
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
export const COMMUNITY_DIR = path.join(env.uploadsDir, 'community');

type ImageType = 'jpg' | 'png' | 'webp';

/** Real file type from the first bytes (the file name and declared MIME type are not trusted). */
export function sniffImage(buf: Buffer): ImageType | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/** A photo whose metadata can't be removed with certainty (unexpected or damaged structure): it is refused, never stored. */
export class UncleanImageError extends Error {}

const fail = (reason: string): never => {
  throw new UncleanImageError(reason);
};

/**
 * Removes camera / GPS metadata without re-encoding the image, and fails closed: anything it doesn't fully understand
 * throws UncleanImageError instead of returning the original bytes.
 *  - JPEG: every marker is walked (fill bytes included, also between scans of a progressive image). Of the
 *          application segments only the JFIF header, the ICC colour profile and Adobe's colour transform are kept;
 *          Exif, XMP (also extended XMP), IPTC, multi-picture data, comments and vendor segments are removed, and
 *          only the Exif Orientation tag is written back (in a minimal Exif block) so portrait photos stay upright.
 *          Anything after the end marker is dropped.
 *  - PNG:  only the chunks needed to show the image are kept (no eXIf, tEXt / zTXt / iTXt with XMP, tIME, ...);
 *          an unknown critical chunk is refused. Anything after IEND is dropped.
 *  - WebP: EXIF, XMP and unknown chunks are removed (and the EXIF / XMP flags cleared in VP8X).
 * Pixel data and colour profiles are kept.
 */
export function stripMetadata(buf: Buffer, type: ImageType): Buffer {
  try {
    if (type === 'jpg') return stripJpeg(buf);
    if (type === 'png') return stripPng(buf);
    return stripWebp(buf);
  } catch (err) {
    throw err instanceof UncleanImageError ? err : new UncleanImageError('unreadable image structure');
  }
}

/** Orientation (2-8) from an Exif APP1 segment, or null when absent, normal (1) or unreadable. */
export function exifOrientation(segment: Buffer): number | null {
  try {
    if (segment.toString('latin1', 4, 10) !== 'Exif\x00\x00') return null;
    const tiff = segment.subarray(10);
    const order = tiff.toString('latin1', 0, 2);
    if (order !== 'II' && order !== 'MM') return null;
    const u16 = (o: number) => (order === 'II' ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
    const u32 = (o: number) => (order === 'II' ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
    if (u16(2) !== 42) return null;
    const ifd = u32(4);
    for (let k = 0, n = u16(ifd); k < n; k++) {
      const entry = ifd + 2 + k * 12;
      if (u16(entry) === 0x0112 && u16(entry + 2) === 3) {
        const value = u16(entry + 8);
        return value >= 2 && value <= 8 ? value : null;
      }
    }
  } catch {
    // malformed Exif: nothing worth keeping
  }
  return null;
}

/** A minimal Exif APP1 segment with a single tag, Orientation (big-endian TIFF, one IFD entry, no next IFD). */
export function orientationSegment(value: number): Buffer {
  const seg = Buffer.alloc(36);
  seg.writeUInt16BE(0xffe1, 0);
  seg.writeUInt16BE(34, 2); // segment length (without the marker)
  seg.write('Exif\x00\x00', 4, 'latin1');
  seg.write('MM', 10, 'latin1');
  seg.writeUInt16BE(42, 12);
  seg.writeUInt32BE(8, 14); // IFD0 right after the TIFF header
  seg.writeUInt16BE(1, 18); // one entry
  seg.writeUInt16BE(0x0112, 20); // Orientation
  seg.writeUInt16BE(3, 22); // SHORT
  seg.writeUInt32BE(1, 24); // count
  seg.writeUInt16BE(value, 28);
  seg.writeUInt32BE(0, 32); // no next IFD
  return seg;
}

const startsWith = (b: Buffer, prefix: string) => b.length >= prefix.length && b.toString('latin1', 0, prefix.length) === prefix;

/** JPEG segments (other than the image data itself) that are kept: JFIF header, ICC colour profile, Adobe colour transform. */
function keepApplicationSegment(marker: number, payload: Buffer): boolean {
  return (marker === 0xe0 && startsWith(payload, 'JFIF\x00')) || (marker === 0xe2 && startsWith(payload, 'ICC_PROFILE\x00')) || (marker === 0xee && startsWith(payload, 'Adobe'));
}

/** Frame, table and scan markers: SOFn (not the reserved JPG marker C8), DHT, DAC, SOS, DQT, DNL, DRI, DHP, EXP. */
const isImageSegment = (marker: number) => (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc8) || (marker >= 0xda && marker <= 0xdf);

function stripJpeg(buf: Buffer): Buffer {
  const parts: Buffer[] = [buf.subarray(0, 2)]; // SOI
  let orientation: number | null = null;
  let exifSeen = false;
  let scanned = false;
  let i = 2;
  for (;;) {
    if (i + 1 >= buf.length) fail('JPEG ends before its end marker');
    if (buf[i] !== 0xff) fail('expected a JPEG marker');
    while (buf[i + 1] === 0xff) {
      i++; // fill bytes before a marker
      if (i + 1 >= buf.length) fail('JPEG ends in fill bytes');
    }
    const marker = buf[i + 1];
    if (marker === 0xd9) {
      if (!scanned) fail('JPEG without image data');
      parts.push(buf.subarray(i, i + 2)); // EOI; anything after it is dropped
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      parts.push(buf.subarray(i, i + 2)); // standalone markers (TEM, RSTn)
      i += 2;
      continue;
    }
    if (i + 4 > buf.length) fail('truncated JPEG segment');
    const len = buf.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > buf.length) fail('JPEG segment length out of range');
    const segment = buf.subarray(i, i + 2 + len);
    if (marker >= 0xe0 && marker <= 0xef) {
      if (marker === 0xe1 && !exifSeen && startsWith(segment.subarray(4), 'Exif\x00\x00')) {
        exifSeen = true;
        orientation = exifOrientation(segment);
      }
      if (keepApplicationSegment(marker, segment.subarray(4))) parts.push(segment);
    } else if (marker === 0xfe) {
      // comment: dropped
    } else if (isImageSegment(marker)) {
      parts.push(segment);
      if (marker === 0xda) {
        // Entropy-coded data runs to the next marker; 0xFF00 (stuffed byte) and RSTn belong to the data.
        scanned = true;
        let j = i + 2 + len;
        while (j < buf.length && !(buf[j] === 0xff && j + 1 < buf.length && buf[j + 1] !== 0x00 && !(buf[j + 1] >= 0xd0 && buf[j + 1] <= 0xd7))) j++;
        if (j >= buf.length) fail('JPEG image data without an end marker');
        parts.push(buf.subarray(i + 2 + len, j));
        i = j;
        continue;
      }
    } else {
      fail(`unexpected JPEG marker 0x${marker.toString(16)}`);
    }
    i += 2 + len;
  }
  if (orientation) {
    // Right after SOI, or after the JFIF header when there is one (JFIF wants its segment first).
    const at = parts[1] && parts[1][1] === 0xe0 ? 2 : 1;
    parts.splice(at, 0, orientationSegment(orientation));
  }
  return Buffer.concat(parts);
}

/** PNG chunks that are kept: the image itself, transparency, colour and size information, and APNG animation. */
const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'bKGD', 'pHYs', 'cICP', 'acTL', 'fcTL', 'fdAT']);

function stripPng(buf: Buffer): Buffer {
  const parts: Buffer[] = [buf.subarray(0, 8)];
  let i = 8;
  for (;;) {
    if (i + 12 > buf.length) fail('PNG ends before IEND');
    const len = buf.readUInt32BE(i);
    if (len > 0x7fffffff || i + 12 + len > buf.length) fail('PNG chunk length out of range');
    const type = buf.toString('latin1', i + 4, i + 8);
    if (!/^[A-Za-z]{4}$/.test(type)) fail('invalid PNG chunk type');
    if (i === 8 && type !== 'IHDR') fail('PNG does not start with IHDR');
    if (PNG_KEEP.has(type)) parts.push(buf.subarray(i, i + 12 + len));
    else if (type[0] >= 'A' && type[0] <= 'Z') fail(`unknown critical PNG chunk ${type}`);
    // other ancillary chunks (eXIf, tEXt / zTXt / iTXt incl. XMP, tIME, ...) are dropped
    i += 12 + len;
    if (type === 'IEND') return Buffer.concat(parts); // anything after IEND is dropped
  }
}

/** WebP chunks that are kept: image data (lossy, lossless, extended), alpha, animation and the ICC colour profile. */
const WEBP_KEEP = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);

function stripWebp(buf: Buffer): Buffer {
  const end = 8 + buf.readUInt32LE(4);
  if (end > buf.length || end < 20) fail('WebP size out of range');
  const parts: Buffer[] = [];
  let image = false;
  let i = 12;
  while (i < end) {
    if (i + 8 > end) fail('truncated WebP chunk');
    const fourcc = buf.toString('latin1', i, i + 4);
    const size = buf.readUInt32LE(i + 4);
    if (i + 8 + size > end) fail('WebP chunk size out of range');
    const total = Math.min(8 + size + (size % 2), end - i);
    const chunk = Buffer.from(buf.subarray(i, i + total));
    if (fourcc === 'VP8X') {
      if (size < 10) fail('invalid VP8X chunk');
      chunk[8] &= ~(0x08 | 0x04); // clear the EXIF and XMP flags
    }
    if (WEBP_KEEP.has(fourcc)) {
      parts.push(chunk);
      if (fourcc.startsWith('VP8')) image = true;
    }
    // EXIF, XMP and unknown chunks are dropped
    i += total;
  }
  if (!image) fail('WebP without image data');
  const body = Buffer.concat(parts);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(body.length + 4, 4);
  header.write('WEBP', 8, 'ascii');
  return Buffer.concat([header, body]);
}

/** multer: keep files in memory so they can be checked before anything is written to disk. */
const memory = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PHOTO_BYTES, files: MAX_PHOTOS, fields: 20, fieldSize: 64 * 1024 },
});

/** Parses a multipart form with up to MAX_PHOTOS "photos" files; multer errors become translated API errors. */
export function photoUpload(req: Request, res: Response, next: NextFunction) {
  memory.array('photos', MAX_PHOTOS)(req, res, (err: unknown) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') return next(new AppError(413, 'COMMUNITY_PHOTO_TOO_LARGE', 'Each photo can be at most 5 MB', [{ field: 'photos', rule: 'size', params: { max: 5 } }]));
      if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
        return next(new AppError(400, 'COMMUNITY_TOO_MANY_PHOTOS', 'At most 4 photos per post', [{ field: 'photos', rule: 'maxItems', params: { max: MAX_PHOTOS } }]));
      }
      return next(new AppError(400, 'VALIDATION_ERROR', err.message));
    }
    next(err);
  });
}

export interface StoredPhoto {
  file: string;
  type: ImageType;
  size: number;
}

/** A photo whose metadata can't be removed: refused (COMMUNITY_PHOTO_METADATA), the original is never stored. */
export const uncleanPhotoError = (index: number) =>
  new AppError(400, 'COMMUNITY_PHOTO_METADATA', "The photo's location and camera details can't be removed safely, so it can't be uploaded", [
    { field: 'photos', rule: 'metadata', params: { index } },
  ]);

/**
 * Checks the real type of each uploaded file (COMMUNITY_PHOTO_TYPE for anything that is not JPEG/PNG/WebP) and removes
 * its metadata before anything is stored. A photo that can't be cleaned is refused with COMMUNITY_PHOTO_METADATA.
 */
export function checkPhotos(files: Express.Multer.File[]): { data: Buffer; type: ImageType }[] {
  return files.map((f, index) => {
    const type = sniffImage(f.buffer);
    if (!type) throw new AppError(400, 'COMMUNITY_PHOTO_TYPE', 'Photos must be JPEG, PNG or WebP images', [{ field: 'photos', rule: 'type', params: { index } }]);
    try {
      return { data: stripMetadata(f.buffer, type), type };
    } catch (err) {
      if (err instanceof UncleanImageError) throw uncleanPhotoError(index);
      throw err;
    }
  });
}

/** Writes checked photos (metadata stripped) under random names. */
export async function savePhotos(files: Express.Multer.File[], types: ImageType[]): Promise<StoredPhoto[]> {
  await fs.mkdir(COMMUNITY_DIR, { recursive: true });
  const saved: StoredPhoto[] = [];
  try {
    for (const [i, f] of files.entries()) {
      const data = stripMetadata(f.buffer, types[i]);
      const file = `${crypto.randomBytes(16).toString('hex')}.${types[i]}`;
      await fs.writeFile(path.join(COMMUNITY_DIR, file), data, { flag: 'wx' });
      saved.push({ file, type: types[i], size: data.length });
    }
    return saved;
  } catch (err) {
    await deletePhotos(saved.map((s) => s.file));
    throw err;
  }
}

/** Removes stored photos (missing files are ignored). Only plain generated names are accepted. */
export async function deletePhotos(files: string[]): Promise<void> {
  await Promise.all(
    files
      .filter((f) => /^[\w-]+\.(jpg|png|webp)$/.test(f))
      .map((f) => fs.rm(path.join(COMMUNITY_DIR, f), { force: true }).catch(() => undefined)),
  );
}

export const photoUrl = (file: string) => `/uploads/community/${file}`;
