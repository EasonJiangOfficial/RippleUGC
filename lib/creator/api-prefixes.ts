/**
 * CREATOR_SELF_SCOPED_API_ROUTES — the EXACT, individually-verified allowlist of
 * creator DATA-API *routes* a FLAGGED (`isCreatorEnabled === true`) editor/VA team
 * member may reach IN ADDITION to their own /editor|/va surface.
 *
 * WHY THIS IS A ROUTE LIST, NOT A PREFIX LIST (round-2 fix — privilege-escalation
 * blocker):
 *   Round 2 originally shipped a PREFIX allowlist (`/api/posts` … ) matched with
 *   `pathname === p || pathname.startsWith(`${p}/`)`. That FAILS OPEN: the single
 *   entry `/api/posts` admitted EVERY sub-route, including three that are NOT
 *   session-self-scoped — they authorize on BRAND/ORG context:
 *     - POST /api/posts/[id]/approve   (requireBrandSession → any BrandTeamMember
 *     - POST /api/posts/[id]/reject     row, EDITOR/VA included, maps to MANAGER)
 *     - GET/POST /api/posts/[id]/comments (checkBrandAccess → true for ANY member)
 *   A flagged editor/VA could therefore approve/reject/comment on creators' posts
 *   AS THE BRAND. `enable-creator` is self-serve, so the escalation was reachable.
 *
 * THE MATCHER IS FAIL-CLOSED. `matchesRoutePattern` is SEGMENT-EXACT and
 * dynamic-segment-aware: a pattern matches a request path with the SAME segment
 * count where every literal segment is equal and every `[param]` segment matches
 * exactly one non-empty segment. So `/api/posts/[id]` matches `/api/posts/abc123`
 * but NOT `/api/posts/abc123/approve` (segment-count differs) and NOT `/api/posts`
 * (segment-count differs). CONSEQUENCE: a NEW sub-route added under any namespace
 * below is DENIED until it is explicitly added here — new routes fail closed, so a
 * future brand-authority route can never silently inherit the creator exemption.
 *
 * EVERY route listed below was INDIVIDUALLY OPENED AND VERIFIED to be
 * session-self-scoped: its handler derives the acting user from the SESSION
 * (`requireSession().userId`, the session-first `resolveActingUserId` — which only
 * widens to a signed, org-matched, DB-validated "View as" cookie, never a
 * body/query id — `requireSoftwareFeatureUser`, or `requireSapientAccess`, both session-plan
 * gates) and keys every read/write on that user id (ownership `where: { …, userId }`
 * or a membership check), NEVER on brand/org/other-user context. The three
 * brand-authority routes above, `requireBrandSession`/`requireOrgSession`/
 * `checkBrandAccess` routes generally, and the destructive whole-account
 * `/api/user/delete` are DELIBERATELY EXCLUDED (see below).
 *
 * SAFETY CONTRACT (pinned by __tests__/middleware-creator-dual-account.test.ts):
 *   - UNFLAGGED editors/VAs: byte-identical to today — 403 on ALL of it EXCEPT the
 *     unconditional CREATOR_BOOTSTRAP_API_ROUTES set (enable-creator), which they
 *     MUST reach to opt in (chicken-and-egg: the opt-in call is self-row-only and
 *     safe, so it bypasses the flag gate).
 *   - FLAGGED editors/VAs: pass ONLY the exact routes below; still 403 on
 *     brand/admin/VA-management APIs, on approve/reject/comments/delete, and on
 *     ANY unlisted /api/*.
 *   - Plain CREATOR sessions and BRAND owners: zero behavior change (these gates
 *     never applied to them).
 *
 * DELIBERATELY EXCLUDED (fail closed — see the round-2 PR body / CONCERNS):
 *   /api/posts/[id]/approve, /reject          brand authority (requireBrandSession)
 *   /api/posts/[id]/comments                  brand authority (checkBrandAccess —
 *                                             leaks the org's whole comment thread;
 *                                             the creator's own-post thread degrades
 *                                             to empty in PostCommentThread, no crash)
 *   /api/user/delete                          destructive whole-account delete; the
 *                                             creator side must NOT reach it (a
 *                                             staff-vs-creator split delete is round 3)
 *   /api/creator/preferred-editor             disabled (410); not called
 *   /api/posts/[id]/retry-link                public email-token GET, not a
 *                                             session-authed dashboard call
 *   /api/community, /api/ultra, /api/stripe,  brand/VA-management/money/dark surfaces
 *   /api/portfolio                            (never listed except /api/portfolio/profile)
 *
 * (/api/auth is already exempt from the editor/VA gates via their `isAuthApi`
 * carve-out, so /api/auth/change-password on the settings page keeps working
 * without being listed here.)
 *
 * Edge-safe: a plain string array + a pure matcher, NO server imports (prisma /
 * Node APIs) — this module is imported into middleware.ts (Edge runtime) and its
 * tests share ONE source of truth.
 */

