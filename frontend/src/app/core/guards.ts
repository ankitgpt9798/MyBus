import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from './auth.service';

const toLogin = (router: Router, returnUrl: string) =>
  returnUrl && returnUrl !== '/' ? router.createUrlTree(['/login'], { queryParams: { returnUrl } }) : router.createUrlTree(['/login']);

export const authGuard: CanActivateFn = (_route, state) => {
  const auth = inject(AuthService);
  return auth.isLoggedIn() ? true : toLogin(inject(Router), state.url);
};

export const adminGuard: CanActivateFn = (_route, state) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  if (!auth.isLoggedIn()) return toLogin(router, state.url);
  return auth.isAdmin() ? true : router.createUrlTree(['/forbidden']);
};

export const guestGuard: CanActivateFn = () => {
  return inject(AuthService).isLoggedIn() ? inject(Router).createUrlTree(['/']) : true;
};
