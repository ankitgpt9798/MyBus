import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { env } from '../config/env';
import { SUPPORTED_LANGUAGES, cityName, t, tp } from '../i18n';
import { Post } from '../models/Post';
import { Route } from '../models/Route';
import { SHARE_NETWORKS, UTM } from '../services/community.rules';
import { excerpt } from '../services/community.service';
import { StoredPhoto, shareImageUrl } from '../services/photo-storage.service';
import { isObjectId } from '../utils/validate';

/**
 * GET /share/posts/:id and GET /share/routes/:id: tiny server-rendered pages with Open Graph / Twitter Card tags, so
 * WhatsApp, Facebook, X and Telegram can show a preview card for a shared community post or bus route. People are
 * sent on to the page in the web app (meta refresh + script); link-preview bots get the tags only. Everything is
 * HTML-escaped.
 */

const BOTS = /facebookexternalhit|facebot|twitterbot|whatsapp|telegrambot|linkedinbot|slackbot|discordbot|pinterest|skypeuripreview|googlebot|bingbot|embedly|redditbot|applebot/i;
const LOCALES: Record<string, string> = { en: 'en_IN', hi: 'hi_IN', mr: 'mr_IN', bn: 'bn_IN', te: 'te_IN' };
/** Preview image for anything without its own photo (frontend/public/og-default.png, 1200×630). */
const DEFAULT_IMAGE = () => `${env.frontendUrl}/og-default.png`;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Only known UTM values are passed on to the app. */
function utmQuery(query: Request['query'], campaign: string): string {
  const params = new URLSearchParams();
  const source = SHARE_NETWORKS.find((n) => n === query.utm_source);
  if (source) {
    params.set('utm_source', source);
    params.set('utm_medium', UTM.medium);
    params.set('utm_campaign', campaign);
  }
  const q = params.toString();
  return q ? `?${q}` : '';
}

function securityHeaders(res: Response, nonce?: string) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader(
    'Content-Security-Policy',
    `default-src 'none'; img-src 'self' https://res.cloudinary.com data:; style-src 'nonce-${nonce ?? 'none'}'; script-src 'nonce-${nonce ?? 'none'}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  );
}

/**
 * The page follows the reader's MyBus theme: the web app saves it in localStorage under "mybus.theme" (same key as
 * STORAGE_KEYS.theme in the app), and this page is served on the app's own address (Netlify passes /share/* to the
 * API), so it can read it. Without a saved theme it follows the device (prefers-color-scheme). Same colours as the app.
 */
const DARK = 'color-scheme:dark;--bg:#111317;--text:#e8eaed;--muted:#a3a9b4;--link:#f07a80';
const STYLE =
  ':root{color-scheme:light;--bg:#f4f5f7;--text:#1f2329;--muted:#5f6673;--link:#b5363e}' +
  `@media (prefers-color-scheme:dark){:root:not([data-theme=light]){${DARK}}}:root[data-theme=dark]{${DARK}}` +
  'body{margin:0;padding:2rem 1rem;font-family:system-ui,sans-serif;line-height:1.5;color:var(--text);background:var(--bg)}' +
  'main{max-width:36rem;margin:0 auto}a{color:var(--link);font-weight:600}.muted{color:var(--muted)}';
const THEME_SCRIPT =
  "try{var t=localStorage.getItem('mybus.theme');if(t==='dark'||t==='light')document.documentElement.setAttribute('data-theme',t)}catch(e){}";
/** Theme first (before the styles apply), so there is no flash of the wrong colours. */
const themeHead = (nonce: string) =>
  `<meta name="color-scheme" content="light dark"><script nonce="${nonce}">${THEME_SCRIPT}</script><style nonce="${nonce}">${STYLE}</style>`;

/** A 404 page in the reader's language with a way back into the app. */
function notFound(res: Response, nonce: string, lang: string, keys: { title: string; text: string; link: string }, href: string) {
  res.status(404).setHeader('Cache-Control', 'no-store');
  res.send(
    `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">` +
      `<title>${esc(t(lang, keys.title))} · MyBus</title>${themeHead(nonce)}</head>` +
      `<body><main><h1>${esc(t(lang, keys.title))}</h1><p>${esc(t(lang, keys.text))}</p>` +
      `<p><a href="${esc(href)}">${esc(t(lang, keys.link))}</a></p></main></body></html>`,
  );
}

interface PreviewPage {
  lang: string;
  title: string;
  description: string;
  type: 'article' | 'website';
  canonical: string;
  target: string;
  image: string;
  imageAlt: string;
  publishedAt?: Date;
  eyebrow: string;
  linkText: string;
}

