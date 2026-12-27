import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { catchError, throwError } from 'rxjs';
import { AuthService } from './auth.service';
import { isApiUrl } from './config';
import { STORAGE_KEYS, readStorage } from './storage';

const APP_LANGS = new Set(['en', 'hi', 'mr', 'bn', 'te']);

/** Adds the JWT to API calls and ends the session when the server says the token is no longer valid. */
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  // Translation files and other static assets pass straight through. Resolving AuthService for them would
  // create a DI cycle at startup (TranslateService -> HttpClient -> AuthService -> Router -> TitleStrategy -> TranslateService).
  if (!isApiUrl(req.url)) return next(req);

  const auth = inject(AuthService);
  const router = inject(Router);
  const token = auth.token();
  const storedLang = readStorage(STORAGE_KEYS.lang);
  const lang = storedLang && APP_LANGS.has(storedLang) ? storedLang : null;
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (lang) headers['Accept-Language'] = lang;
  const authReq = Object.keys(headers).length ? req.clone({ setHeaders: headers }) : req;

  return next(authReq).pipe(
    catchError((err: unknown) => {
      if (err instanceof HttpErrorResponse && err.status === 401 && err.error?.code === 'AUTH_TOKEN_INVALID') {
        // Only redirect an active session; a stale token found at startup is cleared silently.
        const hadSession = auth.isLoggedIn();
        auth.clearSession();
        if (hadSession) router.navigate(['/login'], { queryParams: { returnUrl: router.url, expired: 1 } });
      }
      return throwError(() => err);
    }),
  );
};
