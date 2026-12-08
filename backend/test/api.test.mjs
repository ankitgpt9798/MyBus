import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BACKEND_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(BACKEND_DIR, 'dist');
const FRONTEND_I18N = path.resolve(BACKEND_DIR, '../frontend/public/i18n');

// Safe dummy env values so tests run completely offline without needing a real .env or database.
process.env.JWT_SECRET ||= 'test-only-secret-at-least-thirty-two-characters-long';
process.env.NODE_ENV = 'test';
process.env.RATE_LIMITS = 'off';

const require = createRequire(import.meta.url);
const { createApp } = require(path.join(DIST_DIR, 'app.js'));
const { isWeakJwtSecret } = require(path.join(DIST_DIR, 'config/checks.js'));
const { ERROR_MESSAGES } = require(path.join(DIST_DIR, 'i18n/errors.js'));
const { SUPPORTED_LANGUAGES } = require(path.join(DIST_DIR, 'i18n/index.js'));
const { engagement } = require(path.join(DIST_DIR, 'services/community.rules.js'));
const { isPermanentDeliveryError } = require(path.join(DIST_DIR, 'services/notification.service.js'));
const { isAllowedPushEndpoint } = require(path.join(DIST_DIR, 'services/push-endpoint.js'));
const { pushTopic } = require(path.join(DIST_DIR, 'services/push.service.js'));
const { TRUSTED_MIN_HELPFUL, TRUSTED_MIN_REVIEWS, TRUSTED_MIN_VOTED_REVIEWS, guidelineViolation, isRepetitive } = require(path.join(DIST_DIR, 'services/review.rules.js'));
const { UncleanImageError, orientationSegment, sniffImage, stripMetadata } = require(path.join(DIST_DIR, 'services/upload.service.js'));
const { PHONE_RE, validate } = require(path.join(DIST_DIR, 'utils/validate.js'));

function makeJpegWithExifFillByte(secretText, orientation = 6) {
  const orient = orientationSegment(orientation);
  const gpsPayload = Buffer.from(`Exif\x00\x00MM\x00*\x00\x00\x00\x08\x00\x00${secretText}`, 'latin1');
  const app1Len = Buffer.alloc(2);
  app1Len.writeUInt16BE(gpsPayload.length + 2, 0);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]), // SOI
    orient, // first Exif block with Orientation tag
    Buffer.from([0xff, 0xff, 0xe1]), // 0xFF fill byte before second APP1 block
    app1Len,
    gpsPayload,
    Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00]), // SOF0
    Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x7f, 0x00, 0xff, 0xd9]), // SOS + EOI
  ]);
}

describe('Image metadata stripping (R1)', () => {
  it('strips GPS EXIF even with 0xFF fill bytes while preserving Orientation', () => {
    const raw = makeJpegWithExifFillByte('GPS_SECRET_19.0760N', 6);
    assert.equal(sniffImage(raw), 'jpg');
    const clean = stripMetadata(raw, 'jpg');
    assert.equal(clean.includes(Buffer.from('GPS_SECRET')), false);
    assert.equal(clean.includes(orientationSegment(6)), true);
  });

  it('fails closed on truncated / malformed JPEG', () => {
    const malformed = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x20]);
    assert.throws(() => stripMetadata(malformed, 'jpg'), UncleanImageError);
  });
});

