/**
 * Portfolio object keys: the ONE place their shape is minted and validated.
 *
 * ── Why this module exists ───────────────────────────────────────────────────
 * Every org and every visitor shares ONE S3 bucket. `createSignedDownloadUrl`
 * and `deleteStorageObject` sign or destroy whatever key they are handed, so a
 * client-supplied string that reaches a key column is a cross-tenant read and,
 * on any row a delete path later sweeps, an unrecoverable cross-tenant delete.
 * The defence is never "the caller is authorised" — it is "the KEY is one this
 * caller could have minted". Authorising the actor is not authorising the
 * operand.
 *
 * The portfolio family had FOUR doors onto two key columns and they disagreed:
 *
 *   `app/api/admin/portfolio-builder/brands/route.ts`  POST  checked a prefix
 *                                                     PATCH checked NOTHING
 *   `app/api/admin/portfolio-brands/route.ts`          POST  checked NOTHING
 *   (its older twin)                                   PATCH checked NOTHING
 *
 * A guard that only some writers call is not a guard, and a prefix test on its
 * own is not enough either: `portfolio-assets/` is satisfied by
 * `portfolio-assets/../community-courses/<victim>/<lesson>/<uuid>.mp4`, which
 * S3 stores literally but which a normalising client, CDN or future rewrite can
 * collapse back out of the prefix. So the validators here pin the WHOLE key —
 * prefix plus an exact `<id>.<ext>` remainder with no separator, dot-segment or
 * wildcard surviving — exactly as `isLessonUploadPath` does for lessons.
 *
 * ── The residual, stated plainly ─────────────────────────────────────────────
 * `portfolio-assets/` is a FLAT namespace with no per-portfolio or per-user
 * segment, and its minting route (`app/api/portfolio/upload-url`) is
 * unauthenticated (IP rate-limited only). So these predicates prove a key is
 * SHAPED like a portfolio asset, not that it belongs to THIS submitter — the
 * only thing separating two submitters' assets is that a cuid2 is not
 * guessable. That is a namespace design gap, not something a validator can
 * close; fixing it means minting under `portfolio-assets/<portfolioId>/` and
 * backfilling. Filed rather than silently papered over. What these predicates
 * DO close is the far worse case: naming a key in some OTHER feature's prefix
 * entirely.
 */

/** Everything portfolio-related lives under this one prefix. */
export const PORTFOLIO_ASSET_PREFIX = "portfolio-assets/";

/** Admin-curated brand logos get their own sub-prefix under it. */
export const PORTFOLIO_BRAND_LOGO_PREFIX = `${PORTFOLIO_ASSET_PREFIX}brand-logos/`;

/**
 * `<cuid2>.<ext>` — nothing else.
 *
 * `createId()` emits 24 lowercase alphanumerics; the range is widened a little
 * so a future cuid2 length setting does not silently invalidate every new
 * upload, and no narrower because a 1-character "id" is not one. The extension
 * mirrors what `extFor()` can produce in the minting routes.
 */
const PORTFOLIO_OBJECT_NAME = /^[a-z0-9]{16,32}\.[a-z0-9]{1,10}$/i;

/** The key `app/api/portfolio/upload-url` mints for a submitted asset. */
export function portfolioAssetKey(id: string, ext: string): string {
  return `${PORTFOLIO_ASSET_PREFIX}${id}.${ext}`;
}

/** The key `app/api/admin/portfolio-builder/brands/upload-url` mints. */
export function portfolioBrandLogoKey(id: string, ext: string): string {
  return `${PORTFOLIO_BRAND_LOGO_PREFIX}${id}.${ext}`;
}

/**
 * Is this a key `portfolio-assets/` could have minted for a submitted asset?
 *
 * Brand logos are deliberately NOT accepted: they live one segment deeper, are
 * admin-curated, and a submission has no business naming one.
 */
export function isPortfolioAssetPath(path: unknown): path is string {
  if (typeof path !== "string") return false;
  if (!path.startsWith(PORTFOLIO_ASSET_PREFIX)) return false;
  return PORTFOLIO_OBJECT_NAME.test(path.slice(PORTFOLIO_ASSET_PREFIX.length));
}

/** Is this a key the brand-logo upload route could have minted? */
export function isPortfolioBrandLogoPath(path: unknown): path is string {
  if (typeof path !== "string") return false;
  if (!path.startsWith(PORTFOLIO_BRAND_LOGO_PREFIX)) return false;
  return PORTFOLIO_OBJECT_NAME.test(path.slice(PORTFOLIO_BRAND_LOGO_PREFIX.length));
}

/**
 * The 403 body every portfolio key writer returns on a rejection.
 *
 * Identical wording to the lesson routes' rejection on purpose: a writer whose
 * error differs from its siblings teaches an attacker which door is which.
 */
export const INVALID_PORTFOLIO_PATH_ERROR = "Invalid upload path";