/**
 * Creator-EXCLUSIVE, individually-verified session-self-scoped API routes.
 * Dynamic segments use `[param]`; the matcher treats any `[…]` segment as a
 * single non-empty wildcard (the name inside is documentation only).
 */
export const CREATOR_SELF_SCOPED_API_ROUTES = [
  // ── /api/dashboard — creator dashboard aggregates (resolveActingUserId, every
  //    query userId-scoped) ──────────────────────────────────────────────────
  "/api/dashboard",
  "/api/dashboard/instagram-insights",
  "/api/dashboard/posting-consistency",
  "/api/dashboard/views-by-campaign",

  // Session-self marketplace editor (GET/PUT). Other /api/portfolio/* maker
  // routes stay unlisted — fail closed.
  "/api/portfolio/profile",

  // ── /api/campaigns — the creator's campaigns + joins. List is
  //    `where: { userId }`; [id] routes are ownership (`where: { id, userId }`)
  //    or membership-checked (brandMembership { brandId, userId }) ────────────
  "/api/campaigns",
  "/api/campaigns/[id]",
  "/api/campaigns/[id]/accounts",
  "/api/campaigns/[id]/accounts/[accountId]",
  "/api/campaigns/[id]/analytics",
  "/api/campaigns/[id]/archive",
  "/api/campaigns/[id]/click",
  "/api/campaigns/[id]/documents",
  "/api/campaigns/[id]/drive-watch",
  "/api/campaigns/[id]/feedback",
  "/api/campaigns/[id]/inspiration",
  "/api/campaigns/[id]/inspiration/[sourceId]",
  "/api/campaigns/[id]/inspiration/[sourceId]/scrape",
  "/api/campaigns/[id]/inspiration/scrape-all",
  "/api/campaigns/[id]/leaderboard",
  "/api/campaigns/[id]/logo",
  "/api/campaigns/[id]/program-leaderboard",
  "/api/campaigns/[id]/refresh-views",
  "/api/campaigns/[id]/stats",
  "/api/campaigns/[id]/videos",
  "/api/campaigns/[id]/videos/[videoId]",
  "/api/campaigns/[id]/videos/earnings",
  "/api/campaigns/connect",
  "/api/campaigns/joinable",
  "/api/campaigns/joinable/[id]/join",
  "/api/campaigns/limit",
  "/api/campaigns/reconcile",

  // ── /api/posts — the creator's scheduled posts. List + [id] are
  //    `where: { id, userId }`; sub-routes session-scoped. approve/reject/
  //    comments/retry-link are EXCLUDED (see header) ───────────────────────────
  "/api/posts",
  "/api/posts/[id]",
  "/api/posts/[id]/events",
  "/api/posts/[id]/insights",
  "/api/posts/[id]/irrelevant",
  "/api/posts/[id]/reference-video",
  "/api/posts/[id]/reference-video/from-url",
  "/api/posts/[id]/retry-target",
  "/api/posts/[id]/transcribe",
  "/api/posts/draft",
  "/api/posts/ensure-daily",
  "/api/posts/graph-data",
  "/api/posts/rebalance-sort-order",

  // ── /api/accounts — the creator's connected accounts; `where: { id, userId }` ─
  "/api/accounts",
  "/api/accounts/[id]",
  // TOMBSTONE (2026-08-08): "/api/accounts/[id]/auto-warmup" was listed here —
  // the per-account warmup-bot toggle, deleted with the in-app warmup product.
  "/api/accounts/[id]/cookies",
  "/api/accounts/[id]/sync",
  "/api/accounts/[id]/tiktok-creator-info",
  "/api/accounts/sync-from-pfm",

  // ── /api/finances — the creator's earnings/payouts; userId-scoped ───────────
  "/api/finances",
  "/api/finances/post-payment",

  // ── /api/videos — the creator's uploads; requireSession/requireSoftwareFeatureUser;
  //    /serve enforces `path.startsWith(`${userId}/`)` ───────────────────────
  "/api/videos",
  "/api/videos/[id]/stream",
  "/api/videos/[id]/thumb",
  "/api/videos/from-drive",
  "/api/videos/from-drive-folder",
  "/api/videos/presign",
  // Multipart counterparts of presign (files over MULTIPART_THRESHOLD_BYTES).
  // Each handler is requireSession + Video row scoped to session userId:
  // create writes `userId` / `${userId}/…`; complete and abort look up
  // `where: { id, userId }`. storagePath is never taken from the body.
  "/api/videos/multipart/create",
  "/api/videos/multipart/complete",
  "/api/videos/multipart/abort",
  "/api/videos/serve",

  // ── /api/user — profile / plan / avatar / onboarding-complete / enable-creator.
  //    Every handler keys `id: session userId`. /api/user/delete is EXCLUDED. ──
  "/api/user/avatar",
  "/api/user/enable-creator",
  "/api/user/onboarding-complete",
  "/api/user/plan",
  "/api/user/profile",

  // ── /api/creator — the creator's own rows (requireSession); preferred-editor
  //    (410) EXCLUDED ───────────────────────────────────────────────────────
  "/api/creator/brand-payout-info",
  "/api/creator/brand-payout-info/[brandId]",
  // The signed-in creator's OWN combined (org + self) dashboard-block
  // visibility — GET only, session-self-scoped (requireSession → keyed on the
  // session userId, no id param). A creator-enabled EDITOR/VA dual-account
  // session must reach it or the /dashboard hub's visibility hook fails open
  // and every org/self toggle silently no-ops for that account type.
  "/api/creator/dashboard-block-visibility",
  "/api/creator/editors",
  "/api/creator/inquiries",
  "/api/creator/inquiries/[id]",
  "/api/creator/onboarding-roadmap",
  "/api/creator/payout-account",
  "/api/creator/payout-account/onboarding",
  "/api/creator/referrals",
  "/api/creator/referrals/balance",
  "/api/creator/referrals/link",
  "/api/creator/referrals/withdraw",

  // ── Discord IDENTITY LINK — the per-user link surfaced by the Discord card on
  //    /settings. Session-self-scoped end to end: GET/DELETE /api/discord/link
  //    key on `requireSession().userId` and read no id from the request; the
  //    OAuth start mints a signed state bound to that same session user, and the
  //    callback REQUIRES state.userId === session.userId before writing
  //    `where: { id: userId }`. Nothing here is brand/org authority.
  //
  //    Unlisted, a flagged editor/VA on /settings (a creator PAGE) rendered the
  //    Discord card and then got a middleware 403 on its status read, so the card
  //    showed "We could not read your Discord connection just now" instead of a
  //    Connect button — and pressing Connect would have 403'd too. The three
  //    routes go in together; opening only the status read would fix the message
  //    and leave the button dead.
  "/api/discord/link",
  "/api/oauth/discord/link",
  "/api/oauth/discord/link/callback",

  // ── /api/drive — folders; requireProUser (session plan gate), userId-scoped ──
  "/api/drive/folders",

  // ── /api/sapient — requireSapientAccess wraps requireSession, creator's own ──
  "/api/sapient/my-videos",
  "/api/sapient/scans",
  "/api/sapient/scans/[id]",
  "/api/sapient/upload-url",

  // ── /api/tutorial — requireSession, deletes only the caller's demo state ─────
  "/api/tutorial/cleanup",
] as const;

