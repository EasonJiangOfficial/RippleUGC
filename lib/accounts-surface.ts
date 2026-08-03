/**
 * Where the "connected accounts" surface lives.
 *
 * There is no `/accounts` ROUTE any more. The Auto Poster redesign
 * (docs/plans/auto-poster-redesign-prd.md §4, D5/D6) deleted the standalone
 * page and moved connect / reconnect / disconnect into a MODAL hosted by the
 * Auto Poster at `/posts/create`. The modal opens when the URL carries
 * `?accounts=1`.
 *
 * This module exists because the old path was hard-coded in TEN places across
 * four OAuth providers (start routes, callbacks, and two shared libs). A
 * literal-by-literal sweep is exactly how a repoint goes half-done and a
 * completed connect lands on a 404 — a failure that only shows up in
 * production, never in CI. One constant, imported everywhere, makes that
 * impossible; `__tests__/oauth-accounts-return-path.test.ts` enforces it by
 * scanning the source of every OAuth route and shared lib for a bare
 * `"/accounts"`.
 *
 * IMPORTANT — the path carries a query string. Two consequences:
 *   1. Every caller that appends `?success=…` / `?error=…` must pick its
 *      separator with `base.includes("?") ? "&" : "?"`. All of them already
 *      did (they had to support `/campaigns/<id>` returns), so this was safe
 *      to change.
 *   2. `safeWizardReturnUrl` matches an EXACT path against an allow-list after
 *      splitting on `[?#]`, so the allow-list entry is the PATHNAME
 *      ({@link ACCOUNTS_SURFACE_PATHNAME}), not the full value.
 */

/** Pathname of the page that hosts the accounts modal. */
export const ACCOUNTS_SURFACE_PATHNAME = "/posts/create";

/** Query param that makes {@link ACCOUNTS_SURFACE_PATHNAME} open the modal. */
export const ACCOUNTS_SURFACE_PARAM = "accounts";

/**
 * The full link/redirect target that opens the accounts modal. This is the
 * replacement for every former `"/accounts"` literal.
 */
export const ACCOUNTS_SURFACE_PATH = `${ACCOUNTS_SURFACE_PATHNAME}?${ACCOUNTS_SURFACE_PARAM}=1`;
