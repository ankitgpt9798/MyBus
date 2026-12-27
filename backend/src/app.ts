import cors from 'cors';
import express, { NextFunction, Request, Response } from 'express';
import { env } from './config/env';
import { sharePage, shareRoutePage } from './controllers/share.controller';
import { errorHandler, notFoundHandler } from './middleware/error';
import './models';
import { Post } from './models/Post';
import { api } from './routes';
import { validLocalPhotoLink } from './services/photo-storage.service';

const PHOTO_PATH = /^\/community\/([a-f0-9]{32}\.(?:jpg|png|webp))$/;

/**
 * Local community photos are public only while their post is visible (R1: a hidden or removed post's photos are not).
 * Moderators and the author get short-lived signed links (photoView). Public answers are revalidated on every use
 * (ETag), so hiding a post takes effect at once instead of after a long cache lifetime.
 */
async function photoGate(req: Request, res: Response, next: NextFunction) {
  const file = PHOTO_PATH.exec(req.path)?.[1];
  if (!file) return notFoundHandler(req, res, next);
  if (validLocalPhotoLink(file, req.query.exp, req.query.sig)) {
    res.setHeader('Cache-Control', 'private, max-age=3600');
    return next();
  }
  const post = await Post.findOne({ 'photos.file': file }).select('status').lean();
  if (post?.status !== 'visible') return notFoundHandler(req, res, next);
  res.setHeader('Cache-Control', 'public, no-cache');
  next();
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // No API answer may be shown inside a frame (routes with their own CSP, like the share page, also forbid it).
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    next();
  });
  // Behind Render's proxy: take the client IP from X-Forwarded-For (per-visitor rate limits, share counting).
  if (env.trustProxy !== false) app.set('trust proxy', env.trustProxy);
  // The web app calls the API from its own origin (e.g. Netlify): only the configured origins get CORS headers.
  app.use(
    cors({
      origin: env.corsOrigins,
      methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
      allowedHeaders: ['Authorization', 'Content-Type', 'Accept-Language'],
      maxAge: 600,
    }),
  );
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', api);
  // Uploaded photos: read-only, only generated image names, never sniffed or rendered as anything else.
  app.use(
    '/uploads',
    photoGate,
    express.static(env.uploadsDir, {
      index: false,
      dotfiles: 'deny',
      redirect: false,
      fallthrough: true, // a missing file falls through to the 404 handler
      cacheControl: false, // set by photoGate
      setHeaders: (res) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox; frame-ancestors 'none'");
        res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
      },
    }),
  );
  // Link previews for shared community posts (Open Graph), then on to the post in the web app.
  app.get('/share/posts/:id', sharePage);
  app.get('/share/routes/:id', shareRoutePage);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
