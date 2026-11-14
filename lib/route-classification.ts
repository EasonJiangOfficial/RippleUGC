/**
 * Pure pathname classifiers used by AppLayout to decide:
 *
 *   1. Should the route force a /login redirect for unauthenticated users?
 *      (`isPublicPage` — when false, AppLayout pushes /login.)
 *   2. Should the route render WITHOUT the sidebar/app-shell chrome?
 *      (`isShellLessPage` — true for marketing, auth, the trial-gate
 *      decision page, the public Portfolio Maker tool, and the public
 *      `/portfolio/[id]/keep` relay.)
 *
 * Extracted here so the rules are unit-testable without spinning up React,
 * NextAuth, or jsdom. AppLayout still owns the loading-state UI and the
 * router.push side-effects — this module only answers boolean questions
 * about a given pathname (+ auth status for the one rule that needs it).
 *
 * Adding a new route? Add a `pathname.startsWith(...)` line here and a
 * matching test case in `__tests__/route-classification.test.ts` — never
 * tack on a new boolean directly inside AppLayout.
 */

export type AuthStatus = "loading" | "unauthenticated" | "authenticated";

export interface RouteClassification {
  isPublicPage: boolean;
  isOnboarding: boolean;
  isPortfolioMaker: boolean;
  /**
   * `/portfolio` and `/portfolio/[id]/keep` — the public keep-it-live relay
   * reached from a deployed static portfolio's "Keep this site live"
   * button. Visitors are almost always not logged into Ripple. (It was a
   * PAYMENT relay until 2026-08-08; the portfolio is free now and the relay
   * only confirms ownership.)
   */
  isPortfolioRelay: boolean;
  /**
   * `/marketplace` (discovery directory) and `/creators/[slug]` (public creator
   * profiles). A true public marketplace surface: browsable logged-out AND
   * shell-less even when a creator/brand is logged in — it represents creators
   * to the outside world, so it never wears the app sidebar.
   */
  isMarketplace: boolean;
  /**
   * `/editor` — the editor dashboard. An EDITOR account's ONLY surface. Always
   * shell-less: editors must never see the creator sidebar/nav. Auth is
   * enforced by middleware (bounces non-editors) + the page's requireEditor.
   * Also EXEMPT from AppLayout's org-onboarding bounce: a BRAND-role seat in
   * an un-onboarded org cannot finish `/onboarding/brand` (that tour is the
   * org owner's), so ejecting them there walls them out of this workspace.
   */
  isEditor: boolean;
  /**
   * `/va` (+ `/va/*`) — the virtual-assistant workspace. Auth-required (NOT
   * public) but always shell-less: a VA never wears the creator/brand sidebar
   * (its nav must show ONLY the VA workspace). The middleware /va gate is the
   * security boundary; this only controls chrome. Also EXEMPT from AppLayout's
   * org-onboarding bounce, for the same seat-holder reason as {@link isEditor}.
   */
  isVaWorkspace: boolean;
  /**
   * `/community-view/[communityId]` (+ any `?tab=` sub-route) — the
   * CREATOR-FACING (member) view of a community, reached after joining via a
   * community invite link/code. Auth-required (NOT public — an
   * unauthenticated visitor is still bounced to /login) but EXEMPT from
   * AppLayout's onboarding-completion redirect: a creator who joined a
   * community must be able to browse it (leaderboard/courses/roadmap — no
   * money, no posting, per the page's own docblock) WITHOUT first finishing
   * the full onboarding wizard, or the invite link bounces them away from the
   * very thing it invited them to. The membership + auth boundary is enforced
   * server-side by the page itself (notFound() for a non-member / anonymous
   * visitor); this flag only controls the CLIENT onboarding bounce. Every
   * OTHER creator surface (posting, payments, campaign creation) is
   * untouched — this exempts viewing only.
   */
  isCommunityMemberView: boolean;
}

