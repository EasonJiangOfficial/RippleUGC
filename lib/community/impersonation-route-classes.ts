/**
 * IMPERSONATION ("View as") ROUTE-INVENTORY CLASSIFICATION MAP — the checked-in
 * manifest that a filesystem sentinel test asserts is EXHAUSTIVE over every
 * app/api/**\/route.ts. Its job: a NEW route cannot be added without a conscious
 * classification, so an account-data-returning GET can never SILENTLY escape the
 * read-only "View as" scope guard (codex r4 directive F).
 *
 * HOW VIEW-AS WORKS (the boundary this map documents):
 *  - The ONLY mechanism that widens a read to the impersonated creator is
 *    resolveActingUserId() (lib/community/acting-user.ts). A route that does NOT
 *    call it serves the SESSION user's own data, so it can never leak the
 *    impersonated creator's foreign-org data -> classified "exempt".
 *  - middleware.ts (the "hard mutation block") 403s EVERY non-GET /api/* request
 *    (except /api/auth/*) whenever the rc_impersonate cookie is present. So a
 *    route with no GET handler is unreachable under impersonation -> classified
 *    "mutation-only (middleware-blocked)".
 *  - Admin "Log in as" (ADMIN_IMPERSONATION_COOKIE) is a SEPARATE full
 *    session-swap capability (the admin BECOMES the user and sees exactly what
 *    that user sees, by design) — NOT the community/brand view-as lane this map
 *    governs, so it needs no per-route scoping here.
 *
 * CLASSES:
 *  - "scoped-by-relation":            view-as-lane GET that returns connected-
 *      account / platform-post (or account-derived) data, constrained to the
 *      bound org at read time. The NOTE states the exact mechanism and flags any
 *      residual TOCTOU / post-filter concern (self-documenting concern ledger).
 *  - "no-account-data":               view-as-lane GET that returns NO connected-
 *      account / platform-post identity data.
 *  - "mutation-only (middleware-blocked)": route exports no GET handler.
 *  - "exempt: <reason>":              GET route NOT in the view-as acting-user
 *      lane (does not call resolveActingUserId); reason names the auth surface.
 *
 * DO NOT hand-edit for churn: when routes are added/removed, re-run the map's
 * generator intent (classify.mjs signals) and reconcile. The sentinel test
 * (route-inventory.sentinel.test.ts) fails RED on any drift in EITHER direction.
 */

export type ImpersonationRouteClass =
  | "scoped-by-relation"
  | "no-account-data"
  | "mutation-only (middleware-blocked)"
  | `exempt: ${string}`;

/**
 * Every app/api/**\/route.ts (path relative to repo root) -> its view-as class.
 *
 * TOMBSTONE (2026-08-08): SIXTEEN entries were removed here when the in-app
 * warmup product was deleted — the auto-warmup toggle, the warmup Stripe
 * checkout, the VA runsheet + calendar feed (`/api/va/today`,
 * `/api/va/calendar/[token]`, `/api/va/calendar-url`), the VA warmup queue and
 * its claim/complete routes, the per-creator warmup route, the warmup-QA
 * surfaces, and the VA dashboard/performance reads (all warmup metrics). The
 * sentinel test below is a BIJECTION against the on-disk route tree, so these
 * had to come out in the same change — a stale entry is RED by design.
 */
export const IMPERSONATION_ROUTE_CLASSES: Readonly<
  Record<string, ImpersonationRouteClass>