describe('Input validation & security guards', () => {
  it('rejects null, empty strings, and boolean/string numbers strictly', () => {
    assert.throws(() => validate({ title: '' }, { title: { type: 'string', min: 3 } }));
    assert.throws(() => validate({ board: null }, { board: { type: 'string', enum: ['tips'] } }));
    assert.throws(() => validate({ rating: true }, { rating: { type: 'number', min: 1, max: 5 } }));
    assert.throws(() => validate({ rating: '5' }, { rating: { type: 'number', min: 1, max: 5 } }));
    assert.throws(() => validate({ rating: [5] }, { rating: { type: 'number', min: 1, max: 5 } }));
    assert.doesNotThrow(() => validate({ rating: 5, phone: '+919876543210' }, { rating: { type: 'number', min: 1, max: 5 }, phone: { type: 'string', pattern: PHONE_RE } }));
  });

  it('enforces Web Push endpoint SSRF allowlist', () => {
    assert.equal(isAllowedPushEndpoint('https://fcm.googleapis.com/fcm/send/abc'), true);
    assert.equal(isAllowedPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc'), true);
    assert.equal(isAllowedPushEndpoint('https://web.push.apple.com/abc'), true);
    assert.equal(isAllowedPushEndpoint('https://127.0.0.1/push'), false);
    assert.equal(isAllowedPushEndpoint('https://evil.example.com/push'), false);
    assert.equal(isAllowedPushEndpoint('http://fcm.googleapis.com/fcm/send/abc'), false);
  });

  it('detects weak JWT secrets and permanent notification errors', () => {
    assert.equal(isWeakJwtSecret('change-me-to-a-long-random-string'), true);
    assert.equal(isWeakJwtSecret('short-secret'), true);
    assert.equal(isWeakJwtSecret('a'.repeat(32)), false);
    assert.equal(isPermanentDeliveryError({ status: 400 }), true);
    assert.equal(isPermanentDeliveryError({ status: 429 }), false);
    assert.equal(isPermanentDeliveryError({ status: 503 }), false);
    assert.equal(isPermanentDeliveryError({ responseCode: 550 }), true);
    assert.equal(pushTopic('mybus-promotion-1').length, 32);
    assert.notEqual(pushTopic('mybus-promotion-65f000000000000000000001'), pushTopic('mybus-promotion-65f000000000000000000002'));
  });
});

describe('Domain rules & i18n parity (R1, R4, R6)', () => {
  it('enforces anti-filler, content guidelines, trusted-reviewer thresholds, and share weight = 1', () => {
    assert.equal(isRepetitive('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), true);
    assert.equal(isRepetitive('Great comfortable bus journey on time.'), false);
    assert.equal(guidelineViolation('Contact me at test@example.com for details'), 'email');
    assert.equal(guidelineViolation('Smooth ride and clean seats throughout.'), null);
    assert.equal(TRUSTED_MIN_HELPFUL, 10);
    assert.equal(TRUSTED_MIN_REVIEWS, 3);
    assert.equal(TRUSTED_MIN_VOTED_REVIEWS, 3);
    assert.equal(engagement({ likeCount: 2, commentCount: 1, shareCount: 5 }), 9);
  });

  it('keeps all 5 locales in 100% key parity across backend and frontend', () => {
    const enErrors = Object.keys(ERROR_MESSAGES.en).sort();
    for (const lang of SUPPORTED_LANGUAGES) {
      assert.deepEqual(Object.keys(ERROR_MESSAGES[lang]).sort(), enErrors, `backend ERROR_MESSAGES mismatch for ${lang}`);
      const fe = JSON.parse(fs.readFileSync(path.join(FRONTEND_I18N, `${lang}.json`), 'utf8'));
      assert.deepEqual(Object.keys(fe.ERRORS).sort(), enErrors, `frontend ERRORS mismatch for ${lang}`);
    }
  });
});

describe('Express HTTP middleware & error handling', () => {
  let server;
  let base;

  before(async () => {
    const app = createApp();
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', resolve);
    });
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  it('returns 405 with Allow header and security headers on wrong HTTP method', async () => {
    const res = await fetch(`${base}/api/routes/popular`, { method: 'PUT' });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get('allow'), 'GET, HEAD');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('content-security-policy'), "frame-ancestors 'none'");
    assert.equal(res.headers.get('x-powered-by'), null);
  });

  it('returns localized 400 INVALID_URL on malformed percent-encoding', async () => {
    const res = await fetch(`${base}/api/routes/%E0%A4%A`, { headers: { 'Accept-Language': 'hi' } });
    const body = await res.json();
    assert.equal(res.status, 400);
    assert.equal(body.code, 'INVALID_URL');
    assert.equal(res.headers.get('content-language'), 'hi');
  });

  it('returns localized 413 PAYLOAD_TOO_LARGE on >1 MB JSON body', async () => {
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept-Language': 'mr' },
      body: JSON.stringify({ email: 'a@b.c', password: 'x'.repeat(1_200_000) }),
    });
    const body = await res.json();
    assert.equal(res.status, 413);
    assert.equal(body.code, 'PAYLOAD_TOO_LARGE');
    assert.equal(res.headers.get('content-language'), 'mr');
  });

  it('returns 400 INVALID_JSON on malformed JSON body', async () => {
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid',
    });
    const body = await res.json();
    assert.equal(res.status, 400);
    assert.equal(body.code, 'INVALID_JSON');
  });
});