export function classifyRoute(pathname: string): RouteClassification {
  const isAuthPage =
    pathname.startsWith("/login") ||
    // /auth/* — the form-less sign-in NOTICE surface (app/auth/notice), where
    // a failed or expired OAuth round trip lands so it never deposits the user
    // on a page with a password field (Google Safe Browsing "deceptive site").
    //
    // It MUST be classified public or the whole fix inverts: AppLayout's client
    // guard would push the anonymous visitor straight to /login, recreating the
    // exact credential-bearing-URL → password-form chain the notice page exists
    // to break. No middleware guard claims /auth/*, so this classifier is the
    // only thing standing between the page and a redirect. Verified by
    // rendering it — the first version of this page showed the LOGIN FORM.
    pathname.startsWith("/auth/") ||
    // The branded community sign-in page is a public auth entry point, but it
    // does NOT start with "/login" (it's "/community/login"), so it must be
    // listed explicitly — otherwise AppLayout treats it as a protected route
    // and redirects unauthenticated visitors to /login (making it unreachable).
    pathname === "/community/login" ||
    pathname.startsWith("/register") ||
    // /verify-email — the standalone recovery page for someone who closed the
    // register tab before entering their emailed code. It is by definition
    // reached while signed OUT, so without this entry AppLayout's client guard
    // bounces it to /login?callbackUrl=/verify-email and the page can never be
    // seen (confirmed by rendering it: the first version showed the LOGIN
    // FORM, exactly as the /auth/* note above describes).
    pathname === "/verify-email" ||
    pathname === "/forgot-password" ||
    // /connect/ai — the Claude / ChatGPT OAuth consent page. The page itself
    // sends a signed-out visitor to /login with the request id kept, and it must
    // stay shell-less and outside the creator plan wall: a lapsed creator has to
    // SEE "needs a plan" instead of being walled away (MCP spec §6.3, C19).
    pathname === "/connect/ai";
  const isPreviewPage = pathname.startsWith("/preview");
  const isLegalPage = pathname === "/privacy" || pathname === "/terms";
  // BOTH invite landing surfaces are public + shell-less:
  //   /invites/[token] — email magic-link invite (plural)
  //   /invite/[code]   — shareable invite-code link (singular)
  // The singular form must be listed explicitly: "/invites".startsWith check
  // does NOT match "/invite/abc", so without it a logged-out visitor is bounced
  // to /login and a fresh authenticated creator is bounced into onboarding —
  // in both cases they never reach the join.
  //   /team-invite/[token] — staff (editor/VA/manager) accept page. It runs its
  //     own register/verify flow, so a logged-out visitor must NOT be bounced
  //     to /login and a confined editor must not meet the creator plan gate.
  const isInvitePage =
    pathname.startsWith("/invites") ||
    pathname.startsWith("/invite/") ||
    pathname.startsWith("/team-invite/");
  // /pricing and /pricing/decide both render without the app shell. The
  // decision page is a full-screen trial gate — keeping the sidebar off it
  // means an expired-trial user cannot navigate away without deciding.
  const isPricingPage =
    pathname === "/pricing" || pathname.startsWith("/pricing/");
  // Portfolio Maker is a hybrid route: anonymous visitors use it as a
  // public, no-login tool, but a logged-in creator should see it inside
  // the normal app shell.
  const isPortfolioMaker = pathname.startsWith("/portfolio-maker");
  // The /portfolio/ namespace currently only contains the public keep-it-live
  // relay `/portfolio/[id]/keep`. The trailing "/" disambiguates from
  // /portfolio-maker so the prefix match can never collide. Any future
  // /portfolio/* route that needs auth must opt in explicitly (server-side
  // redirect in its own page) rather than rely on this client gate.
  const isPortfolioRelay =
    pathname === "/portfolio" || pathname.startsWith("/portfolio/");
  // Public creator marketplace — the discovery directory + public profiles.
  // Always public AND always shell-less (see isShellLessRoute), even for a
  // logged-in creator/brand: it's an outward-facing surface that must never
  // wear the app sidebar.
  const isMarketplace =
    pathname === "/marketplace" ||
    pathname.startsWith("/marketplace/") ||
    pathname.startsWith("/creators/");
  // The one-click email "Retry" flow's outcome page. Reached by a logged-OUT
  // creator who clicked "Retry" in a post-failure email — it MUST render
  // without forcing a /login redirect or wearing the app shell. It lives at
  // /retry-result (NOT /posts/*, which is a guarded creator prefix) precisely
  // so it can be public. See app/retry-result/page.tsx + the retry-link route.
  const isRetryResult = pathname === "/retry-result";
  // The dual-account signup bridge's post-login "enable your creator account"
  // step (feature #60). It must render public + shell-less for two reasons:
  //   1. Shell-less so an authenticated brand/community owner sees the clean
  //      bridge card, not their org sidebar.
  //   2. Treated as public so AppLayout's authenticated onboarding bounce
  //      (fetch /api/user/profile → push /onboarding) never yanks a
  //      not-yet-onboarded owner OFF this step. An unauthenticated visitor is
  //      redirected to /login BY THE PAGE ITSELF (with a callbackUrl back here),
  //      so skipping AppLayout's bare-/login redirect loses nothing.
  const isEnableCreatorBridge = pathname === "/enable-creator";
  // The self-serve EDITOR application step. Public + shell-less for the same
  // two reasons as the bridge above: an applicant is not an editor yet (they
  // hold no seat, so they must not wear a workspace), and AppLayout's
  // authenticated onboarding bounce would otherwise yank a freshly-registered
  // applicant straight off the form to CREATOR_HOME before they could fill it
  // in — `/api/auth/register` does not set `onboardingCompleted`, so EVERY new
  // signup arriving from /register?callbackUrl=/become-editor hits that bounce.
  // The page itself redirects an unauthenticated visitor to /register with a
  // callbackUrl back here, so skipping AppLayout's bare-/login push loses
  // nothing.
  const isBecomeEditor = pathname === "/become-editor";
  // The public EDITOR PITCH page — the marketing front door that
  // /become-editor's application step is not. Public + shell-less: its whole
  // audience is logged-out video editors. It deliberately lives at the PLURAL
  // /editors (outward-facing, like /creators/*) because middleware.ts confines
  // the singular /editor surface to accounts that already hold an editor seat;
  // its gate matches only "/editor" exactly or "/editor/", so this path is
  // untouched by it.
  const isEditorsPitch = pathname === "/editors";
  // The /fable design showcase (parallel landing rebuild by Claude Fable 5)
  // and its /fable/guide making-of page: public marketing surfaces, always
  // shell-less (they carry their own nav + footer).
  const isFableShowcase =
    pathname === "/fable" || pathname.startsWith("/fable/");
  // The ANONYMOUS public review link surface, /review/[token]. Public AND
  // shell-less, for the same reason as isRetryResult above: the whole point is
  // that a brand's reviewer — who has no Ripple account and never will — opens
  // a URL and can act. Without this classification AppLayout bounces the
  // visitor to /login and the feature is unreachable.
  //
  // It lives at /review/* (NOT /posts/*, which is a guarded creator prefix in
  // middleware.ts) precisely so it CAN be public — the same path-choice
  // reasoning the retry-result page documents.
  const isPublicReview = pathname.startsWith("/review/");
  const isOnboarding =
    pathname === "/onboarding" || pathname === "/onboarding/brand";
  // The editor dashboard — always shell-less (see isEditor doc above).
  const isEditor =
    pathname === "/editor" || pathname.startsWith("/editor/");
  // The VA workspace — auth-required but shell-less (see isVaWorkspace doc).
  const isVaWorkspace = pathname === "/va" || pathname.startsWith("/va/");
  // The community member view — auth-required, shell-FULL (see doc above).
  const isCommunityMemberView =
    pathname === "/community-view" || pathname.startsWith("/community-view/");

  const isPublicPage =
    pathname === "/" ||
    pathname === "/admin" ||
    isAuthPage ||
    isPreviewPage ||
    isLegalPage ||
    isInvitePage ||
    isPricingPage ||
    isPortfolioMaker ||
    isPortfolioRelay ||
    isMarketplace ||
    isRetryResult ||
    isFableShowcase ||
    isPublicReview ||
    isEnableCreatorBridge ||
    isBecomeEditor ||
    isEditorsPitch;

  return {
    isPublicPage,
    isOnboarding,
    isPortfolioMaker,
    isPortfolioRelay,
    isMarketplace,
    isEditor,
    isVaWorkspace,
    isCommunityMemberView,
  };
}