> = {
  "app/api/cron/worker-observer/route.ts": "exempt: exact service-only CRON_SECRET authentication; no session or account data",
  "app/api/accounts/[id]/cookies/route.ts": "exempt: session-user's OWN connected accounts (requireSession self-scope; not resolveActingUserId)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/accounts/[id]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/accounts/[id]/sync/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/accounts/[id]/tiktok-creator-info/route.ts": "exempt: session-user's OWN connected accounts (requireSession self-scope; not resolveActingUserId)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/accounts/route.ts": "exempt: session-user's OWN connected accounts (requireSession self-scope; not resolveActingUserId)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/accounts/sync-from-pfm/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/alerts/[id]/resolve/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/alerts/aggregate/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/alerts/count/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/alerts/rates/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/admins/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // FULL-admin-only grant/revoke of scoped admin capabilities; never resolves an acting user
  "app/api/admin/alerts/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/alerts/summary/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/brand-billing/invoice/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/brand-billing/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/brands/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/campaigns/[id]/absorb/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/campaigns/[id]/connected-accounts/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET is gated on requireAdmin (which never resolves an act-as swap) and does not call resolveActingUserId; it returns admin-connect ATTRIBUTION rows (ids + timestamps) for one campaign, never token/credential fields
  "app/api/admin/campaigns/[id]/link-creators/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/campaigns/[id]/logo/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/campaigns/[id]/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/campaigns/[id]/swello-mapping/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // Both handlers require boosted-accounts.attach; GET never resolves an acting-user swap.
  "app/api/admin/campaigns/boosted/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; returns only campaign id/name/owner label for LIVE boosted campaigns, never a creator's tokens or credentials
  "app/api/admin/campaigns/group/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/campaigns/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/costs/per-user/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/costs/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/credit-calculator/route.ts": "exempt: full-admin-only private economics (bare requireAdmin; not the view-as acting-user lane)", // GET returns Ripple direct-cost and contribution data only after the real full-admin session guard; it never resolves an acting creator
  "app/api/admin/credits/[userId]/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET is gated on requireAdmin (which never resolves an act-as swap) and does not call resolveActingUserId; it returns ONE named user's Hyper Credits balance + ledger for the operator, never a connected-account token or credential. POST posts an audited ADJUSTMENT and is additionally blocked for a view-as session by the non-GET middleware rule
  "app/api/admin/creator-roadmap/adopt-course/route.ts": "mutation-only (middleware-blocked)", // POST-only (clones a platform course into the creator-roadmap step tree); no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/creator-roadmap/material/route.ts": "mutation-only (middleware-blocked)", // POST-only (mints the empty platform-org Lesson a creator-roadmap step hangs its uploaded material on); no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/creators/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/debug-requests/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/edit-escalations/[id]/route.ts": "mutation-only (middleware-blocked)", // PATCH only (admin triages ONE editor escalation); no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/edit-escalations/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves Ripple's editor-escalation queue (every org, plus the brandId-null rows that have no org inbox); returns no connected-account/platform-post data and cannot widen to the impersonated creator
  "app/api/admin/edit-jobs/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> read-only ScheduledPost editing-lane list for admins, never the acting creator's connected-account data
  "app/api/admin/editors/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> lists EditorProfile applications, never any creator's connected-account data
  "app/api/admin/escrow/[brandId]/adjust/route.ts": "mutation-only (middleware-blocked)", // POST-only (the audited manual adjustment); no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/escrow/[brandId]/debt/repay/route.ts": "mutation-only (middleware-blocked)", // U6 fast-follow (H12) — POST-only (brand-debt repayment); no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/escrow/[brandId]/freeze/route.ts": "mutation-only (middleware-blocked)", // U6 fast-follow (H12) — POST-only; no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/escrow/[brandId]/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/escrow/[brandId]/unfreeze/route.ts": "mutation-only (middleware-blocked)", // U6 fast-follow (H12) — POST-only; no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/escrow/proposals/[proposalId]/approve/route.ts": "mutation-only (middleware-blocked)", // U6 fast-follow (H12) — POST-only (the second-approver proposal queue); no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/escrow/proposals/[proposalId]/reject/route.ts": "mutation-only (middleware-blocked)", // U6 fast-follow (H12) — POST-only; no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/escrow/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/feedback/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/impersonate/exit/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/impersonate/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/impersonate/status/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/inspiration/backfill-mediaurls/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/inspiration/bulk-enrich-creators/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/inspiration/discover-formats/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/inspiration/popular-review/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> lists PublicCreator corpus rows, never any user's own data
  "app/api/admin/inspiration/popular/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/inspiration/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/inspiration/seed-trend-from-creators/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/inspiration/sync-group-inspiration/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/inspiration/sync-popular-creators/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/invoices/[id]/issue/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/invoices/[id]/mark-paid/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/invoices/[id]/pdf/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/invoices/[id]/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/invoices/[id]/void/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/invoices/prefill/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/invoices/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/niches/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/partner-calls/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET is gated on requireAdmin (which never resolves an act-as swap) and does not call resolveActingUserId; it returns campaign id/name/owner label for LIVE boosted campaigns still missing an account, never a creator's tokens or credentials
  "app/api/admin/payout-treasury/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/payout-treasury/verify/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/portfolio-brands/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/portfolio-builder/brands/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/portfolio-builder/brands/upload-url/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/portfolio-builder/overview/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/portfolio-builder/portfolios/[id]/brief/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/portfolio-builder/portfolios/[id]/logs/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/portfolio-builder/portfolios/[id]/owner/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/portfolio-builder/portfolios/[id]/regenerate/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/portfolio-builder/portfolios/[id]/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/portfolio-builder/settings/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/portfolios/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/referrals/[id]/invalidate/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/referrals/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/referrals/settings/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/scrape-smoke/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/settings/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/trending-formats/[id]/videos/[videoId]/refetch/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/trending-formats/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/usage/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/email-outbox/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> lists EmailOutbox rows by status for an admin; cannot widen to the impersonated creator
  "app/api/admin/users/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/worker-status/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/agent/route-intent/route.ts": "mutation-only (middleware-blocked)", // no GET handler; POST-only classifier, middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/auth/2fa/start/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/auth/2fa/verify/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/auth/[...nextauth]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/auth/change-password/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/auth/clear-impersonation/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/auth/forgot-password/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/auth/instagram-deauth/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/auth/instagram-delete/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/auth/register/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/auth/resend-verification/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/auth/reset-password/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/auth/verify-email/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/become-editor/route.ts": "exempt: session-user's OWN editor application (requireSession self-scope; not resolveActingUserId)", // GET does not call resolveActingUserId -> serves the session user's own EditorProfile row; cannot widen to the impersonated creator
  "app/api/brand/alerts/[id]/dismiss/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/alerts/[id]/ping-discord/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/alerts/[id]/read/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/alerts/digest/creators/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/alerts/digest/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/alerts/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/approval/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/campaign/regenerate-code/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/campaign/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/campaigns/[id]/documents/[docId]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/campaigns/[id]/documents/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/campaigns/[id]/invite/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/campaigns/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/creator-shares/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/creators/[id]/cadence/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/creators/[id]/digest/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/creators/[id]/digest/test/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/creators/[id]/info/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/creators/[id]/latest-posts/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/creators/[id]/top-videos/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/creators/[id]/matching/[groupId]/link/[linkId]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/creators/[id]/matching/[groupId]/link/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/creators/[id]/matching/create/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/creators/[id]/matching/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/creators/[id]/matching/unmatched/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/creators/[id]/payment-override/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/creators/[id]/payout-info/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/creators/[id]/roadmap/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/creators/[id]/roadmap/steps/[stepId]/check/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/creators/[id]/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/creators/[id]/todos/[todoId]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/creators/[id]/todos/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/creators/[id]/videos/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/creators/[id]/weekly-goals/[goalId]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/creators/[id]/weekly-goals/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/creators/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/dashboard-leaderboard/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/dashboard/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/delete/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/escrow/deposit/[id]/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/escrow/deposit/preview/route.ts": "mutation-only (middleware-blocked)", // POST only (fee preview); no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/escrow/deposit/route.ts": "mutation-only (middleware-blocked)", // POST only (create a deposit); no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/escrow/ledger/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/escrow/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/export/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/impersonate/[creatorId]/route.ts": "mutation-only (middleware-blocked)", // POST starts a view-as session; no GET; middleware blocks it once a session cookie is present
  "app/api/brand/integrations/paypal/oauth/callback/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/integrations/paypal/oauth/start/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/integrations/paypal/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/integrations/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/integrations/wise/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/invites/[id]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/invites/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/latest-posts/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/leaderboard/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/logo/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/maturity-payments/[id]/payout/paypal/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/maturity-payments/[id]/payout/wise/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/maturity-payments/[id]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/maturity-payments/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/messaging/[platform]/available-channels/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/messaging/[platform]/channels/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/messaging/[platform]/feedback-channel/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/messaging/discord/alert-routing/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/messaging/discord/manual/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/messaging/discord/send-digest-now/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/messaging/discord/trending-feed/retry/route.ts": "mutation-only (middleware-blocked)", // POST-only ("Retry now"); no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/messaging/discord/trending-feed/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator; same pattern as the alert-routing/wins-channel siblings
  "app/api/brand/messaging/discord/wins-channel/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/monthly-downloads/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/overview/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/pay-cycles/[id]/cancel/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/pay-cycles/[id]/close/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/pay-cycles/[id]/funding-preview/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/pay-cycles/[id]/maturity-settle/route.ts": "mutation-only (middleware-blocked)", // POST only (brand confirms/retries a cycle payout maturity-window top-up); no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/pay-cycles/[id]/refresh-views/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/pay-cycles/[id]/retry-wise-batch/route.ts": "mutation-only (middleware-blocked)", // POST only (retry a Wise payout batch); no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/pay-cycles/[id]/roster/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/pay-cycles/[id]/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/pay-cycles/[id]/snapshot/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/pay-cycles/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/payments/[id]/payout/paypal/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/payments/[id]/payout/wise/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/payments/[id]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/payments/[id]/remind/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/payments/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/payout-method/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/members/[creatorId]/payout-rail/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // PATCH only (mutation — blocked outright by the middleware impersonation write-wall); OWNER-only + act-as guarded; writes the SESSION brand's own membership row
  "app/api/brand/posting-calendar/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/posts/[id]/exclude/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/posts/[id]/irrelevant/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/posts/[id]/match/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/posts/[id]/override/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/posts/[id]/review-link/cancel/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/posts/[id]/review-link/route.ts": "mutation-only (middleware-blocked)", // no GET handler (POST mint/rotate + DELETE revoke); middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/posts/[id]/thumbnail/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/posts/[id]/unmatch/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/refresh/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/settings/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/team/[id]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/brand/team/editor-assignments/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/team/editors/[editorId]/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/team/editors/overview/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/team/invite-link/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/team/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/team/va-assignments/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/team/vas/[vaId]/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/team/vas/[vaId]/shift/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/team/vas/overview/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/top-creators/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/brand/top-videos/route.ts": "exempt: brand-portal real session (requireBrandSession; not view-as acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/campaigns/[id]/accounts/[accountId]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/campaigns/[id]/accounts/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/campaigns/[id]/analytics/route.ts": "scoped-by-relation", // single-campaign guard (sessionControlsCampaign) + participant existence check; campaign authorized by its CURRENT brandId/master relation
  "app/api/campaigns/[id]/archive/route.ts": "mutation-only (middleware-blocked)", // POST/DELETE archive; no GET
  "app/api/campaigns/boost-quote/route.ts": "exempt: session-user boost allowance quote (requireCreatorWithPlan, no acting-user widening)",
  "app/api/posts/[id]/editor-contact/route.ts": "exempt: session-user owned post editor contact (requireCreatorWithPlan and post ownership fence)",
  "app/api/campaigns/[id]/boost/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // GET/POST/DELETE boosting. Uses requireCreatorWithPlan (requireSession + effectivePlan), NOT resolveActingUserId, so it serves the SESSION user's own campaign and cannot widen to the impersonated creator — deliberate: boosting spends the session user's credits, and a leader "viewing as" a member must never be able to charge that member the monthly boost price (30 credits, lib/credits/rates.ts). The GET quote returns the session user's own entitlement/balance and no connected-account or post identity at all; the mutations are additionally middleware-blocked under a view-as cookie.
  "app/api/campaigns/[id]/click/route.ts": "no-account-data", // GET returns click-tracking redirect target; no account/post identity
  "app/api/campaigns/[id]/documents/route.ts": "no-account-data", // campaign documents (files); no account/post identity
  "app/api/campaigns/[id]/drive-watch/route.ts": "scoped-by-relation", // GET intersects postToAccountIds with accounts on org-controlled campaigns via connectedAccountScopeWhere at read time (r4 directive C); mutations middleware-blocked
  "app/api/campaigns/[id]/feedback/route.ts": "scoped-by-relation", // targets.where.connectedAccount.campaignId.in = programCampaignIds relation predicate; single-campaign guard
  "app/api/campaigns/[id]/inspiration/[sourceId]/retry/route.ts": "mutation-only (middleware-blocked)", // POST-only re-enqueue of an errored source; no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/campaigns/[id]/inspiration/[sourceId]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/campaigns/[id]/inspiration/[sourceId]/scrape/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/campaigns/[id]/inspiration/niche-videos/route.ts": "no-account-data", // library TrendVideo/PublicCreatorVideo rows in the campaign's niche; no connected-account identity. Same tenant guard as the sibling inspiration GET (ownership + sessionControlsCampaign).
  "app/api/campaigns/[id]/inspiration/route.ts": "no-account-data", // inspiration sources on the campaign; no connected-account identity
  "app/api/campaigns/[id]/inspiration/scrape-all/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/campaigns/[id]/leaderboard/route.ts": "scoped-by-relation", // single-campaign guard (sessionControlsCampaign) + participant existence check
  "app/api/campaigns/[id]/logo/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/campaigns/[id]/program-leaderboard/route.ts": "scoped-by-relation", // connectedAccount.campaignId.in relation predicate on BOTH the creator.connectedAccounts serialization AND the targets viewCount aggregation (r4 directive B)
  "app/api/campaigns/[id]/refresh-views/route.ts": "scoped-by-relation", // single-campaign guard (sessionControlsCampaign) before syncing the campaign's connected accounts
  "app/api/campaigns/[id]/route.ts": "scoped-by-relation", // scheduledPosts.targets constrained by connectedAccount relation predicate (r4 directive A); single-campaign guard
  "app/api/campaigns/[id]/stats/route.ts": "scoped-by-relation", // single-campaign guard + connectedAccount.campaignId predicates on the platformPost aggregates
  "app/api/campaigns/[id]/videos/[videoId]/route.ts": "scoped-by-relation", // single-campaign guard; accountIds materialized from the authorized campaign's nested connectedAccounts (CONCERN: separate post read = residual finding-3-class window; out of r4 directive-A scope)
  "app/api/campaigns/[id]/videos/[videoId]/view-history/route.ts": "scoped-by-relation", // byte-identical resolution to the sibling videos/[videoId] route above: single-campaign guard + accountIds from the authorized campaign's nested connectedAccounts
  "app/api/campaigns/[id]/videos/earnings/route.ts": "scoped-by-relation", // single-campaign guard; platformPost read filtered by connectedAccount.campaignId relation
  "app/api/campaigns/[id]/videos/route.ts": "scoped-by-relation", // single-campaign guard; accountIds materialized from the authorized campaign's nested connectedAccounts (CONCERN: separate post read = residual finding-3-class window; out of r4 directive-A scope)
  "app/api/campaigns/boosted-picker/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // GET/POST the one-time boosted-slot picker. Uses requireCreatorWithPlan (requireSession + effectivePlan), NOT resolveActingUserId, so it serves the SESSION user's own campaigns and entitlement and cannot widen to the impersonated creator — same reasoning as the sibling [id]/boost route this one wraps: selecting a campaign spends the session user's own included slots (or is refused), never a viewed-as member's. The GET returns the session user's own campaign list + entitlement, no connected-account or post identity; POST calls boostCampaign per selected id, which is itself session-scoped.
  "app/api/campaigns/connect/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/campaigns/joinable/[id]/join/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/campaigns/joinable/[id]/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // join-wizard entry PREVIEW GET returns the joinable master's public join-card config (name/color/pay); requireSession self-scope, not resolveActingUserId -> no connected-account/platform-post data, cannot widen to the impersonated creator
  "app/api/campaigns/joinable/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/campaigns/limit/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/campaigns/reconcile/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/campaigns/route.ts": "scoped-by-relation", // campaign list constrained by filterSessionControlledCampaigns (relation-based org-ownership resolution)
  "app/api/client-errors/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/communities/[id]/route.ts": "no-account-data", // community metadata; no account/post identity
  "app/api/community/[communityId]/members-view/route.ts": "scoped-by-relation", // communityId === scopeOrgId guard; member video/view aggregates scoped to the bound community's members (aggregation in lib/community/member-view/*)
  "app/api/community/[communityId]/opportunities/[id]/applications/route.ts": "mutation-only (middleware-blocked)", // POST only (member applies to an opportunity); no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/[communityId]/opportunities/applications/mine/route.ts": "no-account-data", // view-as lane (requireCommunityMemberForOpportunities -> resolveActingUserId + CJ-7 reconcile to the bound community); returns the acting member's OWN opportunity applications, no connected-account/platform-post identity
  "app/api/community/[communityId]/opportunities/route.ts": "no-account-data", // view-as lane (requireCommunityMemberForOpportunities -> resolveActingUserId + CJ-7 reconcile to the bound community); GET lists the bound community's opportunities, no connected-account/platform-post identity (POST middleware-blocked)
  "app/api/community/[communityId]/resources/route.ts": "no-account-data", // view-as lane (requireCommunityMember -> resolveActingUserId + CJ-7 reconcile to the bound community); GET lists the bound community's resource library, no connected-account/platform-post identity (GET only)
  "app/api/community/[communityId]/student-view/route.ts": "mutation-only (middleware-blocked)", // POST only; starts a read-only self-scoped "Student view" preview (own/staffed community only, no nesting under view-as or admin act-as). No GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/alerts/[id]/dismiss/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/alerts/[id]/ping-discord/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/alerts/[id]/read/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/alerts/digest/creators/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId (requireCommunityLeader) -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/alerts/digest/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId (requireCommunityLeader) -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/alerts/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/campaign-options/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId (requireCommunityLeader) -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/courses/[id]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/courses/lessons/[id]/finish/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/courses/lessons/[id]/multipart/abort/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/courses/lessons/[id]/multipart/complete/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/courses/lessons/[id]/multipart/create/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/courses/lessons/[id]/multipart/sign/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/courses/lessons/[id]/play/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/courses/lessons/[id]/progress/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/courses/lessons/[id]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/courses/lessons/[id]/upload-url/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/courses/lessons/reorder/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/courses/lessons/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/courses/modules/[id]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/courses/modules/reorder/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/courses/modules/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/courses/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/creator-shares/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/creators/[id]/digest/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId (requireCommunityLeader) -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/creators/[id]/digest/test/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/creators/[id]/info/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/creators/[id]/latest-posts/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId (requireCommunityLeader) -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/creators/[id]/top-videos/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId (requireCommunityLeader) -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/creators/[id]/roadmap/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/creators/[id]/roadmap/steps/[stepId]/check/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/creators/[id]/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/creators/[id]/todos/[todoId]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/creators/[id]/todos/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/creators/[id]/weekly-goals/[goalId]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/creators/[id]/weekly-goals/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/creators/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/dashboard-leaderboard/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/dashboard/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/editor-productivity/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/impersonate/[creatorId]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/impersonate/exit/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/impersonate/status/route.ts": "no-account-data", // returns whether a view-as session is active; no account/post identity
  "app/api/community/invites/regenerate-code/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/invites/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/latest-posts/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/leaderboard/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/member/course/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)",
  "app/api/community/member/recorded-calls/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // Course twin (kind=RECORDED_CALLS); same shape as member/course above - no resolveActingUserId, serves the session user's own data // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/member/progress-log/[id]/route.ts": "mutation-only (middleware-blocked)", // PATCH/DELETE only (member edits/deletes their own entry); no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/member/progress-log/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data (self-report progress log, aggregated across their communities); cannot widen to the impersonated creator
  "app/api/community/member/resources/route.ts": "no-account-data", // GET student library via requireCommunityMember; folders/files only, no connected-account or platform-post identity
  "app/api/community/member/roadmap-summaries/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/member/roadmap/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/member/todos/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/member/weekly-goals/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/opportunities/[id]/applications/[appId]/route.ts": "mutation-only (middleware-blocked)", // PATCH only (leader decides an application); no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/opportunities/[id]/applications/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId (requireCommunityLeader) -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/opportunities/[id]/image/route.ts": "no-account-data", // GET is the view-as lane: the leader branch misses for a view-as viewer, so it falls to requireCommunityMemberForOpportunities -> resolveActingUserId + the CJ-7 reconcile against the ROW'S OWN communityId. It redirects to the opportunity's image and returns no connected-account/platform-post identity (POST/DELETE middleware-blocked)
  "app/api/community/opportunities/[id]/route.ts": "mutation-only (middleware-blocked)", // PATCH/DELETE only (leader edits/removes an opportunity); no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/opportunities/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId (requireCommunityLeader) -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/overview/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/posting-calendar/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/refresh/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/roadmap/overview/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/roadmap/progress/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/roadmap/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/roadmap/steps/[id]/check/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/roadmap/steps/[id]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/roadmap/steps/reorder/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/roadmap/steps/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/roadmap/weeks/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/self-todos/[id]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/self-todos/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/settings/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/student-view/exit/route.ts": "mutation-only (middleware-blocked)", // POST only; ends the "Student view" session (exempt from the read-only wall as the student-view exit path); no GET handler
  "app/api/community/student-view/status/route.ts": "exempt: student-view session status (cookie read + resolveStudentView re-verification against the LIVE session user; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session's own preview state; cannot widen to the impersonated creator
  "app/api/community/team/[id]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/team/editor-assignments/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session org's own editor roster; cannot widen to the impersonated creator
  "app/api/community/team/editors/[editorId]/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/team/editors/overview/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/team/invite-link/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/team/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/team/va-assignments/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session org's own VA roster; cannot widen to the impersonated creator
  "app/api/community/team/vas/[vaId]/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/team/vas/overview/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/todos/[id]/check/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/top-videos/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/community/weekly-goals/[id]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/community/weekly-goals/route.ts": "exempt: community leader/session surface (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/contact/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/credits/balance/route.ts": "exempt: creator self-session (not view-as acting-user lane)", // GET resolves the session user via requireCreatorWithPlan (requireSession) and does not call resolveActingUserId -> serves the session user's own Hyper Credits balance; cannot widen to the impersonated creator, and it returns NO connected-account / platform-post identity data
  "app/api/credits/ledger/route.ts": "exempt: creator self-session (not view-as acting-user lane)", // GET resolves the session user via requireCreatorWithPlan (requireSession) and does not call resolveActingUserId -> serves the session user's own credit statement; it accepts NO user/account id parameter of any kind, so it cannot widen to the impersonated creator, and it returns NO connected-account / platform-post identity data
  "app/api/credits/packs/route.ts": "exempt: creator self-session (not view-as acting-user lane)", // GET resolves the session user's PLAN via requireCreatorWithPlan (requireSession) and never calls resolveActingUserId; it returns the pack table filtered by which Stripe price env vars are set, plus a purchasable boolean derived from the session plan — no connected-account / platform-post identity data, no balance, no user-scoped row of any kind
  "app/api/credits/topup/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie, and the route additionally calls guardAdminImpersonation (billing mutations are blocked under admin act-as)
  "app/api/creator/brand-payout-info/[brandId]/route.ts": "exempt: creator self-session (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/creator/brand-payout-info/route.ts": "exempt: creator self-session (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/creator/dashboard-block-visibility/route.ts": "exempt: creator self-session (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/creator/editing-queue/[id]/withdraw/route.ts": "no-account-data", // POST; requireSession (NOT the acting user) so it can only ever act on the SESSION user's own post, and the middleware 403s every non-GET under View-as anyway. Writes creativePhase/editorState only: no connected account, no platform post, no metric.
  "app/api/creator/editing-queue/request-editor/route.ts": "no-account-data", // POST; requireSession only, and 403d under View-as by the non-GET rule. Notifies the org's assigning seats that a creator is waiting; carries the creator's display name and nothing else.
  "app/api/creator/editing-queue/route.ts": "scoped-by-relation", // calls resolveActingUserId -> under View-as serves the IMPERSONATED creator's editing queue (a verified current member of the bound org); off-impersonation byte-identical to requireSession. Data is the acting creator's OWN ScheduledPost rows plus their editor's display name; carries NO connected-account identity data.
  "app/api/creator/editors/route.ts": "exempt: creator self-session (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/creator/inquiries/[id]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/creator/inquiries/route.ts": "exempt: creator self-session (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/creator/onboarding-roadmap/rollout-seen/route.ts": "mutation-only (middleware-blocked)",
  "app/api/creator/onboarding-roadmap/route.ts": "scoped-by-relation", // now calls resolveActingUserId -> under View-as serves the IMPERSONATED creator's roadmap (a verified current member of the bound org); off-impersonation byte-identical to requireSession. Data is account-DERIVED (campaign/drive/accounts/plan/publish completion counts) scoped to the acting creator; carries NO connected-account identity (username/platform) data.
  // ═══ THE FOUR CREATOR STEP-VIDEO ROUTES (2026-09-04) ══════════════════════
  // Owner: *"The video should be gated sequentially to make sure that they
  // can't watch ahead."* All four resolve the acting user and then read THAT
  // creator's own roadmap to decide whether the step is current/done/locked.
  //
  // The GET mirrors the roadmap route directly above: under View-as it serves
  // the impersonated creator's own step material, which is a lesson in the
  // PLATFORM org's course — no connected-account identity anywhere near it.
  //
  // The three POSTs are writes and are blocked by middleware under View-as;
  // `refuseImpersonatedWrite` / the complete route's own `acting.impersonating`
  // check is the second lock on that door, stated where the write happens,
  // because the failure it prevents (a leader's idle scrubbing marking a
  // creator's video watched) is silent and unattributable.
  "app/api/creator/onboarding-roadmap/steps/[stepId]/video/play/route.ts": "scoped-by-relation",
  "app/api/creator/onboarding-roadmap/steps/[stepId]/video/progress/route.ts":
    "mutation-only (middleware-blocked)",
  "app/api/creator/onboarding-roadmap/steps/[stepId]/video/finish/route.ts":
    "mutation-only (middleware-blocked)",
  "app/api/creator/onboarding-roadmap/steps/[stepId]/complete/route.ts":
    "mutation-only (middleware-blocked)",
  "app/api/creator/partner-call/route.ts": "exempt: creator self-session (not view-as acting-user lane)", // V2 forced onboarding gate — the SELF-ATTESTED partner-call marker. GET/POST/DELETE all use requireSession self-scope and never call resolveActingUserId, so a view-as session reads and writes only its OWN row; POST/DELETE are mutations and are middleware-blocked under a view-as cookie anyway. Returns a boolean gate state + a timestamp, never any connected-account identity data.
  "app/api/creator/payout-account/onboarding/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/creator/payout-account/route.ts": "exempt: creator self-session (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/creator/payout-rail/[brandId]/route.ts": "exempt: creator self-session (not view-as acting-user lane)", // GET/PATCH do not call resolveActingUserId -> serve/write only the session user's own BrandMembership.payoutRailOverride row; cannot widen to the impersonated creator. No connected-account/platform-post data returned.
  "app/api/creator/preferred-editor/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/creator/programs/route.ts": "no-account-data", // view-as lane (resolveActingUserId); returns program-membership org rows (id/name/orgType/roadmapEnabled/opportunitiesEnabled) for the Sidebar's creator-program dropdown, no connected-account/platform-post identity. Additionally short-circuits to an empty list whenever impersonating:true (never even reads the DB), stricter than this class requires.
  "app/api/creator/referrals/balance/route.ts": "exempt: creator self-session (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/creator/referrals/link/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/creator/referrals/route.ts": "exempt: creator self-session (not view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/creator/referrals/withdraw/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/dashboard/analytics-bands/route.ts": "scoped-by-relation", // connectedAccountScopeWhere relation predicate threaded as accountWhere into aggregateTrends/aggregateContent when impersonating (r4 directive A pattern); creator lens — no brand markedIrrelevantAt filter
  "app/api/dashboard/instagram-insights/route.ts": "scoped-by-relation", // CONCERN: campaign-id POST-FILTER (scopeControlledCampaignIds), fail-closed — NOT the r4 relation predicate; same post-filter class graph-data was flagged for; out of r4 directive-A scope
  "app/api/dashboard/latest-posts/route.ts": "scoped-by-relation", // connectedAccountScopeWhere relation predicate ANDed onto the aggregateLatestPosts account filter (count + page reads) when impersonating (r4 directive A pattern)
  "app/api/dashboard/posting-calendar/route.ts": "scoped-by-relation", // connectedAccountScopeWhere relation predicate ANDed onto the creatorScopedAccount connectedAccount filter when impersonating (r4 directive A pattern), same clause the sibling top-videos/latest-posts reads pin
  "app/api/dashboard/posting-consistency/route.ts": "scoped-by-relation", // CONCERN: campaign-id POST-FILTER (scopeRowAdmission) — NOT the r4 relation predicate; out of r4 directive-A scope. Campaignless rows are ADMITTED under a COMMUNITY scope and denied under a BRAND one (the shared rule), so this is no longer "fail-closed" without qualification.
  "app/api/dashboard/route.ts": "scoped-by-relation", // connectedAccountScopeWhere relation predicate on recentPosts.targets + unifiedLinks.platformPost (r4 directive A); post-filter removed
  "app/api/dashboard/top-videos/route.ts": "scoped-by-relation", // connectedAccountScopeWhere relation predicate ANDed onto the aggregateTopVideos account filter when impersonating (r4 directive A pattern); creator lens — no brand markedIrrelevantAt filter
  "app/api/dashboard/views-by-campaign/route.ts": "scoped-by-relation", // CONCERN: campaign-id POST-FILTER (scopeRowAdmission) — NOT the r4 relation predicate; out of r4 directive-A scope. Campaignless rows are ADMITTED under a COMMUNITY scope and denied under a BRAND one (the shared rule), so this is no longer "fail-closed" without qualification.
  "app/api/discord/link/route.ts": "exempt: session-user's OWN Discord identity link (requireSession self-scope; not resolveActingUserId)", // GET does not call resolveActingUserId -> reads/clears User.discordUserId + discordLinkedAt for the SESSION user only (no id in path or body); cannot widen to the impersonated creator. DELETE is additionally middleware-blocked under a view-as cookie.
  "app/api/drive/folders/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/editing/requests/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // V2 editing marketplace — the CREATOR's own edit requests; GET is scoped to `creatorUserId = session user` (listCreatorEditRequests) and does not call resolveActingUserId, and it returns NO connected-account / platform-post identity data
  "app/api/editing/requests/[id]/add-to-planner/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/editing/requests/[id]/detail/route.ts": "exempt: creator session self-scope; request ID AND creatorUserId point read, no account-derived data",
  "app/api/editing/requests/[id]/delivery/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // `/auto-edit` deliveries page's download link — GET is scoped to `creatorUserId = session user` (requireCreatorWithPlan + a findFirst on id AND creatorUserId), does not call resolveActingUserId, and returns only a short-lived signed S3 URL for the CREATOR's own delivered cut (no connected-account / platform-post identity data)
  "app/api/editing/requests/[id]/route.ts": "mutation-only (middleware-blocked)", // no GET handler (DELETE only); middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/editing/requests/upload-url/route.ts": "mutation-only (middleware-blocked)", // no GET handler (POST/DELETE only); middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/editor/assignments/route.ts": "exempt: editor role surface (middleware-confined; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/editor/note-translation/route.ts": "mutation-only (middleware-blocked)", // POST only; fresh requireEditor queue/planner scope before and after translation, never acting-user scope.
  "app/api/editor/locale/route.ts": "exempt: editor role surface (middleware-confined; not view-as lane)", // GET/PATCH both resolve the caller with requireEditor() and never call resolveActingUserId, so a view-as cookie cannot widen either to an impersonated creator. Reads and writes ONE row's UI language preference: no connected account, no platform post, no metric, no money. PATCH is additionally blocked by the middleware non-GET wall under impersonation.
  "app/api/editor/job-alerts/route.ts": "exempt: editor role surface (middleware-confined; not view-as lane)", // GET counts open jobs in the SESSION editor's own scope via requireEditor/editRequestScopeWhere; PATCH writes only that editor's own emailOnNewJobs preference. No resolveActingUserId, so it cannot widen to an impersonated creator
  "app/api/editor/onboarding/route.ts": "exempt: editor role surface (middleware-confined; not view-as lane)", // v2/editor-discord-join — GET returns the SESSION editor's own onboarding roadmap (getEditorOnboardingRoadmap via requireEditor()'s userId). No resolveActingUserId, so view-as cannot widen it to an impersonated creator; the response is derived entirely from the caller's own PayPal/tax/Discord state.
  "app/api/editor/orgs/join-by-code/route.ts": "exempt: editor role surface (middleware-confined; not view-as lane)", // POST redeems a TeamInvite for the SESSION editor only; the seat is created for their own user id. No resolveActingUserId, so "View as" can never redeem a code on someone else's behalf
  "app/api/editor/creators/[id]/drive-watch/route.ts": "exempt: editor role surface (middleware-confined; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/editor/creators/[id]/stats/route.ts": "exempt: editor role surface (middleware-confined; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/editor/creators/[id]/videos/route.ts": "exempt: editor role surface (middleware-confined; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/editor/earnings/calendar/route.ts": "exempt: editor role surface (middleware-confined; not view-as lane)", // GET does not call resolveActingUserId -> requireEditor() bounds every EditorEarning row to the SESSION editor's own userId, so it cannot widen to an impersonated creator. Carries pay-per-day totals and job counts: no connected account, no platform post, no metric.
  "app/api/editor/dashboard/route.ts": "exempt: editor role surface (middleware-confined; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/editor/jobs/route.ts": "exempt: editor role surface (middleware-confined; not view-as lane)", // GET does not call resolveActingUserId -> requireEditor bounds every row to the SESSION editor's own assigned creatorUserIds, so it cannot widen to the impersonated creator. Carries the client's display name and avatar plus post timestamps: no connected account, no platform post, no metric.
  "app/api/editor/orgs/route.ts": "exempt: editor role surface (middleware-confined; not view-as lane)", // GET does not call resolveActingUserId -> lists orgs open to editor applications plus the SESSION editor's own application rows; carries no connected-account or platform-post data
  "app/api/editor/performance/route.ts": "exempt: editor role surface (middleware-confined; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/editor/planner/route.ts": "exempt: editor role surface (middleware-confined; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/editor/posts/[id]/deliveries/route.ts": "exempt: editor role surface (middleware-confined; not view-as lane)", // GET does not call resolveActingUserId -> fences on requireEditor().creatorUserIds; the editor's OWN outbound files (PostEditDelivery), no connected-account or platform-post data
  "app/api/editor/posts/[id]/edit-assets/route.ts": "exempt: editor role surface (middleware-confined; not view-as lane)", // GET does not call resolveActingUserId -> fences on requireEditor().creatorUserIds; carries no connected-account or platform-post data at all
  "app/api/editor/videos/[id]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/editor/videos/multipart/abort/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/editor/videos/multipart/complete/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/editor/videos/multipart/create/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/editor/videos/presign/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/editor/videos/route.ts": "exempt: editor role surface (middleware-confined; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/editor/withdrawals/route.ts": "exempt: editor role surface (middleware-confined; not view-as lane)", // owner 2026-08-09 ("dont make it automatically then just have it send a notification to my email") — the editor's OWN withdrawal ASK. GET/POST scope to `requireEditor()`'s SESSION userId; POST reads NO request body at all, so neither the recipient nor the amount can be influenced by a caller. No money moves: it inserts a row and enqueues the owner's email.
  "app/api/feedback/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/finances/post-payment/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/finances/route.ts": "scoped-by-relation", // campaigns filtered by filterSessionControlledCampaigns, then accountIds materialized from those campaigns (CONCERN: platformPost read by materialized connectedAccountId set = finding-3-class window; out of r4 directive-A scope)
  "app/api/gamification/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/help/chat/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/help/feedback/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/help/screenshot/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/inspiration/ask/[id]/route.ts": "exempt: inspiration library (session; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/inspiration/ask/proposal/[id]/route.ts": "exempt: inspiration library (session; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own Redis-held Ask proposal (requireMaxUser + owner check); cannot widen to the impersonated creator
  "app/api/inspiration/ask/route.ts": "exempt: inspiration library (session; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/inspiration/format-rankings/route.ts": "exempt: inspiration library (session; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/inspiration/niches/route.ts": "exempt: inspiration library (session; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/inspiration/popular-creators/route.ts": "exempt: inspiration library (session; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/inspiration/search/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/inspiration/transcribe-url/route.ts": "mutation-only (middleware-blocked)", // POST-only (resolves a pasted link into an inspiration row); no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/inspiration/trending-formats/route.ts": "exempt: inspiration library (session; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/inspiration/trending/route.ts": "exempt: inspiration library (session; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/inspiration/video/[id]/insights/route.ts": "exempt: inspiration library (session; not view-as lane)", // GET does not call resolveActingUserId -> serves performance/trending/post-detail/transcript metrics for an already-public inspiration row, scoped to the SESSION user's own request; cannot widen to the impersonated creator
  "app/api/inspiration/video/[id]/play/route.ts": "exempt: inspiration library (session; not view-as lane)", // GET does not call resolveActingUserId -> resolves+redirects to a playable CDN url for the SESSION user's own request, scoped to already-public inspiration rows; cannot widen to the impersonated creator
  "app/api/inspiration/videos/route.ts": "exempt: inspiration library (session; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/invite/[code]/route.ts": "exempt: public capability-token (no session acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/invites/[token]/accept/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/invites/[token]/route.ts": "exempt: public capability-token (no session acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/marketplace/creators/[slug]/inquiries/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/marketplace/creators/route.ts": "exempt: public marketplace surface (not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/marketplace/saved/route.ts": "exempt: public marketplace surface (not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/marketplace/saved/slugs/route.ts": "exempt: public marketplace surface (not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/marketplace/thumbnail/route.ts": "exempt: public marketplace surface (not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/notifications/count/route.ts": "exempt: session-user notifications (self-scope; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/notifications/read/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/notifications/route.ts": "exempt: session-user notifications (self-scope; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/oauth/discord/callback/route.ts": "exempt: OAuth flow (no acting-user widening)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/oauth/discord/link/callback/route.ts": "exempt: OAuth flow (no acting-user widening)", // V2 Discord — per-USER identity link (scope=identify). GET does not call resolveActingUserId; it writes User.discordUserId for the SESSION user only, and refuses a state whose userId does not match the session
  "app/api/oauth/discord/link/route.ts": "exempt: OAuth flow (no acting-user widening)", // V2 Discord — starts the per-user identity link; GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/oauth/discord/route.ts": "exempt: OAuth flow (no acting-user widening)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/oauth/facebook/route.ts": "exempt: OAuth flow (no acting-user widening)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/oauth/google-drive/callback/route.ts": "exempt: OAuth flow (no acting-user widening)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/oauth/google-drive/route.ts": "exempt: OAuth flow (no acting-user widening)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/oauth/instagram/callback/route.ts": "exempt: OAuth flow (no acting-user widening)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/oauth/instagram/debug/route.ts": "exempt: OAuth flow (no acting-user widening)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/oauth/instagram/route.ts": "exempt: OAuth flow (no acting-user widening)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/oauth/post-for-me/callback/route.ts": "exempt: OAuth flow (no acting-user widening)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/oauth/slack/callback/route.ts": "exempt: OAuth flow (no acting-user widening)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/oauth/slack/route.ts": "exempt: OAuth flow (no acting-user widening)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/oauth/tiktok/callback/route.ts": "exempt: OAuth flow (no acting-user widening)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/oauth/tiktok/route.ts": "exempt: OAuth flow (no acting-user widening)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/oauth/youtube/callback/route.ts": "exempt: OAuth flow (no acting-user widening)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/oauth/youtube/route.ts": "exempt: OAuth flow (no acting-user widening)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/org/editor-applications/route.ts": "exempt: org leader/manager surface (requireOrgSession; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the SESSION ORG's own applicant inbox (requireTeamInviteManager on top: a true owner/manager only); returns no connected-account/platform-post data and cannot widen to the impersonated creator
  "app/api/org/escalations/[id]/route.ts": "mutation-only (middleware-blocked)", // PATCH only (triage ONE of the session org's escalations, fenced on brandId in the WHERE); no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/org/escalations/route.ts": "exempt: org leader/manager surface (requireOrgSession; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the SESSION ORG's own editor-escalation inbox (WHERE brandId = the session org; the brandId-null rows belong to Ripple's admin queue and are correctly absent); returns no connected-account/platform-post data and cannot widen to the impersonated creator
  "app/api/org/member-statuses/[id]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/org/member-statuses/route.ts": "exempt: org leader/manager surface (requireOrgSession; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session org's own status definitions; cannot widen to the impersonated creator
  "app/api/org/members/[creatorId]/progress-log/[entryId]/route.ts": "mutation-only (middleware-blocked)", // DELETE only (leader moderation delete); no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/org/members/[creatorId]/progress-log/route.ts": "exempt: org leader/manager surface (requireOrgSession; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session org's own progress-log entries for this member; cannot widen to the impersonated creator
  "app/api/org/members/[creatorId]/reminders/[reminderId]/route.ts": "mutation-only (middleware-blocked)", // PATCH/DELETE only (acknowledge / reschedule-snooze / drop one manager reminder); no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/org/members/[creatorId]/reminders/route.ts": "exempt: org leader/manager surface (requireOrgSession; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the SESSION ORG's reminders about this member, keyed on the (org, creator) BrandMembership id. Org-visible to every team member since 2026-08-09 (the createdByUserId filter was dropped; the column is now attribution only); returns no connected-account/platform-post data and cannot widen to the impersonated creator
  "app/api/org/members/[creatorId]/status/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/org/members/[creatorId]/tracker/route.ts": "mutation-only (middleware-blocked)", // no GET handler (PATCH only — set tracker fields); middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/org/preview-role/exit/route.ts": "mutation-only (middleware-blocked)", // POST only; ends the "Preview as a role" session (exempt from the read-only wall as the preview-exit path); no GET handler
  "app/api/org/preview-role/route.ts": "mutation-only (middleware-blocked)", // POST only; starts a "Preview as a role" session (owner-only, no nesting). No GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/org/preview-role/status/route.ts": "exempt: preview-role session status (cookie read + requireBrandSession org-binding; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session's own preview state; cannot widen to the impersonated creator
  "app/api/org/reminders/due/route.ts": "exempt: org leader/manager surface (requireOrgSession; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the SESSION ORG's due reminders (org-visible to every team member since 2026-08-09; membership.brandId === org.brandId is the ONLY predicate and the whole tenant boundary); returns no connected-account/platform-post data and cannot widen to the impersonated creator
  "app/api/org/nav-visibility/route.ts": "exempt: org leader surface (requireOrgLeader; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> answers which nav rows the SESSION seat's own org has switched off; carries no creator data at all
  "app/api/org/resources/[id]/route.ts": "mutation-only (middleware-blocked)", // PATCH/DELETE only; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/org/resources/folders/[id]/route.ts": "mutation-only (middleware-blocked)", // PATCH/DELETE only; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/org/resources/folders/route.ts": "mutation-only (middleware-blocked)", // POST only; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/org/resources/route.ts": "exempt: org leader surface (requireOrgLeader; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session org's own resource library; cannot widen to the impersonated creator
  "app/api/org/resources/upload-url/route.ts": "mutation-only (middleware-blocked)", // POST only (mints a presigned S3 PUT for the session org's own prefix); middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/org/tracker-phases/[id]/route.ts": "mutation-only (middleware-blocked)", // no GET handler (PATCH/DELETE only); middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/org/tracker-phases/route.ts": "exempt: org leader/manager surface (requireOrgSession; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session org's own tracker-phase definitions; cannot widen to the impersonated creator
  "app/api/platform-posts/[id]/thumbnail/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/portfolio/[id]/brief/route.ts": "exempt: portfolio surface (session or public-token; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/portfolio/[id]/claim/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/portfolio/[id]/custom-domain/route.ts": "exempt: portfolio surface (session or public-token; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/portfolio/[id]/keep/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/portfolio/[id]/keep-forever/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/portfolio/[id]/logs/route.ts": "exempt: portfolio surface (session or public-token; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/portfolio/[id]/regenerate/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/portfolio/[id]/route.ts": "exempt: portfolio surface (session or public-token; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/portfolio/brands/route.ts": "exempt: portfolio surface (session or public-token; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/portfolio/connected/accounts/route.ts": "exempt: portfolio surface (session or public-token; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/portfolio/connected/brand-logo/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/portfolio/connected/brands/route.ts": "exempt: portfolio surface (session or public-token; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/portfolio/connected/top-videos/route.ts": "exempt: portfolio surface (session or public-token; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/portfolio/live/[publicId]/route.ts": "exempt: public capability-token (no session acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/portfolio/mine/route.ts": "exempt: portfolio surface (session or public-token; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/portfolio/profile/route.ts": "exempt: portfolio surface (session or public-token; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/portfolio/resend-link/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/portfolio/status/route.ts": "exempt: portfolio surface (session or public-token; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/portfolio/submit/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/portfolio/upload-url/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/public/review/[token]/approve/route.ts": "mutation-only (middleware-blocked)", // no GET handler; anonymous public-link approve, authorized solely by the capability token — never calls resolveActingUserId
  "app/api/public/review/[token]/deny/route.ts": "mutation-only (middleware-blocked)", // no GET handler; anonymous public-link deny (reasonless reject), authorized solely by the capability token — never calls resolveActingUserId
  "app/api/public/review/[token]/feedback/route.ts": "mutation-only (middleware-blocked)", // no GET handler; anonymous public-link feedback, authorized solely by the capability token — never calls resolveActingUserId
  "app/api/public/review/[token]/route.ts": "exempt: public capability-token (no session acting-user)", // GET does not call resolveActingUserId -> fully anonymous, resolved from the 32-hex token alone; returns a narrow allowlisted projection with no connected-account data
  "app/api/posts/[id]/approve/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/posts/[id]/comments/route.ts": "no-account-data", // scheduled-post comments; no connected-account identity
  "app/api/posts/[id]/edit-request/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // V2 editing marketplace, moved onto the planner row (owner 2026-08-08) — the CREATOR's OWN request for their OWN post; the post is re-proven with `userId = session user` and the request read is scoped on `creatorUserId` too. Does not call resolveActingUserId, and returns NO connected-account / platform-post identity data (a brief, a status and a credit gate)
  "app/api/posts/[id]/events/route.ts": "no-account-data", // scheduled-post lifecycle events; no connected-account identity
  "app/api/posts/[id]/insights/route.ts": "scoped-by-relation", // targets.connectedAccount merges connectedAccountScopeWhere relation predicate before decrypt (r4 directive A; acute TOCTOU/decrypt path)
  "app/api/posts/[id]/irrelevant/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/posts/[id]/reference-video/from-url/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/posts/[id]/reference-video/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/posts/[id]/reject/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/posts/[id]/retry-link/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/posts/[id]/review-link/cancel/route.ts": "mutation-only (middleware-blocked)", // no GET handler (POST is the creator's undo of a link-sourced approval, ownership-scoped by post.userId); middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/posts/[id]/review-link/route.ts": "mutation-only (middleware-blocked)", // no GET handler (POST re-mints the creator's own expired review link); middleware 403s all non-GET /api/* under a view-as cookie — which is also why GET /api/posts refuses to derive a reviewLink while impersonating
  "app/api/posts/[id]/retry-target/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/posts/[id]/deliveries/route.ts": "no-account-data", // GET-only list of the editor's delivered files on the caller's own post: filenames, kinds, sizes, rounds and presigned links; no connected account, no platform post, no metric
  "app/api/posts/[id]/edit-assets/route.ts": "no-account-data", // filenames, kinds, sizes and upload URLs for the post's editor hand-off; no connected account, no platform post, no metric
  "app/api/posts/[id]/route.ts": "scoped-by-relation", // targets AND engagementSessions both constrained by connectedAccountScopeWhere relation predicate (r4 directive A)
  "app/api/posts/[id]/self-approve/route.ts": "mutation-only (middleware-blocked)", // no GET handler (POST releases the creator's OWN self-held post, scoped by post.userId === session userId); middleware 403s all non-GET /api/* under a view-as cookie, so a leader "viewing as" a member can never release that member's post
  "app/api/posts/[id]/swello/confirm/route.ts": "mutation-only (middleware-blocked)", // POST-only warning confirmation; session ownership and guardAdminImpersonation are checked in the handler, with no GET surface
  "app/api/posts/[id]/transcribe/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/posts/[id]/view-history/route.ts": "scoped-by-relation", // mirrors the sibling posts/[id] route's 3-branch ownership resolution (ScheduledPost.userId / UnifiedVideo.userId / PlatformPost.connectedAccount.userId), each gated by scopeControlledCampaignIds under view-as
  "app/api/posts/batch-plan/route.ts": "mutation-only (middleware-blocked)", // POST only (mint N planner rows in one transaction); no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/posts/draft/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/posts/ensure-daily/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/posts/handoff-cover/[token]/route.ts": "exempt: public capability-token (no session acting-user)", // GET does not call resolveActingUserId -> fully anonymous, resolved from the signed token alone (the partner publishing from the external handoff Sheet has no Ripple session); redirects to a fresh short-lived S3 signed URL for ONE cover still and returns no connected-account / platform-post identity data
  "app/api/posts/handoff-video/[token]/route.ts": "exempt: public capability-token (no session acting-user)", // GET does not call resolveActingUserId -> fully anonymous, resolved from the signed token alone (staff publishing from the external handoff Sheet have no Ripple session at all); redirects to a fresh short-lived S3 signed URL and returns no connected-account / platform-post identity data
  "app/api/posts/graph-data/route.ts": "scoped-by-relation", // connectedAccountScopeWhere relation predicate ANDed onto BOTH scheduledPost.targets and platformPost reads, plus retained usableTargetsFor post-filter (r4 directive A; post-filter-architecture exception — belt-and-suspenders)
  "app/api/posts/rebalance-sort-order/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/posts/route.ts": "scoped-by-relation", // targets constrained by connectedAccountScopeWhere relation predicate (r4 directive A)
  "app/api/pricing/decision/free/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/pricing/decision/lite/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/pricing/decision/max/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/pricing/decision/pro/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/pricing/decision/trial/route.ts": "mutation-only (middleware-blocked)", // POST only; also rejects admin impersonation before granting trial credits
  "app/api/proxy/thumbnail/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/referral/track/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/refresh/tags/[id]/refresh/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/refresh/tags/[id]/route.ts": "mutation-only (middleware-blocked)", // PATCH/DELETE tag; no GET
  "app/api/refresh/tags/[id]/targets/route.ts": "mutation-only (middleware-blocked)", // POST/DELETE tag targets; no GET
  "app/api/refresh/tags/assignments/route.ts": "no-account-data", // refresh-tag labels on inspiration targets; single-campaign guard; no connected-account identity
  "app/api/refresh/tags/route.ts": "no-account-data", // refresh-tag definitions; single-campaign guard; no connected-account identity
  "app/api/resend/webhook/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/sapient/my-videos/route.ts": "exempt: sapient surface (session; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/sapient/scans/[id]/route.ts": "exempt: sapient surface (session; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/sapient/scans/route.ts": "exempt: sapient surface (session; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/sapient/upload-url/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/stripe/checkout/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/stripe/connect/funding-source/balance/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/stripe/connect/funding-source/confirm/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/stripe/connect/funding-source/route.ts": "exempt: Stripe billing (session/webhook; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/stripe/connect/funding-source/setup/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/stripe/portal/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/stripe/webhook/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/team-invite/[token]/accept/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/team-invite/[token]/route.ts": "exempt: public capability-token (no session acting-user)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/telemetry/oauth/route.ts": "mutation-only (middleware-blocked)", // POST-only 204 OAuth-failure beacon sink; no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/thumbnail/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/transcribe/events/route.ts": "no-account-data", // SSE "your transcript is ready" flag for a SHARED inspiration row; carries no transcript text and no connected-account identity
  "app/api/transcribe/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/tutorial/cleanup/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/unified-videos/[id]/link/[linkId]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/unified-videos/[id]/link/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/unified-videos/[id]/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/unified-videos/create/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/unified-videos/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/unified-videos/unmatched/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/user/avatar/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/user/enable-creator/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/user/onboarding-complete/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/user/plan/route.ts": "no-account-data", // acting user's plan tier; no account/post identity
  "app/api/user/profile/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/va/approvals/route.ts": "exempt: VA role surface (middleware-confined; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/va/creators/[id]/stats/route.ts": "exempt: VA role surface (middleware-confined; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/va/creators/route.ts": "exempt: VA role surface (middleware-confined; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/va/planner/route.ts": "exempt: VA role surface (middleware-confined; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/va/posts/[id]/brand-decision/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/va/profile/request-change/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/va/profile/route.ts": "exempt: VA role surface (middleware-confined; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  // ⛳ ONLY THE COVER ROUTE IS KEPT FROM `main`'s BLOCK HERE (merge 2026-08-31).
  // `main` also listed app/api/va/{today,warmup,warmup-task}/** — those route
  // files do not exist on this branch (V2 deleted the in-app warmup surface),
  // and this registry is asserted to name only real files.
  "app/api/videos/[id]/cover/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/videos/[id]/filmstrip/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // GET does not call resolveActingUserId -> the Video row is looked up with findFirst({ id, userId: session }), and the bucket prefix it lists is built from that SAME session userId, so a view-as session can only ever see frames of a video the SESSION user owns; it returns no connected-account or platform-post data at all
  "app/api/videos/[id]/stream/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/videos/[id]/thumb/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/videos/from-drive-folder/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/videos/from-drive/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/videos/multipart/abort/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/videos/multipart/complete/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/videos/multipart/create/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/videos/presign/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/videos/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/videos/serve/route.ts": "exempt: session-user self-scope (not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/webhooks/discord/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/webhooks/paypal/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/webhooks/paypal-platform/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/webhooks/post-for-me/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/webhooks/sapient/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/webhooks/slack/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/webhooks/wise/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie

  // ── ADDED IN THE V2 MERGE (the tree gained 25 routes) ────────────────────
  "app/api/admin/discord-health/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/discord-trending-feed/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/discord-trending-feed/retry/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/edit-request-escalations/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/edit-request-escalations/[id]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/admin/edit-requests/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/editor-earnings/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/editor-tax-forms/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/admin/editor-withdrawals/route.ts": "exempt: admin-only surface (requireAdmin; not the view-as acting-user lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/discord/auto-edit-gate/route.ts": "exempt: session-user's OWN auto-edit gate (requireSession self-scope; not resolveActingUserId)", // GET reads assertAutoEditingAllowed for the SESSION user id only (no id in path or query); carries no connected-account or platform-post data
  "app/api/editor/orgs/[orgId]/apply/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/editor/payout-account/route.ts": "exempt: editor role surface (middleware-confined; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/editor/requests/route.ts": "exempt: editor role surface (middleware-confined; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/editor/requests/[id]/assets/route.ts": "exempt: editor role surface (middleware-confined; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/editor/requests/[id]/claim/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/editor/requests/[id]/deliver/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/editor/requests/[id]/escalate/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/editor/requests/[id]/performance/route.ts": "exempt: editor role surface (middleware-confined; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/editor/requests/[id]/release/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/editor/requests/[id]/upload-url/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/editor/tax-form/route.ts": "exempt: editor role surface (middleware-confined; not view-as lane)", // GET does not call resolveActingUserId -> serves the session user's own data; cannot widen to the impersonated creator
  "app/api/editor/tax-form/upload-url/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
  "app/api/org/editor-applications/[id]/route.ts": "mutation-only (middleware-blocked)", // no GET handler; middleware 403s all non-GET /api/* under a view-as cookie
};

/** The three fixed (non-"exempt") class literals, for the sentinel's validity check. */
export const FIXED_IMPERSONATION_ROUTE_CLASSES = [
  "scoped-by-relation",
  "no-account-data",
  "mutation-only (middleware-blocked)",
] as const;

/** True iff `value` is a valid classification (a fixed literal or an "exempt: ..." reason). */
export function isImpersonationRouteClass(
  value: string,
): value is ImpersonationRouteClass {
  return (
    (FIXED_IMPERSONATION_ROUTE_CLASSES as readonly string[]).includes(value) ||
    (value.startsWith("exempt:") && value.length > "exempt:".length)
  );
}