/**
 * CREATOR_BOOTSTRAP_API_ROUTES — routes an editor/VA must reach REGARDLESS of the
 * `isCreatorEnabled` flag, checked BEFORE the flag-gated allowlist.
 *
 * The opt-in is chicken-and-egg: an editor/VA who wants to ENABLE a creator
 * account is by definition UNFLAGGED, so the flag-gated confinement would 403 the
 * very bootstrap call. `/api/user/enable-creator` is self-row-only for BOTH
 * directions (POST flips the caller's own `isCreatorEnabled` on; DELETE flips it
 * off — never touches another row, never destroys data), so it is safe to always
 * allow. This does NOT loosen the flag gate — it is a small, explicit,
 * always-allowed set. Everything else stays flag-gated.
 */
export const CREATOR_BOOTSTRAP_API_ROUTES = [
  "/api/user/enable-creator",
] as const;

/** Split a path into segments, preserving the leading "" from the leading "/"
 *  and stripping exactly one trailing slash (so `/api/x/` ≡ `/api/x`). Query /
 *  hash fragments are defensively dropped. A `//` produces an EMPTY segment that
 *  cannot match a literal or a `[param]` (which requires a non-empty segment), so
 *  collapsed/oddly-slashed paths fail closed. */
function splitSegments(path: string): string[] {
  const noQueryOrHash = path.split(/[?#]/, 1)[0];
  const trimmed =
    noQueryOrHash.length > 1 && noQueryOrHash.endsWith("/")
      ? noQueryOrHash.slice(0, -1)
      : noQueryOrHash;
  return trimmed.split("/");
}

/**
 * SEGMENT-EXACT, dynamic-segment-aware match (fail-closed).
 *
 * `pattern` matches `pathname` iff they have the SAME number of segments, every
 * literal segment is byte-equal, and every `[param]` segment lines up with a
 * single NON-EMPTY segment. It never treats a longer path as a match of a shorter
 * pattern (no prefix matching) and never decodes `%2f` (an encoded slash stays
 * inside one segment and fails to match), so it can't be tricked into widening.
 */
export function matchesRoutePattern(pathname: string, pattern: string): boolean {
  const pathSegs = splitSegments(pathname);
  const patSegs = splitSegments(pattern);
  if (pathSegs.length !== patSegs.length) return false;
  for (let i = 0; i < patSegs.length; i++) {
    const patSeg = patSegs[i];
    const isDynamic = patSeg.startsWith("[") && patSeg.endsWith("]");
    if (isDynamic) {
      // A dynamic segment matches exactly one non-empty path segment.
      if (pathSegs[i].length === 0) return false;
    } else if (patSeg !== pathSegs[i]) {
      return false;
    }
  }
  return true;
}

/**
 * True when `pathname` is one of the individually-verified, session-self-scoped
 * creator API ROUTES (see CREATOR_SELF_SCOPED_API_ROUTES). Fail-closed: anything
 * not explicitly listed returns false.
 */
export function isCreatorApiPath(pathname: string): boolean {
  return CREATOR_SELF_SCOPED_API_ROUTES.some((route) =>
    matchesRoutePattern(pathname, route),
  );
}

/**
 * True when `pathname` is an unconditional creator BOOTSTRAP route — reachable by
 * an editor/VA even while UNFLAGGED (see CREATOR_BOOTSTRAP_API_ROUTES).
 */
export function isCreatorBootstrapApiPath(pathname: string): boolean {
  return CREATOR_BOOTSTRAP_API_ROUTES.some((route) =>
    matchesRoutePattern(pathname, route),
  );
}

/**
 * Paths the Portfolio Builder kill switch 404s while
 * `PORTFOLIO_BUILDER_ENABLED` is false (lib/portfolio/builder-enabled.ts).
 *
 * OWNER, 2026-08-27: *"comment out the whole portoflio builder code now theres
 * a differnet ripple portofolio feaure"*. The OLD generated-static-site builder
 * is retired, so its ADMIN surface is listed here too — it used to be reachable
 * even with the maker dark. Nothing is deleted: flip the switch to re-expose.
 *
 * EXEMPT, because they are the DIFFERENT, still-live Ripple portfolio feature
 * (the marketplace CreatorPublicProfile, not a generated site):
 *   - `/api/portfolio/profile`  the in-app portfolio settings API
 *   - `/dashboard/portfolio`    that editor's page (never matched here)
 *   - `/portfolio/<slug>`       the public creator portfolio page
 * Only `/portfolio/<id>/keep` inside that namespace is builder-owned: it is the
 * relay a DEPLOYED static site's trial banner links back to.
 */
export function isPortfolioMakerGatedPath(pathname: string): boolean {
  if (
    pathname === "/api/portfolio/profile" ||
    pathname === "/api/portfolio/profile/"
  ) {
    return false;
  }
  return (
    pathname.startsWith("/portfolio-maker") ||
    pathname.startsWith("/api/portfolio") ||
    // Retired 2026-08-27 — the builder's admin screens and their APIs.
    pathname === "/admin/portfolios" ||
    pathname === "/admin/portfolio-brands" ||
    pathname.startsWith("/api/admin/portfolios") ||
    pathname.startsWith("/api/admin/portfolio-brands") ||
    pathname.startsWith("/api/admin/portfolio-builder") ||
    // Retired 2026-08-27 — `/portfolio/<id>/keep`, and ONLY that. The rest of
    // the `/portfolio/` namespace is the new public portfolio page.
    /^\/portfolio\/[^/]+\/keep\/?$/.test(pathname)
  );
}