/**
 * Should the route render WITHOUT the app shell (no sidebar)?
 *
 * Rules:
 *   - Portfolio Maker becomes shell-FULL only for AUTHENTICATED visitors
 *     (logged-in creators get the normal app chrome around the public tool).
 *   - The /portfolio/ relay is ALWAYS shell-less — it's a single-purpose
 *     payment confirmation step and the sidebar would be confusing /
 *     misleading for any non-Ripple visitor.
 *   - Onboarding and any unauthenticated visitor also render shell-less.
 */
export function isShellLessRoute(
  route: RouteClassification,
  status: AuthStatus,
): boolean {
  return (
    (route.isPublicPage &&
      !(route.isPortfolioMaker && status === "authenticated")) ||
    route.isPortfolioRelay ||
    route.isMarketplace ||
    route.isVaWorkspace ||
    route.isEditor ||
    route.isOnboarding ||
    status === "unauthenticated"
  );
}

/** Creator subscription walls never block an org or staff workspace. */
export function isCreatorPlanGateRoute(pathname: string, role?: string): boolean {
  const route = classifyRoute(pathname);
  if (route.isPublicPage || route.isOnboarding || route.isEditor || route.isVaWorkspace || route.isCommunityMemberView) return false;
  if (/^\/(brand|community|admin|org|team)(\/|$)/.test(pathname)) return false;
  // Settings and billing are shared with org owners. A dual-account owner only
  // meets the creator decision after entering a creator-native destination.
  if (role === "BRAND") {
    return /^\/(dashboard|posts|campaigns|editing|auto-edit|inspiration|analytics|video-feedback|engagement|roadmap|credits|reconcile|finances|tools)(\/|$)/.test(pathname);
  }
  return true;
}
