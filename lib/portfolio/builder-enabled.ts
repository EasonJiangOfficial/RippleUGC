/**
 * THE PORTFOLIO BUILDER KILL SWITCH — one flag, read by every surface.
 *
 * Owner, 2026-08-27: *"comment out the whole portoflio builder code now theres
 * a differnet ripple portofolio feaure"* and *"commeted out for old portfolio
 * maker"*. So this is a RETIREMENT, not a deletion: the code, the Prisma rows,
 * and the deployed static sites all stay exactly where they are. Flip this
 * constant back to `true` and the whole feature returns.
 *
 * WHAT THIS TURNS OFF (the OLD generated-static-site builder):
 *   - `/portfolio-maker/*`            the public maker tool
 *   - `/api/portfolio/*`              its API, EXCEPT `/api/portfolio/profile`
 *   - `/portfolio/<id>/keep`          the old "keep this site live" relay
 *   - `/admin/portfolios`, `/admin/portfolio-brands`
 *   - `/api/admin/portfolios`, `/api/admin/portfolio-brands`,
 *     `/api/admin/portfolio-builder/*`
 * Enforced in ONE place: the middleware gate that reads
 * `isPortfolioMakerGatedPath()` (lib/creator/api-prefixes.ts) and 404s.
 *
 * WHAT THIS DOES NOT TOUCH (the NEW Ripple portfolio — a different feature):
 *   - `/dashboard/portfolio`  the creator's portfolio settings editor
 *   - `/api/portfolio/profile`  that editor's API
 *   - `/portfolio/<slug>`     the public creator portfolio page
 *     (both render the marketplace CreatorPublicProfile, not a generated site)
 *   - the "Portfolio" sidebar row, which points at `/dashboard/portfolio`
 *
 * This replaces the old `PORTFOLIO_MAKER_ENABLED` env flag. It is deliberately
 * a hard-coded constant and not an env read: an env var set on one deploy
 * target would silently un-retire the feature.
 */
export const PORTFOLIO_BUILDER_ENABLED = false;
