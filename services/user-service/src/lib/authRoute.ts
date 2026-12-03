import type { RequestHandler, Router } from 'express';

/**
 * Registers an auth handler at every path shape a request for it can arrive
 * on: `/auth/<path>` (what the gateway forwards `/auth/*` as), `/api/auth/<path>`
 * (kept for any direct, pre-rewrite caller), and — for routes that expect one —
 * a bare `/<path>` alias. One call site instead of three per handler, so
 * adding or changing a route can't silently drop one of the variants (as
 * happened with the `/login/dev-login` alias, handled separately below since
 * its bare form doesn't follow this pattern).
 */
export function registerAuthRoute(router: Router, path: string, handler: RequestHandler, { bareAlias = true } = {}): void {
  router.post(`/auth/${path}`, handler);
  if (bareAlias) router.post(`/${path}`, handler);
  router.post(`/api/auth/${path}`, handler);
}
