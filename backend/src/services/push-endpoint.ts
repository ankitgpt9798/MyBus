import { env } from '../config/env';

/** The browsers' push services: Chrome / Edge (FCM), Firefox (Mozilla), Safari (Apple) and Windows (WNS). */
const PUSH_HOSTS = new Set(['fcm.googleapis.com', 'web.push.apple.com']);
const PUSH_HOST_SUFFIXES = ['.push.services.mozilla.com', '.notify.windows.com'];

/**
 * A push subscription endpoint the server may send to: HTTPS on the default port, no user name or password in it,
 * on one of the known push services, so a signed-in user can't make the server POST to any other address.
 * PUSH_TEST_HOSTS adds hosts for local tests (never in production).
 */
export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  if (env.pushTestHosts.includes(url.host.toLowerCase())) return true;
  if (url.port !== '') return false;
  const host = url.hostname.toLowerCase();
  return PUSH_HOSTS.has(host) || PUSH_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length);
}
