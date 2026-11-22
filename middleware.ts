import { isCreatorLoginCandidate, loginContinuationHref } from "@/lib/auth/login-continuation-href";
import { NextRequest, NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";
import { assertNotImpersonatingMutation } from "@/lib/community/mutation-guard";
import { sessionIsEditor } from "@/lib/editor/session";
import { sessionIsVa } from "@/lib/va/session";
import { isStaffOrgContentApi } from "@/lib/org/staff-content-access";
import {
  isCreatorApiPath,
  isCreatorBootstrapApiPath,
  isPortfolioMakerGatedPath,
} from "@/lib/creator/api-prefixes";
import { PORTFOLIO_BUILDER_ENABLED } from "@/lib/portfolio/builder-enabled";
import { IMPERSONATION_COOKIE } from "@/lib/community/cookie";
import {
  ADMIN_IMPERSONATION_COOKIE,
  verifyAdminImpersonationToken,
} from "@/lib/admin/impersonation-cookie";
import {
  adminSurfaceForPath,
  grantedSurfaces,
  hasAnyAdminGrant,
} from "@/lib/admin/surfaces";
import {
  resolveLoginRedirect,
  type AccountHomeUser,
} from "@/lib/account-home";
import { relativizeInternalCallback } from "@/lib/safe-redirect";
import { shutdownGate } from "@/lib/shutdown-edge";
import {
  PREVIEW_ROLE_COOKIE,
  verifyPreviewRoleToken,
} from "@/lib/org/preview-role-cookie";

/**
 * In-memory sliding window rate limiter for Edge runtime.
 * Works without external Redis — suitable for single-instance deployments.
 * (A Redis-backed rate limit also exists in lib/auth.ts authorize() as a second layer.)
 */
const isDev = process.env.NODE_ENV !== "production";
const LOGIN_MAX = isDev ? 500 : 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

const loginAttempts = new Map<string, number[]>();

function checkLoginRate(ip: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const windowStart = now - LOGIN_WINDOW_MS;
  const attempts = (loginAttempts.get(ip) ?? []).filter((t) => t > windowStart);
  if (attempts.length >= LOGIN_MAX) {
    const oldestInWindow = attempts[0];
    const retryAfterSec = Math.ceil((oldestInWindow + LOGIN_WINDOW_MS - now) / 1000);
    return { allowed: false, retryAfterSec };
  }
  attempts.push(now);
  loginAttempts.set(ip, attempts);
  // Cleanup old entries periodically
  if (loginAttempts.size > 10000) {
    for (const [key, times] of loginAttempts) {
      const filtered = times.filter((t) => t > windowStart);
      if (filtered.length === 0) loginAttempts.delete(key);
      else loginAttempts.set(key, filtered);
    }
  }
  return { allowed: true, retryAfterSec: 0 };
}

function getIp(req: NextRequest): string {
  // Only trust `x-real-ip` (set by Vercel / the trusted proxy and overwritten
  // on every request). The leftmost `x-forwarded-for` entry is client-supplied
  // and trivially spoofed/rotated to defeat the login limiter, so we do NOT
  // fall back to it — bucket as "unknown" instead. Mirrors lib/rate-limit.ts
  // getClientIp.
  const realIp = req.headers.get("x-real-ip");
  return realIp ? realIp.trim() : "unknown";
}

export async function middleware(req: NextRequest) {
  // ── Shutdown mode (lib/shutdown.ts): only full admins past this point ──────
  // Runs before every other gate, the subdomain rewrite included, so a
  // non-admin cookie can never reach the "already signed in" /login bounce
  // below and loop. Exempts NextAuth, 2FA, webhooks and crons
  // (lib/shutdown-edge.ts).
  const shutdown = await shutdownGate(req);
  if (shutdown) return shutdown;

  // ── Subdomain detection (feature-flagged) ──────────────────────────────────
  if (process.env.ENABLE_SUBDOMAINS === "true") {
    const host = req.headers.get("host") ?? "";
    const hostname = host.split(":")[0];

    if (
      hostname.endsWith(".rippleugc.com") &&
      hostname !== "rippleugc.com" &&
      hostname !== "www.rippleugc.com"
    ) {
      const { pathname: currentPath } = req.nextUrl;
      if (!currentPath.startsWith("/brand")) {
        const url = req.nextUrl.clone();
        url.pathname = `/brand${currentPath}`;
        return NextResponse.rewrite(url);
      }
    }
  }

  const { pathname } = req.nextUrl;

  // Independent scheduled observer has its own fail-closed bearer secret.
  // Exact GET only: no user session, role redirect or broad /api/cron exemption.
  if (req.method === "GET" && pathname === "/api/cron/worker-observer") return NextResponse.next();
  // Exact read-only service POST authenticates timestamp/body HMAC in its route.
  if (req.method === "POST" && pathname === "/api/internal/legacy-resubscribe-eligibility") return NextResponse.next();

  // ── /api/oauth/** — never hand a DOCUMENT to something that is not mid-flow ─
  //
  // Google Safe Browsing flagged rippleugc.com "Deceptive pages" twice. The
  // first trigger (a password form at the end of a `?code=`-bearing URL) is
  // fixed — sessionExpiredResponse now 302s to the form-less /auth/notice.
  // THIS is the second, still-live one: `popupCloseOrRedirect`
  // (lib/oauth-callback.ts) answers with a full text/html document whose inline
  // <script> navigates the visitor, returned FROM the callback URL itself. A
  // credential-bearing URL that replies with a script-driven page is the
  // phishing-kit shape the classifier matches. Safe Browsing carries no
  // cookies and no OAuth params, so it landed in that HTML branch every time.
  //
  // robots.txt `Disallow: /api/` and the X-Robots-Tag on /api/:path*
  // (next.config.ts) do NOT help: Safe Browsing is a SECURITY crawler and
  // ignores both. They only keep the INDEXING crawler out — worth having, not
  // a fix for this.
  //
  // A genuine callback always carries `code`, or `error`, or — for Post for
  // Me's hosted Quickstart, which strips per-request query params — the
  // short-lived oauth_transport / pfm_return cookies its own start route
  // stamped on the redirect 15 minutes earlier. Anything with none of the
  // three is a crawler or a stray direct visit, and gets a bare text/plain 404:
  // no script, no redirect, no HTML. Real users mid-flow are unaffected in
  // every transport.
  //
  // It lives HERE rather than in each route so a callback added later inherits
  // it by path, and so the bare /api/oauth/ path — which has no route file and
  // was itself in Google's flagged sample — stops rendering the Next 404
  // document. Guarded by __tests__/oauth-callback-crawler-guard.test.ts.
  const notFound = () =>
    new NextResponse("Not Found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        // next.config.ts already puts X-Robots-Tag on /api/:path*, but that
        // config only decorates responses Next itself produces — a middleware
        // short-circuit like this one never passes through it. Repeat it here
        // so EVERY /api/oauth/** response is noindex. Defence in depth for the
        // INDEXING crawler only; it does not move Safe Browsing.
        "X-Robots-Tag": "noindex, nofollow",
      },
    });
  if (pathname === "/api/oauth" || pathname === "/api/oauth/") return notFound();
  if (/^\/api\/oauth\/.+\/callback$/.test(pathname)) {
    const midFlow =
      req.nextUrl.searchParams.has("code") ||
      req.nextUrl.searchParams.has("error") ||
      // Cookie names inlined, not imported: lib/oauth-pfm-return.ts pulls in
      // @prisma/client types, which have no business in the Edge bundle.
      // (Sources: lib/oauth-transport.ts OAUTH_TRANSPORT_COOKIE, and
      // lib/oauth-pfm-return.ts COOKIE.)
      req.cookies.has("oauth_transport") ||
      req.cookies.has("pfm_return");
    if (!midFlow) return notFound();
  }

  // The current request as a RELATIVE in-app path, for the `callbackUrl` on
  // every "you must sign in first" bounce below.
  //
  // It used to be `req.url` — an ABSOLUTE URL. Google Safe Browsing flagged
  // rippleugc.com as a deceptive site partly on that shape:
  // `/login?callbackUrl=https://www.rippleugc.com/posts/create?...` on a page
  // with a password field is indistinguishable, to a classifier, from a
  // credential-harvesting kit pointing off-site. Relative only, always.
  //
  // This is also a BUG FIX: `safeInternalPath` rejects absolute URLs on read,
  // so every one of these bounces silently discarded the deep link and dumped
  // the user on /posts/create. The relative path actually resumes.
  const selfPath = `${pathname}${req.nextUrl.search}`;

  // ── Read-only impersonation: hard mutation block ────────────────────────────
  // While a community leader is "viewing as" a member (rc_impersonate cookie
  // present), every mutating (non-GET) /api/ request is rejected 403. This is
  // the security boundary for read-only "View as" — it runs on every request
  // and cannot be bypassed by a route that forgot to guard itself.
  //
  // Exemptions:
  //  - /api/auth/* — NextAuth (sign-out / session refresh must keep working).
  //  - /api/community/impersonate/exit — the exit handler (handled inside
  //    assertNotImpersonatingMutation) so a leader can always end the session.
  // Cookie *presence* is sufficient here (cheap, Edge-safe); the full
  // signature/leader/liveness checks happen in resolveActingUserId on reads.
  // ── One-click email unsubscribe (daily video target reminders) ───────────
  // app/api/email/unsubscribe/route.ts reads NO session: a signed, expiring
  // token names the one user it can switch off, and all it does is turn that
  // user's emailOnDailyTarget off. Any cookie-less client (Gmail's one-click
  // POST included) can already do exactly this, so no role or read-only mode
  // gates it. Without this, a signed-in editor or VA, or a browser holding a
  // view-as cookie, got 403 from the edge before the route ran.
  // WHOLE PATH, GET + POST only.
  const isEmailUnsubscribe =
    pathname === "/api/email/unsubscribe" &&
    (req.method === "GET" || req.method === "POST");

  if (pathname.startsWith("/api/") && !pathname.startsWith("/api/auth/") && !isEmailUnsubscribe) {
    const blocked = assertNotImpersonatingMutation(req);
    if (blocked) return blocked;
  }

  // TOMBSTONE (2026-08-08): `isPublicCalendarFeed` LIVED HERE, and it was the
  // ONE `/api/va/*` path exempt from the VA session blanket.
  //
  // It matched EXACTLY `GET /api/va/calendar/<token>` — the per-VA subscribable
  // iCal feed of that VA's PRE/POST `VaWarmupTask` windows. Calendar apps
  // (Google/Apple) send no auth headers, so the route authenticated itself by
  // verifying an HMAC token in the path, and the predicate was deliberately
  // exact + GET-only so nothing else opened: POST, any sub-path, and the authed
  // `/api/va/calendar-url` all stayed behind the role gates.
  //
  // The feed, its token minter and the whole in-app warmup product were deleted
  // (see lib/posts/warmup-gate.ts), so `/api/va/*` now has NO session exemption
  // at all — which is strictly the safer state. Do NOT re-add a public bypass
  // here without the same exact-path + method scoping.

  // TEAM-INVITE accept surface (multi-seat, 2026-08-18). Owner: "Editors should
  // be able to have a platform pool seat and a brand seat and Community seat.
  // It's not that any seat loses. They can co-exist."
  //
  // Without this, they cannot. An account that already holds an editor seat is
  // confined to /editor by the gate below, and /team-invite/[token] is outside
  // that surface — so an existing editor clicking a SECOND org's invite link was
  // silently redirected to /editor and could never accept it. Multi-seat is
  // unreachable in practice while that stands, and so is the join-time
  // disclosure of an org's editorsExclusive setting, which lives on exactly this
  // screen and must be read BEFORE acceptance.
  //
  // Scoped to method + single token segment:
  // the landing page, its metadata GET, and the accept POST. The invite-
  // MANAGEMENT collection (/api/brand/team/invite-link etc) stays confined, and
  // each route still enforces its own auth and token validity — tokens are
  // hashed at rest and the granted role comes from the token, never the client.
  const isTeamInviteAcceptSurface =
    (req.method === "GET" && /^\/team-invite\/[^/]+$/.test(pathname)) ||
    (req.method === "GET" && /^\/api\/team-invite\/[^/]+$/.test(pathname)) ||
    (req.method === "POST" &&
      /^\/api\/team-invite\/[^/]+\/accept$/.test(pathname));

  // ── The per-user Discord IDENTITY LINK (2026-08-14) ─────────────────────────
  //
  // ⛔ THE BUG THIS FIXES WAS A DEAD END, NOT A DEGRADED EXPERIENCE.
  // `User.discordUserId` has exactly ONE writer in the whole repo — the two
  // routes below — and an editor is confined to /editor|/api/editor|/api/auth.
  // So every editor 403'd on the only route that could set the field, which
  // meant:
  //   · lib/discord/payout-gate.ts could never answer anything but "not
  //     linked" ⇒ NO EDITOR COULD EVER REQUEST A WITHDRAWAL, and
  //   · lib/editor/onboarding-roadmap-shared.ts's "discord" step could never
  //     complete ⇒ with EDITOR_ONBOARDING_BLOCKS_CLAIMING on, no editor could
  //     ever claim a job (lib/editor/pool.ts, lib/editor/requests.ts).
  // Both were MASKED because Discord is unconfigured everywhere today, so the
  // gates refuse with `not_configured` and never reach `not_linked`. The moment
  // the owner sets DISCORD_BOT_TOKEN + DISCORD_COMMUNITY_GUILD_ID, configuring
  // the feature would have made the editor side STRICTLY WORSE than leaving it
  // off. It is exempted here rather than in `lib/creator/api-prefixes.ts`
  // because it is not a creator route: an UNFLAGGED editor needs it, and it is
  // needed by every confined role, not only dual-account ones.
  //
  // ⚠️ EXACTLY TWO ROUTES HERE, MATCHED WHOLE, GET ONLY (a third, the status
  // read + undo, is added by the 2026-08-28 block below). Deliberately NOT a
  // `/api/oauth/discord` prefix: the SIBLING route `/api/oauth/discord`
  // (+ `/callback`) is the BRAND BOT-INSTALL flow (`scope=bot`), which installs
  // the bot into a guild and stores a brand-scoped integration. That must stay
  // 403'd for a confined editor, and a prefix match would have opened it.
  //
  // What these two can do, which is why opening them is safe: both are GET,
  // both `requireSession()`, and both act ONLY on the caller's own User row.
  // The start route redirects to discord.com with a SIGNED, purpose-tagged
  // state carrying the caller's own userId; the callback refuses unless the
  // state's userId MATCHES the session (CSRF + IDOR), exchanges the code for a
  // throwaway `identify` token, and writes `discordUserId`/`discordLinkedAt` on
  // that same row. No org context, no brand authority, no other user's data,
  // and no token is persisted.
  // ── AND THE THIRD ROUTE THE SAME LINK NEEDS (2026-08-28) ───────────────────
  //
  // Owner, signed in as an editor: *"I'm pretty sure the local editor account
  // is not connected to the discord. Why is there no discord connection
  // thing?"* They were right that they were not connected — and NOT CONNECTED
  // WAS BEING DRAWN AS A FAILURE. components/editor/EditorSettingsView.tsx
  // mounts `DiscordConnectionCard` on /editor/settings, that card reads
  // `GET /api/discord/link` before it can pick a state, and only that read was
  // still walled. So the two routes above already let an editor START and
  // FINISH the link, while the card in front of them could never say so: the
  // 403 landed in its `loadFailed` branch and it rendered "We could not read
  // your Discord connection just now" with a Try again button that re-failed
  // forever. The Connect button was never reachable.
  //
  // ⚠️ THIS SUPERSEDES the earlier claim (in the test that guards this block)
  // that "an editor reads their Discord state through /api/editor/onboarding".
  // That was true of the ROADMAP STEP and is still true of it, but it was never
  // true of this card, which is the only UI a person can connect from. A state
  // read that no UI performs is not a substitute for the one the UI performs.
  //
  // DELETE is admitted with GET, deliberately and as one unit. Opening only the
  // read would leave an editor able to link the WRONG Discord account and never
  // undo it — `User.discordUserId` is @unique, so that mis-link would also
  // strand the RIGHT Discord account forever (see the route's own docblock).
  // A card with a live Connect button and a dead Disconnect button is a worse
  // dead end than the one being fixed, not a smaller one.
  //
  // Safe for the same reason the two above are: `/api/discord/link` reads NO id
  // from the request. Both verbs key on `requireSession().userId` and touch
  // `where: { id: userId }` only — no org, no brand, no plan authority, no
  // other user's row, and no token returned or stored. DELETE additionally
  // requires an explicit `{ confirm: "DISCONNECT" }` body.
  //
  // ⚠️ STILL WHOLE-PATH, AND THE FENCE DOES NOT MOVE. `/api/oauth/discord`
  // (+ `/callback`) — the BRAND BOT-INSTALL flow, `scope=bot` — stays 403'd,
  // and so does anything deeper than these three exact paths.
  const isDiscordLinkSurface =
    (req.method === "GET" &&
      (pathname === "/api/oauth/discord/link" ||
        pathname === "/api/oauth/discord/link/callback")) ||
    ((req.method === "GET" || req.method === "DELETE") &&
      pathname === "/api/discord/link");

  // ── THE EDITOR'S OWN NOTIFICATION INBOX (2026-09-06) ──────────────────────
  //
  // ⛔ THE BELL WAS RENDERED AND EVERY ONE OF ITS CALLS 403'd. `AppLayout`
  // mounts `<GlobalNotificationBell />` on EVERY shell including the editor's,
  // and `lib/notifications/surface.ts` carries a first-class `"editor"` surface
  // authored on the owner's 2026-08-28 ruling that creators must not see editor
  // rows. So the feature exists, is deliberate, and was reachable by nothing:
  // this confinement block has no notifications clause, so an editor session
  // got 403 on GET /api/notifications, GET /api/notifications/count and PATCH
  // /api/notifications/read while a creator session on the same box got 200.
  // A bell that renders and can never open is a dead control on every editor
  // page, which is the same class of dead end as the Discord link above.
  //
  // Safe for the SAME reason `isDiscordLinkSurface` is, and the argument has to
  // hold per-route rather than by family: all three handlers key on
  // `requireSession().userId` and every Prisma call is fenced by
  // `where: { userId }` — the collection GET and count filter
  // `{ userId, ...notificationSurfaceWhere(surface) }`, and `read`'s two
  // `updateMany`s are `{ id, userId }` and `{ userId, … }`. No org, no brand,
  // no other user's row, and the `?surface=` param is narrowed by
  // `parseNotificationSurface`, which falls back to "creator" on anything
  // unrecognised rather than widening.
  //
  // ⚠️ WHOLE-PATH, and the fence does not move: these three exact paths and no
  // prefix. `read` is a non-GET on purpose (marking your own row read is the
  // inbox working at all) and it does NOT bypass the impersonation wall — that
  // is `lib/community/mutation-guard.ts`, a different gate, still in force.
  const isOwnNotificationsSurface =
    (req.method === "GET" &&
      (pathname === "/api/notifications" ||
        pathname === "/api/notifications/count")) ||
    (req.method === "PATCH" && pathname === "/api/notifications/read");

  // ── The REFERENCE VIDEO an editor is being asked to edit (2026-08-27) ──────
  //
  // ⛔ THIS WAS A DEAD END, NOT A DEGRADED EXPERIENCE — same class as the
  // Discord link above. Owner: *"for some reason when I load the eidtor
  // marketplace adn the job it doesnt load therefernce video and the details"*.
  // Three symptoms, ONE gate: an editor is confined to
  // /editor|/api/editor|/api/auth, and the marketplace job card + slide-out
  // read the reference from OUTSIDE that surface, so all three 403'd at the
  // edge and never reached their handlers:
  //   · components/inspiration/VideoInsightsPanel.tsx  → .../insights
  //     ⇒ the modal rendered "Couldn't load video details" on every job.
  //   · components/inspiration/InlineVideoPlayer.tsx   → .../play (probe +
  //     stream) ⇒ the reference could never be played inline, which is the
  //     entire basis on which an editor decides to claim a job.
  //   · components/editor/EditorMarketplaceBoard.tsx `readReference()` mints
  //     /api/thumbnail as the poster's `healUrl` ⇒ a dead poster could never
  //     self-heal, so the card's primary information stayed blank.
  //
  // ⚠️ GET ONLY, AND THREE PATHS MATCHED WHOLE. Deliberately NOT a bare
  // `/api/inspiration` prefix: that namespace also carries WRITE routes
  // (saving, library curation) which must stay 403'd for a confined editor,
  // and a prefix match would have opened every one of them.
  //
  // Why opening these three is safe: app/api/inspiration/video/[id]/insights
  // (and its /play sibling) are `requireSession()`-gated, NOT plan-gated, so
  // nothing paid leaks — any signed-in account already reaches them. They are
  // read-only, they take no org or brand context, and they return public
  // platform metadata about a video the editor has already been handed as the
  // brief for a job.
  //
  // Exempted HERE rather than in lib/creator/api-prefixes.ts because
  // `editorCreatorExempt` additionally requires `token.isCreatorEnabled ===
  // true`, which a plain editor never has — the allowlist there would not have
  // fixed this for the editors who actually hit it.
  const isInspirationReadSurface =
    req.method === "GET" &&
    (/^\/api\/inspiration\/video\/[^/]+\/insights$/.test(pathname) ||
      /^\/api\/inspiration\/video\/[^/]+\/play$/.test(pathname) ||
      pathname === "/api/thumbnail");

  // ── Creator-surface detection (hoisted) ─────────────────────────────────────
  // The set of creator routes is computed ONCE up here so all three role gates
  // below can reference it: the creator-route wall (which ejects a role=BRAND
  // owner) AND the editor/VA confinement blocks (which — for a dual-account
  // staffer with `isCreatorEnabled` — must EXEMPT these routes so the flag ADDS
  // the creator surface on top of /editor|/va without removing anything).
  const CREATOR_ROUTE_PREFIXES = [
    "/dashboard",
    // NOTE: no "/accounts" — the route was deleted in the Auto Poster
    // redesign (docs/plans/auto-poster-redesign-prd.md D5). The surface is
    // now a modal on /posts/create, which "/posts" below already covers.
    "/campaigns",
    "/engagement",
    "/finances",
    "/posts",
    // Creator onboarding roadmap permanent home (not /brand/roadmap).
    "/roadmap",
    "/settings",
    "/tools",
    "/video-feedback",
    // Creator plan page. Plan gates and "Manage billing" deep-link here.
    // A flagged dual-account editor/VA must reach it; a flagless brand
    // owner is still ejected (this is not the unified-settings carve-out).
    "/billing",
  ];
  // /onboarding is shared: creator flow at /onboarding, brand flow at /onboarding/brand.
  // Redirect brand users away from /onboarding (creator tour) but not /onboarding/brand.
  const isCreatorOnboarding =
    pathname === "/onboarding" ||
    (pathname.startsWith("/onboarding/") && !pathname.startsWith("/onboarding/brand"));
  const isCreatorPage =
    isCreatorOnboarding ||
    CREATOR_ROUTE_PREFIXES.some(
      (p) => pathname === p || pathname.startsWith(`${p}/`),
    );
  // Companion to isCreatorPage for the /api/* half of the creator surface: the
  // EXPLICIT, segment-exact, fail-closed allowlist of individually-verified
  // session-self-scoped ROUTES (lib/creator/api-prefixes.ts) a FLAGGED editor/VA
  // may call so their creator data loads instead of 403'ing. NOT a broad /api/*
  // pass and NOT a prefix match — a route is denied until explicitly listed, so
  // brand-authority routes (approve/reject/comments) can never inherit it. Only
  // the editor/VA gates read this; the role=BRAND creator wall governs pages only.
  const isCreatorApi = isCreatorApiPath(pathname);
  // Unconditional bootstrap: /api/user/enable-creator must reach an UNFLAGGED
  // editor/VA (the opt-in call is self-row-only and safe), else the flag gate
  // 403s the very call that would set the flag (chicken-and-egg). Checked BEFORE
  // the flag-gated allowlist in both role gates below; the flag gate is NOT
  // loosened.
  const isCreatorBootstrapApi = isCreatorBootstrapApiPath(pathname);

  // ── Portfolio Builder kill switch ───────────────────────────────────────────
  // OWNER, 2026-08-27: *"comment out the whole portoflio builder code now
  // theres a differnet ripple portofolio feaure"*. The OLD generated-static-site
  // builder (the maker tool, its API, its admin screens, the keep-it-live relay)
  // is retired here in ONE place. Nothing is deleted and no rows are touched —
  // flip PORTFOLIO_BUILDER_ENABLED in lib/portfolio/builder-enabled.ts to
  // bring it all back.
  //
  // This deliberately replaces the old `PORTFOLIO_MAKER_ENABLED` env read: an
  // env var set on one deploy target would silently un-retire the feature.
  if (!PORTFOLIO_BUILDER_ENABLED && isPortfolioMakerGatedPath(pathname)) {
    return new NextResponse("Not Found", { status: 404 });
  }

  // ── CSP header ──────────────────────────────────────────────────────────────
  // Per-request nonce so we can drop 'unsafe-inline' from script-src (audit
  // P2-9 — 'unsafe-inline' defeats most of CSP's XSS protection). Next.js
  // parses the nonce out of this header during SSR and auto-applies it to its
  // framework/bootstrap scripts; 'strict-dynamic' then trusts any script those
  // nonced scripts load. Our own inline scripts (JSON-LD) read the nonce via
  // the x-nonce request header (see app/layout.tsx).
  // style-src keeps 'unsafe-inline' — styled-jsx / inline style attributes are
  // pervasive and a style nonce would force a much larger refactor; inline
  // styles are not a script-execution vector.
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const isDevEnv = process.env.NODE_ENV === "development";
  const csp = [
    "default-src 'self'",
    // 'wasm-unsafe-eval' permits WebAssembly.instantiate() (NOT general eval —
    // that stays gated behind dev-only 'unsafe-eval'). Required because the
    // landing route ('/') mounts the react-three-fiber Brain3D
    // (components/sapient/Brain3D.tsx → drei useGLTF), and drei ALWAYS wires up
    // three-stdlib's MeshoptDecoder, whose factory eagerly calls
    // WebAssembly.instantiate() the moment the GLTF loader is created — even
    // though brain.glb is uncompressed. Without this, prod CSP refused that
    // compile → recurring "WebAssembly.instantiate() … violates … CSP" /
    // "Refused to compile … WebAssembly" CLIENT_UNHANDLED_REJECTIONs on '/'.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'wasm-unsafe-eval'${isDevEnv ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "media-src 'self' https: blob:",
    "connect-src 'self' https:",
    "font-src 'self' data:",
    // frame-src governs iframes WE embed. Without it, it falls back to
    // default-src 'self' and blocks Stripe's Financial Connections / Elements
    // iframe (the bank-connect sheet collectBankAccountForSetup opens),
    // surfacing as a browser "content was blocked" page. The FC bank-auth flow
    // frames Stripe subdomains BEYOND js.stripe.com (e.g. connect-js.stripe.com)
    // plus m.stripe.network (Radar), so allow all Stripe-owned origins — this
    // matches Stripe's recommended CSP. (frame-ancestors below is the opposite
    // control — who may embed US — and stays 'none'.)
    "frame-src 'self' https://*.stripe.com https://*.stripe.network",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
  ].join("; ");

  // ── Login rate limiting ────────────────────────────────────────────────────
  if (
    pathname === "/api/auth/callback/credentials" &&
    req.method === "POST"
  ) {
    const ip = getIp(req);
    const { allowed, retryAfterSec } = checkLoginRate(ip);
    if (!allowed) {
      return NextResponse.json(
        { error: `Too many login attempts. Try again in ${retryAfterSec} seconds.` },
        { status: 429, headers: { "Retry-After": String(retryAfterSec) } },
      );
    }
  }

  // ── Already-signed-in visit to a login page: skip straight to the app ──────
  // A valid session on /login or /login/brand would just re-authenticate the
  // SAME account, so send it straight to where a fresh sign-in would land —
  // resolveLoginRedirect (lib/account-home.ts) is the ONE rule shared with
  // app/login/page.tsx's post-credential redirect, so the two destinations
  // can never drift apart.
  //
  // Deliberately server-side (not a client useSession guard): the login form
  // is never served to an authenticated visitor at all, so there is no
  // flash-then-redirect, and no interference with the client-side signOut()
  // bounce in app/login/page.tsx's credential flow (that flow clears the
  // session cookie and awaits the clear BEFORE it ever navigates to a
  // /login* path — by the time this block sees that follow-up request,
  // there is no token, so it does not fire).
  //
  // Loop guard: a destination that resolves back to /login or /login/brand
  // (e.g. an attacker- or accident-supplied `callbackUrl=/login`) is never
  // honored — it would otherwise redirect an authenticated visitor right
  // back to the page they're leaving, forever. Recompute WITHOUT the
  // callback in that case, which always lands on a fixed, non-login path.
  const isLoginPage = pathname === "/login" || pathname === "/login/brand";
  if (isLoginPage && req.method === "GET") {
    const token = await getToken({
      req,
      secret: process.env.NEXTAUTH_SECRET,
    });

    if (token) {
      const loginUser: AccountHomeUser = {
        role: token.role as string | undefined,
        orgType: token.orgType as string | null | undefined,
        isCoachingAccount: token.isCoachingAccount as boolean | undefined,
        teamMemberships: token.teamMemberships as
          | { orgType?: string; role?: string }[]
          | undefined,
      };
      const rawCallback = req.nextUrl.searchParams.get("callbackUrl");
      let dest = resolveLoginRedirect(loginUser, rawCallback);
      if (dest.startsWith("/login")) {
        dest = resolveLoginRedirect(loginUser, null);
      }
      if (isCreatorLoginCandidate(loginUser)) {
        dest = loginContinuationHref(dest);
      }
      return NextResponse.redirect(new URL(dest, req.url));
    }

    // ── Safe Browsing: the login URL must never look like a phishing kit ────
    // Runs ONLY for an anonymous visitor (the signed-in branch above already
    // returned), so the established already-authenticated behaviour — including
    // "an open-redirect callbackUrl falls back instead of being honoured" — is
    // byte-for-byte unchanged.
    //
    // Two rewrites, both on the shape Google's classifier reads:
    //
    //  1. A failed OAuth round trip must not deposit the user on a page with a
    //     password field. NextAuth hard-codes that route — a broken
    //     /api/auth/callback/google?code=…&state=… 302s to /api/auth/error,
    //     which 302s to /api/auth/signin?error=…, which 302s to
    //     `pages.signIn` (= /login) with an ABSOLUTE callbackUrl glued on
    //     (next-auth/core/index.js:168). It is not configurable — `pages.error`
    //     is not consulted for these codes — so we intercept the landing here
    //     and send it to /auth/notice, which has no form at all.
    //     CredentialsSignin is deliberately EXCLUDED: that is a wrong password
    //     typed on our own form, it is never reached from a credential-bearing
    //     URL, and the user must stay put to retry.
    //
    //  2. An absolute same-origin callbackUrl is collapsed to a relative path.
    //     `safeInternalPath` already REJECTED those on read (so they resolved
    //     to the default landing anyway) — this only stops us from serving the
    //     phishing-shaped URL. Idempotent: an already-relative value compares
    //     equal and does not redirect, so there is no loop.
    const rawCallback = req.nextUrl.searchParams.get("callbackUrl");
    const relCallback = relativizeInternalCallback(
      rawCallback,
      req.nextUrl.origin,
    );
    const errorCode = req.nextUrl.searchParams.get("error") ?? "";

    if (errorCode && errorCode !== "CredentialsSignin") {
      const notice = new URL("/auth/notice", req.url);
      notice.searchParams.set("reason", errorCode);
      if (relCallback) notice.searchParams.set("callbackUrl", relCallback);
      return NextResponse.redirect(notice, 302);
    }

    if (rawCallback !== null && relCallback !== rawCallback) {
      const cleaned = new URL(req.url);
      if (relCallback) cleaned.searchParams.set("callbackUrl", relCallback);
      else cleaned.searchParams.delete("callbackUrl");
      return NextResponse.redirect(cleaned, 302);
    }
  }

  // ── Admin "Log in as" (act-as): VERIFIED, not merely present ───────────────
  // SECURITY (privilege escalation, fixed 2026-08-02). This flag EXEMPTS the
  // editor/VA confinement gates below AND the role=BRAND creator wall, so it is
  // an AUTHORIZATION input, not a hint. It used to be
  // `req.cookies.has(ADMIN_IMPERSONATION_COOKIE)` — PRESENCE ONLY.
  //
  // The real cookie is httpOnly, so client JS can never READ one — but nothing
  // stopped a logged-in staff seat from MINTING one:
  //   document.cookie = "admin_impersonation=x; path=/"
  // …which lifted an EDITOR/VA out of their /editor|/va confinement and let them
  // reach /api/brand/*. The forged token never verified downstream
  // (lib/admin/effective-user.ts `readAdminImpersonationClaim` fails the
  // signature and passes the session through untouched), so the request landed
  // as the REAL editor — whom lib/brand-auth.ts then resolved as a brand
  // MANAGER. That "it doesn't verify downstream" property is what made the bug
  // land as a privilege ESCALATION instead of a 401; it is not a mitigation.
  //
  // Verify the HS256 signature + the `rippleugc:admin-impersonation` audience
  // here so a forged cookie exempts NOTHING. Edge-safe and cheap:
  // lib/admin/impersonation-cookie.ts imports jose only, and
  // verifyAdminImpersonationToken short-circuits to null on an absent value —
  // the HMAC verify runs only when a cookie is actually presented, and any
  // throw (missing NEXTAUTH_SECRET included) resolves to null, i.e. fail-closed.
  //
  // This does NOT replace the server-side trust chain: the claim's adminId,
  // the DB admin re-check and the live audit row are still validated on every
  // request in lib/admin/impersonation.ts. Middleware only proves the cookie is
  // OURS.
  //
  // ⛳ AND WHO IS HOLDING IT (security, 2026-09-06). "Ours" was not enough.
  // A signature proves the cookie was minted by us; it says nothing about the
  // browser presenting it, and this token stays valid for its full
  // ADMIN_IMPERSONATION_MAX_AGE_SEC (2h) no matter what happens in between.
  // Two ways that turned into an escalation, both with a genuinely signed,
  // genuinely in-date cookie:
  //
  //  - REVOKED. `endAdminImpersonation` closes the audit row (`endedAt`) and
  //    returns a cookie-clearing directive. The row close is the real
  //    revocation and every server-side consumer honours it — but the EDGE
  //    cannot read that row, and clearing depends on the response reaching
  //    the browser that holds the cookie. Any surviving copy kept exempting.
  //  - DEMOTED. An admin dropped to EDITOR / VA / BRAND keeps the cookie for
  //    the rest of its 2h. Their account is now confined; the cookie lifted
  //    the confinement, and `sessionIsEditor` below is computed from THEIR
  //    token, so they walked straight into the creator product.
  //
  // The fix is the pattern this codebase already uses for edge authorization,
  // not a database call the edge cannot make: `token.adminRole` is carried in
  // the NextAuth JWT precisely so middleware can decide admin things without
  // Prisma (lib/auth.ts — "carried so middleware.ts (edge, no Prisma) can let
  // a partner account reach /admin at all"), and it is re-read from the row on
  // the ~5-minute role-refresh cadence, so a demotion propagates on its own.
  //
  // So bind the claim to the live session, which the edge already holds:
  //   1. the claim's `adminId` IS the signed-in user — a cookie copied to, or
  //      left behind on, any other account exempts nothing; and
  //   2. that user is STILL a full admin — the same `adminRole === "ADMIN"`
  //      every server-side consumer of this cookie re-checks against the
  //      database, and the same bar `POST /api/admin/impersonate` requires to
  //      mint one (bare `requireAdmin()`, full admin only).
  //
  // What that leaves is a still-live full admin holding a revoked cookie. They
  // keep the edge exemption until it expires — and it buys them nothing: the
  // exemptions below only lift editor/VA/BRAND confinement, which an admin
  // account is not subject to anyway, and the act-as swap itself is still
  // refused server-side by the closed audit row.
  //
  // Cost: one extra `getToken` on requests that present a VERIFIED admin act-as
  // cookie, and none at all on any other request — the JWT decrypt is skipped
  // entirely when there is no claim to bind.
  const adminImpersonationClaim = await verifyAdminImpersonationToken(
    req.cookies.get(ADMIN_IMPERSONATION_COOKIE)?.value,
  );
  let adminActingAs = false;
  if (adminImpersonationClaim) {
    const actorToken = await getToken({
      req,
      secret: process.env.NEXTAUTH_SECRET,
    });
    adminActingAs =
      (actorToken?.id as string | undefined) ===
        adminImpersonationClaim.adminId &&
      (actorToken?.adminRole as string | undefined) === "ADMIN";
  }

  // ── "Preview as a team-member role": the previewed SEAT'S SURFACE ──────────
  // An org owner previewing an EDITOR/HEAD_EDITOR/VA seat has to be able to
  // OPEN that seat's workspace — a VA works at /va, an editor at /editor, and
  // neither is reachable from the leader dashboard. Without this exemption the
  // "Non-<role> reaching the <role> surface" branches below bounce the owner
  // straight back to /dashboard, which is exactly why "view as" read as broken:
  // the preview started, the banner appeared, and the page never loaded.
  //
  // VERIFIED, NOT MERELY PRESENT — same rule as `adminActingAs` above and for
  // the same reason: this is an AUTHORIZATION input, so a cookie a logged-in
  // staff seat could mint with `document.cookie = "rc_preview_role=x"` must
  // exempt NOTHING. `verifyPreviewRoleToken` checks the HS256 signature AND the
  // `rippleugc:preview-role` audience (so a View-as / admin / student-view
  // token replayed under this name fails), returns null on an absent value, and
  // never throws. Edge-safe: lib/org/preview-role-cookie.ts imports jose only.
  //
  // This is the COARSE gate only. It proves the cookie is ours and names the
  // seat role; it proves nothing about WHO holds it. The rest of the trust chain
  // — the viewer still owns that org, the audit row is still live, the target
  // still holds that exact non-owner seat, and the scope is pinned to that ONE
  // org — runs server-side on every request in lib/org/preview-role-session.ts
  // (`resolveLivePreviewRole`), which requireEditor()/requireVa() call. Edge has
  // no Prisma, so it cannot run here.
  //
  // Writes stay blocked throughout: the non-GET wall
  // (lib/community/mutation-guard.ts) already refuses every mutating /api
  // request while this cookie is present.
  const previewRoleClaim = await verifyPreviewRoleToken(
    req.cookies.get(PREVIEW_ROLE_COOKIE)?.value,
  );
  const previewingEditorSeat =
    previewRoleClaim?.role === "EDITOR" ||
    previewRoleClaim?.role === "HEAD_EDITOR";
  const previewingVaSeat = previewRoleClaim?.role === "VA";

  // ── Editor route protection ─────────────────────────────────────────────────
  // Video-EDITOR staff accounts (a BrandTeamMember with role="EDITOR") see ONLY
  // the editor dashboard. Identity is derived from the JWT's `teamMemberships`
  // claim, NOT a global role. This is the security boundary — the editor
  // page/APIs additionally enforce org + assignment scoping server-side
  // (lib/editor/auth.ts).
  //
  //  - An editor anywhere OTHER than the editor surface is bounced to /editor
  //    (pages) or 403'd (APIs). NextAuth routes stay reachable so they can log
  //    out / refresh the session.
  //  - A NON-editor hitting the editor surface is redirected to /dashboard
  //    (page) or 403'd (API); anonymous page hits go to /login.
  const isEditorPage = pathname === "/editor" || pathname.startsWith("/editor/");
  const isEditorApi = pathname.startsWith("/api/editor");
  {
    const token = await getToken({
      req,
      secret: process.env.NEXTAUTH_SECRET,
    });
    const isEditor = sessionIsEditor(
      token
        ? {
            role: token.role as string | undefined,
            teamMemberships: token.teamMemberships as
              | { orgType?: string; role?: string }[]
              | undefined,
          }
        : undefined,
    );

    if (isEditor) {
      const isEditorSurface = isEditorPage || isEditorApi;
      const isAuthApi = pathname.startsWith("/api/auth");
      // Dual-account exemption: an editor who opted INTO a creator account
      // (`isCreatorEnabled`) keeps /editor AND gains the creator surfaces — both
      // the creator PAGES (isCreatorPage) AND the allowlisted creator DATA APIs
      // (isCreatorApi, lib/creator/api-prefixes.ts), so their creator side is no
      // longer a dead shell. The flag ADDS creator surfaces; it never removes
      // editor access. Undefined/false ⇒ still fully confined (regression
      // default). Everything OUTSIDE the page set + API allowlist (e.g.
      // /api/brand, /api/admin) stays 403'd.
      // isCreatorBootstrapApi (enable-creator) is exempt UNCONDITIONALLY —
      // BEFORE the flag check — so an UNFLAGGED editor can make the opt-in call.
      const editorCreatorExempt =
        isCreatorBootstrapApi ||
        ((isCreatorPage || isCreatorApi) && token?.isCreatorEnabled === true);
      // Org-CONTENT APIs (Resources + Courses/Recorded calls). The editor's own
      // /editor/resources page calls these; it is inside /editor so it needs no
      // exemption. (/editor/recorded-calls was retired on 2026-08-27 — owner:
      // *"recorded calls get rid of"* — but /va and /brand still call these.) Scoping to the
      // editor's own org is done server-side by requireOrgLeader — this only
      // opens the edge. See lib/org/staff-content-access.ts.
      // isTeamInviteAcceptSurface: an existing editor accepting a SECOND org's
      // team invite (multi-seat) must reach the landing page + accept POST.
      if (
        !isEditorSurface &&
        !isAuthApi &&
        !adminActingAs &&
        !isTeamInviteAcceptSurface &&
        // The per-user Discord identity link (see isDiscordLinkSurface above):
        // the ONLY writer of User.discordUserId, needed by EVERY confined
        // editor, flagged or not. Dropping this clause 403s the editor payout
        // gate and the onboarding Discord step into a permanent dead end.
        !isDiscordLinkSurface &&
        // The editor's own inbox (see isOwnNotificationsSurface above): the
        // bell is mounted on their shell and every call it makes 403'd here.
        !isOwnNotificationsSurface &&
        // A token-authed unsubscribe link (see isEmailUnsubscribe above).
        !isEmailUnsubscribe &&
        // The reference video + its details (see isInspirationReadSurface
        // above). Without this the editor marketplace cannot show the one
        // thing a claim decision rests on.
        !isInspirationReadSurface &&
        !editorCreatorExempt &&
        !isStaffOrgContentApi(pathname)
      ) {
        if (pathname.startsWith("/api/")) {
          return NextResponse.json({ error: "Forbidden" }, { status: 403 });
        }
        return NextResponse.redirect(new URL("/editor", req.url));
      }
    } else if (isEditorPage || isEditorApi) {
      // Non-editor reaching the editor surface. An owner previewing an editor
      // seat (verified above) is admitted here — that IS the feature.
      //
      // So is a live read-only "View as" (rc_impersonate): a leader viewing one
      // of their own members must see that member's editing workspace (owner,
      // 2026-08-23). Cookie PRESENCE is all Edge can check (no Prisma here) and
      // is all that is needed — it only declines to redirect. The real decision
      // is `requireEditor()` server-side, which resolves the member's seats
      // FENCED to the one bound org and 403s a member with no seat there. The
      // non-GET wall above already keeps every such request read-only.
      if (
        !adminActingAs &&
        !previewingEditorSeat &&
        !req.cookies.has(IMPERSONATION_COOKIE)
      ) {
        if (!token) {
          if (isEditorPage) {
            const loginUrl = new URL("/login", req.url);
            loginUrl.searchParams.set("callbackUrl", selfPath);
            return NextResponse.redirect(loginUrl);
          }
          return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        if (isEditorPage) {
          return NextResponse.redirect(new URL("/dashboard", req.url));
        }
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    }
  }

  // ── VA (virtual-assistant) route protection ─────────────────────────────────
  // VA staff accounts (a BrandTeamMember with role="VA") see ONLY the VA
  // workspace. Identity is derived from the JWT's `teamMemberships` claim, NOT
  // a global role (VAs are provisioned as coaching accounts, global role
  // CREATOR). This is the security boundary — the VA page/APIs additionally
  // enforce org + assignment scoping server-side (lib/va/auth.ts requireVa).
  //
  //  - A VA anywhere OTHER than the VA surface is bounced to /va (pages) or
  //    403'd (APIs). NextAuth routes stay reachable so they can log out /
  //    refresh the session.
  //  - A NON-VA hitting the VA surface is redirected to /dashboard (page) or
  //    403'd (API); anonymous page hits go to /login.
  const isVaPage = pathname === "/va" || pathname.startsWith("/va/");
  const isVaApi = pathname.startsWith("/api/va");
  // There is NO public bypass of the VA gate any more: the ICS feed and the
  // whole in-app warmup product it fed were deleted (see the tombstone above),
  // and production's leftover `!isPublicCalendarFeed` guard came across in the
  // 2026-08-26 catch-up merge referencing a name that no longer exists. Dropping
  // the guard rather than restoring the name is the strictly safer resolution and
  // the one the tombstone asks for. The old comment continued:
  // blanket for its EXACT GET path only — token-authed in the route.
  {
    const token = await getToken({
      req,
      secret: process.env.NEXTAUTH_SECRET,
    });
    const isVa = sessionIsVa(
      token
        ? {
            role: token.role as string | undefined,
            teamMemberships: token.teamMemberships as
              | { orgType?: string; role?: string }[]
              | undefined,
          }
        : undefined,
    );

    if (isVa) {
      const isVaSurface = isVaPage || isVaApi;
      const isAuthApi = pathname.startsWith("/api/auth");
      // Dual-account exemption (mirrors the editor block): a VA who opted INTO a
      // creator account (`isCreatorEnabled`) keeps /va AND gains the creator
      // surfaces — the creator PAGES (isCreatorPage) AND the allowlisted creator
      // DATA APIs (isCreatorApi). Undefined/false ⇒ still fully confined.
      // Everything outside the page set + API allowlist (incl. /api/brand,
      // /api/admin) stays 403'd.
      // isCreatorBootstrapApi (enable-creator) is exempt UNCONDITIONALLY — BEFORE
      // the flag check — so an UNFLAGGED VA can make the opt-in call.
      const vaCreatorExempt =
        isCreatorBootstrapApi ||
        ((isCreatorPage || isCreatorApi) && token?.isCreatorEnabled === true);
      // Org-CONTENT APIs — same exemption as the editor block above; the VA's
      // /va/resources + /va/recorded-calls pages live inside /va and call these.
      if (
        !isVaSurface &&
        !isAuthApi &&
        !adminActingAs &&
        // Same team-invite exemption as the editor block above: a VA opening a
        // (possibly second) org's invite link must reach the landing page +
        // accept POST. The accept route itself refuses a second confined seat
        // (409 cross-org-staff).
        !isTeamInviteAcceptSurface &&
        // Same identity-link exemption as the editor block above.
        !isDiscordLinkSurface &&
        // Same unsubscribe-link exemption as the editor block above.
        !isEmailUnsubscribe &&
        !vaCreatorExempt &&
        !isStaffOrgContentApi(pathname)
      ) {
        if (pathname.startsWith("/api/")) {
          return NextResponse.json({ error: "Forbidden" }, { status: 403 });
        }
        return NextResponse.redirect(new URL("/va", req.url));
      }
    } else if (isVaPage || isVaApi) {
      // Non-VA reaching the VA surface. An owner previewing a VA seat (verified
      // above) is admitted here — that IS the feature.
      if (!adminActingAs && !previewingVaSeat) {
        if (!token) {
          if (isVaPage) {
            const loginUrl = new URL("/login", req.url);
            loginUrl.searchParams.set("callbackUrl", selfPath);
            return NextResponse.redirect(loginUrl);
          }
          return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        if (isVaPage) {
          return NextResponse.redirect(new URL("/dashboard", req.url));
        }
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    }
  }

  // ── Claude / ChatGPT consent page (MCP spec SR-11) ─────────────────────────
  // A signed-out visitor gets a real 307 to /login. The page's own redirect()
  // streams behind app/loading.tsx and arrives as a 200 + meta refresh, which
  // is the HTML-on-an-OAuth-URL shape Safe Browsing has flagged before. Only
  // the opaque request id travels; never a client URL.
  if (pathname === "/connect/ai" && req.method === "GET") {
    const token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET });
    if (!token) {
      const rid = req.nextUrl.searchParams.get("req") ?? "";
      const loginUrl = new URL("/login", req.url);
      loginUrl.searchParams.set("callbackUrl", `/connect/ai?req=${/^[A-Za-z0-9_-]{22}$/.test(rid) ? rid : ""}`);
      return NextResponse.redirect(loginUrl);
    }
  }

  // ── Brand route protection ─────────────────────────────────────────────────
  const isBrandPage = pathname === "/brand" || pathname.startsWith("/brand/");
  const isBrandApi = pathname.startsWith("/api/brand");

  if (isBrandPage || isBrandApi) {
    const token = await getToken({
      req,
      secret: process.env.NEXTAUTH_SECRET,
    });

    if (!token) {
      if (isBrandPage) {
        const loginUrl = new URL("/login", req.url);
        loginUrl.searchParams.set("callbackUrl", selfPath);
        return NextResponse.redirect(loginUrl);
      }
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
  }

  // ── Creator route protection: redirect brand users to /brand/dashboard ─────
  // (CREATOR_ROUTE_PREFIXES / isCreatorOnboarding / isCreatorPage are computed
  // once near the top of this function so the editor/VA gates can share them.)
  if (isCreatorPage) {
    const token = await getToken({
      req,
      secret: process.env.NEXTAUTH_SECRET,
    });

    // Not logged in at all — send page requests to login (mirrors the brand/
    // admin branches). Previously the creator shell rendered for anonymous
    // users because the page layouts/components had no auth guard and this
    // branch only redirected BRAND users.
    if (!token) {
      const loginUrl = new URL("/login", req.url);
      loginUrl.searchParams.set("callbackUrl", selfPath);
      return NextResponse.redirect(loginUrl);
    }

    // Read-only "View as" exemption: a community leader is role=BRAND. When an
    // active impersonation session is present (rc_impersonate cookie), do NOT
    // eject them off the creator pages — let the page render so they can browse
    // the impersonated creator's app. Reads swap to the creator via
    // resolveActingUserId; the non-GET block above already prevents writes.
    // Cookie presence is sufficient here (Edge-safe); the full signature/leader/
    // liveness checks run server-side on each read.
    //
    // Admin "Log in as" exemption (admin_impersonation cookie): a BRAND-role
    // ADMIN acting as a creator must likewise not be bounced off creator
    // pages. The cookie's SIGNATURE + audience are verified above
    // (`adminActingAs`) — presence alone is forgeable and is never sufficient.
    // Edge runtime still has NO Prisma, so the rest of the trust chain
    // (live-session binding + DB admin re-check + live audit row) runs in the
    // server guards on every request.
    // Dual-account exemption: a role=BRAND owner who opted INTO a creator
    // account (`isCreatorEnabled`) keeps full access to the creator surfaces —
    // the flag ADDS them without touching brand access. Undefined/false ⇒
    // still ejected (the regression-guarded default for every existing brand).
    //
    // Unified-settings carve-out (feature #71): /settings is the ONE canonical
    // settings page, composed by facet, and MUST be reachable by a role=BRAND
    // owner (brand OR community leader) so their brand/community settings render
    // there. So the wall does NOT eject them from the EXACT /settings path. It
    // stays in CREATOR_ROUTE_PREFIXES, so the !token→login guard above and the
    // editor/VA confinement are untouched; only the role=BRAND ejection is
    // skipped, and only for /settings — every OTHER creator route still ejects a
    // flagless brand owner. The page itself renders ONLY facet-justified groups
    // (a non-enabled brand owner sees no creator surface).
    if (
      (token.role as string | undefined) === "BRAND" &&
      token.isCreatorEnabled !== true &&
      pathname !== "/settings" &&
      !req.cookies.has(IMPERSONATION_COOKIE) &&
      !adminActingAs
    ) {
      return NextResponse.redirect(new URL("/brand/dashboard", req.url));
    }
  }

  // ── /inspiration: logged-out bounce KEEPS the deep link ─────────────────────
  // The Discord trending drop links `/inspiration?video=<id>`
  // (lib/inspiration/deep-link.ts). The page's own layout guard redirects a
  // signed-out visitor to a bare `/login` — it has no query string to carry —
  // so the link was lost at sign-in. Only the NO-TOKEN case is handled here;
  // /inspiration stays out of CREATOR_ROUTE_PREFIXES, so brand/editor/VA
  // routing is unchanged.
  if (pathname === "/inspiration") {
    const token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET });
    if (!token) {
      const loginUrl = new URL("/login", req.url);
      loginUrl.searchParams.set("callbackUrl", selfPath);
      return NextResponse.redirect(loginUrl);
    }
  }

  // ── Admin route protection ─────────────────────────────────────────────────
  const isAdminPage = pathname === "/admin" || pathname.startsWith("/admin/");
  const isAdminApi = pathname.startsWith("/api/admin");

  if (isAdminPage || isAdminApi) {
    const token = await getToken({
      req,
      secret: process.env.NEXTAUTH_SECRET,
    });

    // Not logged in at all — redirect page requests to login, 401 for API
    if (!token) {
      if (isAdminPage) {
        const loginUrl = new URL("/login", req.url);
        loginUrl.searchParams.set("callbackUrl", selfPath);
        return NextResponse.redirect(loginUrl);
      }
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // ── THE ONE WAY OUT, WHICH THIS WALL USED TO BLOCK (2026-09-06) ────────
    //
    // ⛔ A DEMOTED ADMIN WAS TRAPPED IMPERSONATING SOMEBODY, PERMANENTLY.
    // `app/api/admin/impersonate/exit/route.ts` says in its own docblock that
    // it is *"Deliberately NOT requireAdmin: an admin demoted mid-session must
    // still be able to clear the cookie"* — and this coarse wall 403'd it
    // before the handler was ever reached, so that intent was dead text.
    // Measured on the QA lane with a refreshed JWT carrying adminRole USER and
    // zero grants:
    //
    //   POST /api/admin/impersonate/exit   -> 403 {"error":"Forbidden"}
    //   POST /api/auth/clear-impersonation -> 200, but it deletes only
    //                                         `rc_impersonate`, never
    //                                         `admin_impersonation`
    //   AdminImpersonationSession.endedAt   -> NULL, and nothing can close it
    //
    // So the browser keeps a cookie the person cannot clear and the audit row
    // stays LIVE forever — the record says they are still acting as someone
    // else, which is worse than useless in an audit table.
    //
    // Safe to admit, checked against the handler rather than assumed: it
    // requires a logged-in session (401 otherwise), resolves `userId` from that
    // session, and passes ONLY that id to `endAdminImpersonation`. It reads no
    // id from the request, grants nothing, and can end nobody else's session.
    // The claim it clears had already stopped validating at demotion, so this
    // is cookie hygiene and audit hygiene, not an authority.
    //
    // ⚠️ WHOLE PATH, POST ONLY. The sibling `/api/admin/impersonate` (the START)
    // must stay walled — that one IS an authority — and nothing deeper inherits.
    const isImpersonationExit =
      req.method === "POST" && pathname === "/api/admin/impersonate/exit";

    // Logged in but not an admin — redirect to dashboard (page) or 403 (API).
    //
    // A SCOPED admin (a partner: adminRole is still USER, but the row carries
    // capabilities — lib/admin/capabilities.ts) passes THIS wall and no other.
    // This is a coarse "may reach the admin surface at all" gate, deliberately
    // not an authorisation decision: every /api/admin route re-checks with
    // `requireAdmin()` (full admin) or `requireAdmin(CAPABILITY)` against the
    // database, so a route that did not opt in still 403s for them.
    if (
      !isImpersonationExit &&
      (token.adminRole as string | undefined) !== "ADMIN" &&
      !hasAnyAdminGrant(token.adminCapabilities)
    ) {
      if (isAdminPage) {
        return NextResponse.redirect(new URL("/dashboard", req.url));
      }
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    /**
     * ── WALL 1: PER-PAGE, for a SCOPED admin (owner 2026-08-27) ─────────────
     * Owner: *"pages as a higher level thing in case I dont want some admins to
     * see certain pages entirely"*.
     *
     * Before this, ANY holder of ANY capability could type
     * /admin/escrow/<brandId> and load the break-glass adjustment UI. The
     * writes 403'd, but the shell rendered, and that is exactly the thing the
     * owner asked to be able to switch off.
     *
     * DENIAL-ONLY, and the token is a HINT, never authority: a page that gets
     * past here still has its own server guard (app/admin/escrow/layout.tsx)
     * and every route behind it re-reads the row. An UNCLAIMED /admin path
     * (`adminSurfaceForPath` → null) denies, so a new standalone admin page
     * ships full-admin-only rather than open.
     *
     * `/api/admin` deliberately gets NO path→surface rule here — the routes are
     * the authority and they are gated one by one.
     */
    if (isAdminPage && (token.adminRole as string | undefined) !== "ADMIN") {
      const surface = adminSurfaceForPath(pathname);
      const allowed = grantedSurfaces(token.adminCapabilities);
      if (pathname !== "/admin" && (surface === null || !allowed.includes(surface))) {
        return NextResponse.redirect(new URL("/admin", req.url));
      }
    }
  }

  // ── Set CSP on response ────────────────────────────────────────────────────
  // Forward the nonce to the SSR render via a request header. Next.js reads it
  // from the CSP header to nonce its own scripts; app/layout.tsx reads x-nonce
  // to nonce the inline JSON-LD block.
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);

  return response;
}

export const config = {
  matcher: [
    /*
     * Match all request paths except genuine static assets:
     * - _next/static (build output) and _next/image (the image optimizer)
     * - the public/ asset DIRECTORIES (features, fonts, images, models, slider)
     * - any SINGLE-SEGMENT dotted path — the files sitting at the root of
     *   public/: favicon.ico, icon.png, robots.txt, og-image.png, the logos…
     *
     * ⚠️ SECURITY — an asset exclusion must NEVER span a "/". This read
     * `.*\\.(?:svg|png|jpg|jpeg|gif|webp|woff2?|ttf|otf|eot)$`, and in a JS
     * regex "." matches "/" as well, so the lookahead swallowed WHOLE PATHS:
     * /campaigns/x.png, /posts/x.png, /editor/x.png, /va/x.png,
     * /brand/creators/x.png, /admin/anything.png and /api/admin/x.png never
     * entered this middleware. Next still routed them to the real dynamic
     * pages (a dynamic segment matches any non-slash string, dots included),
     * and middleware is the ONLY server-side gate those pages have — their
     * layouts are "use client" defence-in-depth. So appending ".png" to a URL
     * skipped, in one move: the anonymous-visitor wall on creator pages, the
     * editor and VA confinement, the brand and admin walls, the read-only
     * impersonation non-GET wall, and the CSP header. Any control added to
     * this file later inherited the hole for free — that is the class, not the
     * single route.
     *
     * ⚠️ `fonts/` IS IN THE CARVE-OUT FOR A REASON, and it must stay. Without
     * it this matcher runs the full auth/confinement chain on
     * `/fonts/*.woff2`, and the editor-confinement rule 307s the request to an
     * HTML page. The browser then reports "Failed to decode downloaded font" —
     * a message that names the font and says nothing about middleware, so it
     * reads as a corrupt file. Caught with the Urdu Nastaliq face
     * (app/globals.css): `curl` fetched it 200 while the real page got a 307,
     * because the redirect is cookie-dependent. A static font in /public is
     * never a protected resource. It is a DIRECTORY carve-out now, not an
     * extension rule, so it cannot swallow a path the way the old one did.
     *
     * `[^/]+\\.[^/]+$` cannot cross a segment boundary, and the directory
     * carve-outs are literal prefixes of public/ folders that have no route in
     * app/. Both halves are pinned by
     * __tests__/middleware-matcher-asset-bypass.test.ts, which also fails if an
     * app route is ever added under one of those directory names.
     *
     * `landing/` (2026-11-16, Vercel cost pass): the landing page's tiles,
     * device models and stickers under public/landing/ were 80 of 475 sampled
     * middleware invocations — each one a billed invocation and observability
     * event for a public static file.
     */
    "/((?!_next/static|_next/image|features/|fonts/|images/|landing/|models/|slider/|[^/]+\\.[^/]+$).*)",
  ],
};