/** Preview tags for crawlers; for people the same page redirects at once to `target` in the web app. */
function sendPreview(req: Request, res: Response, nonce: string, p: PreviewPage) {
  const isBot = BOTS.test(String(req.headers['user-agent'] ?? ''));
  const meta = (attr: 'property' | 'name', key: string, value: string) => `<meta ${attr}="${key}" content="${esc(value)}">`;
  const head = [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${esc(p.title)} · MyBus</title>`,
    meta('name', 'description', p.description),
    `<link rel="canonical" href="${esc(p.canonical)}">`,
    meta('property', 'og:type', p.type),
    meta('property', 'og:site_name', 'MyBus'),
    meta('property', 'og:title', p.title),
    meta('property', 'og:description', p.description),
    meta('property', 'og:url', p.canonical),
    meta('property', 'og:locale', LOCALES[p.lang] ?? 'en_IN'),
    meta('property', 'og:image', p.image),
    meta('property', 'og:image:alt', p.imageAlt),
    ...(p.publishedAt ? [meta('property', 'article:published_time', p.publishedAt.toISOString())] : []),
    meta('name', 'twitter:card', 'summary_large_image'),
    meta('name', 'twitter:title', p.title),
    meta('name', 'twitter:description', p.description),
    meta('name', 'twitter:image', p.image),
    ...(isBot ? [] : [`<meta http-equiv="refresh" content="0;url=${esc(p.target)}">`]),
    themeHead(nonce),
  ];
  const redirect = isBot ? '' : `<script nonce="${nonce}">location.replace(${JSON.stringify(p.target).replace(/</g, '\\u003c')});</script>`;

  // Crawlers get cacheable meta tags; people get a redirect page that must not be cached or shared with crawlers.
  res.setHeader('Vary', 'User-Agent');
  res.setHeader('Cache-Control', isBot ? 'public, max-age=300' : 'no-store');
  res.send(
    `<!doctype html><html lang="${esc(p.lang)}"><head>${head.join('')}</head>` +
      `<body><main><p class="muted">${esc(p.eyebrow)}</p><h1>${esc(p.title)}</h1><p>${esc(p.description)}</p>` +
      `<p><a href="${esc(p.target)}">${esc(p.linkText)}</a></p></main>${redirect}</body></html>`,
  );
}

export async function sharePage(req: Request, res: Response) {
  const id = String(req.params.id);
  const post = isObjectId(id) ? await Post.findById(id).select('title body photos language status createdAt').lean() : null;
  const nonce = crypto.randomBytes(16).toString('base64');
  securityHeaders(res, nonce);
  if (!post || post.status !== 'visible') {
    const lang = req.acceptsLanguages(...SUPPORTED_LANGUAGES) || 'en';
    return notFound(res, nonce, lang, { title: 'share.notFoundTitle', text: 'share.notFoundText', link: 'share.backToCommunity' }, `${env.frontendUrl}/community`);
  }
  const lang = post.language ?? 'en';
  // Absolute URL so link previews work: a Cloudinary image, the photo served by this site, or the default image.
  const photo = post.photos[0] as StoredPhoto | undefined;
  sendPreview(req, res, nonce, {
    lang,
    title: post.title,
    description: excerpt(post.body.replace(/\s+/g, ' ').trim(), 200),
    type: 'article',
    canonical: `${env.frontendUrl}/share/posts/${id}`,
    target: `${env.frontendUrl}/community/posts/${id}${utmQuery(req.query, UTM.campaign)}`,
    image: photo ? shareImageUrl(photo) : DEFAULT_IMAGE(),
    imageAlt: photo?.alt || post.title,
    publishedAt: new Date(post.createdAt),
    eyebrow: t(lang, 'share.community'),
    linkText: t(lang, 'share.readPost'),
  });
}

/** GET /share/routes/:id: preview card for a bus route (cities, distance, travel time and rating) in the reader's language. */
export async function shareRoutePage(req: Request, res: Response) {
  const id = String(req.params.id);
  const route = isObjectId(id) ? await Route.findById(id).select('from to distanceKm durationMinutes ratingAvg ratingCount').lean() : null;
  const nonce = crypto.randomBytes(16).toString('base64');
  securityHeaders(res, nonce);
  const lang = req.acceptsLanguages(...SUPPORTED_LANGUAGES) || 'en';
  if (!route) {
    return notFound(res, nonce, lang, { title: 'share.routeNotFoundTitle', text: 'share.routeNotFoundText', link: 'share.searchBuses' }, env.frontendUrl);
  }
  const from = cityName(lang, route.from);
  const to = cityName(lang, route.to);
  const facts = t(lang, 'share.routeFacts', {
    from,
    to,
    km: route.distanceKm,
    h: Math.floor(route.durationMinutes / 60),
    m: route.durationMinutes % 60,
  });
  const rating = route.ratingCount
    ? tp(lang, 'share.routeRating', route.ratingCount, { rating: (Math.round((route.ratingAvg ?? 0) * 10) / 10).toFixed(1), count: route.ratingCount })
    : '';
  const title = t(lang, 'share.routeTitle', { from, to });
  sendPreview(req, res, nonce, {
    lang,
    title,
    description: [facts, rating].filter(Boolean).join(' '),
    type: 'website',
    canonical: `${env.frontendUrl}/share/routes/${id}`,
    target: `${env.frontendUrl}/routes/${id}${utmQuery(req.query, 'routes')}`,
    image: DEFAULT_IMAGE(),
    imageAlt: title,
    eyebrow: t(lang, 'share.routes'),
    linkText: t(lang, 'share.viewRoute'),
  });
}
