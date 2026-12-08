import type { Application, NextFunction, Request, Response } from 'express';
import mongoose from 'mongoose';
import { errorMessage, requestLanguage } from '../i18n';
import { AppError } from '../utils/AppError';

interface RouterLayer {
  match?: (path: string) => { path: string } | false;
  route?: { methods?: Record<string, boolean> };
  handle?: { stack?: RouterLayer[] };
}

/** Collects HTTP methods registered on routes matching `pathname` (Express 5 Layer.match is stateless). */
export function allowedMethods(app: Application | undefined, pathname: string): string[] {
  const root = (app as unknown as { router?: { stack?: RouterLayer[] } } | undefined)?.router?.stack;
  if (!root?.length) return [];
  const methods = new Set<string>();
  const walk = (stack: RouterLayer[], subpath: string) => {
    for (const layer of stack) {
      if (layer.route && layer.match?.(subpath)) {
        for (const [m, enabled] of Object.entries(layer.route.methods ?? {})) {
          if (enabled && m !== '_all') methods.add(m.toUpperCase());
        }
      } else if (layer.handle?.stack) {
        const matched = layer.match?.(subpath);
        if (matched) walk(layer.handle.stack, subpath.slice(matched.path.length) || '/');
      }
    }
  };
  walk(root, pathname);
  if (methods.has('GET')) methods.add('HEAD');
  return [...methods].sort();
}

export function notFoundHandler(req: Request, res: Response, next: NextFunction) {
  const allowed = allowedMethods(req.app, req.path);
  if (allowed.length) {
    res.setHeader('Allow', allowed.join(', '));
    next(new AppError(405, 'METHOD_NOT_ALLOWED', `Method ${req.method} not allowed for ${req.path}`));
    return;
  }
  next(new AppError(404, 'NOT_FOUND', `No route for ${req.method} ${req.path}`));
}

// Express recognises error handlers by their four parameters.
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  const lang = requestLanguage(req);
  const localized = (code: string, fallback: string) =>
    lang === 'en' && fallback && fallback !== code ? fallback : errorMessage(lang, code, fallback);
  res.setHeader('Content-Language', lang);

  if (err instanceof AppError) {
    res.status(err.status).json({ code: err.code, message: localized(err.code, err.message), details: err.details });
    return;
  }
  if (err instanceof mongoose.Error.ValidationError) {
    const details = Object.values(err.errors).map((e) => ({ field: e.path, rule: e.kind }));
    res.status(400).json({ code: 'VALIDATION_ERROR', message: localized('VALIDATION_ERROR', 'Invalid input'), details });
    return;
  }
  if (err instanceof mongoose.Error.CastError) {
    res.status(400).json({ code: 'INVALID_ID', message: localized('INVALID_ID', `Invalid value for ${err.path}`) });
    return;
  }
  if (typeof err === 'object' && err && 'type' in err && err.type === 'entity.parse.failed') {
    res.status(400).json({ code: 'INVALID_JSON', message: localized('INVALID_JSON', 'Malformed JSON body') });
    return;
  }
  if (typeof err === 'object' && err && 'type' in err && err.type === 'entity.too.large') {
    res.status(413).json({ code: 'PAYLOAD_TOO_LARGE', message: localized('PAYLOAD_TOO_LARGE', 'Request body is too large') });
    return;
  }
  if (err instanceof URIError) {
    res.status(400).json({ code: 'INVALID_URL', message: localized('INVALID_URL', 'Malformed request URL') });
    return;
  }
  if (typeof err === 'object' && err && 'code' in err && err.code === 11000) {
    res.status(409).json({ code: 'DUPLICATE', message: localized('DUPLICATE', 'Duplicate value') });
    return;
  }
  console.error('[error]', err);
  res.status(500).json({ code: 'SERVER_ERROR', message: localized('SERVER_ERROR', 'Something went wrong') });
}
