/**
 * Middleware — dual-account creator opt-in (`token.isCreatorEnabled`).
 *
 * The flag ADDS the creator surfaces on top of an account's existing access; it
 * never removes anything. These tests pin, exhaustively and adversarially:
 *
 *   1. WALL REGRESSION — a role=BRAND owner WITHOUT the flag is still ejected
 *      from EVERY creator route prefix (the load-bearing middleware.ts eject).
 *   2. BRAND + flag → passes every creator prefix (the new behavior).
 *   3. EDITOR/HEAD_EDITOR + VA confinement: without the flag they stay confined
 *      to /editor|/va; WITH the flag they reach creator PAGES *and* the
 *      ALLOWLISTED creator DATA APIs (round 2 — CREATOR_SELF_SCOPED_API_ROUTES, a
 *      SEGMENT-EXACT route list) *and* keep their own workspace. The allowlist
 *      matrix pins: flagged ⇒ pass every listed self-scoped route but STILL 403
 *      on brand/admin/VA-management, on the BRAND-AUTHORITY posts routes
 *      (approve/reject/comments), on /api/user/delete, and on any unlisted
 *      /api/*; unflagged ⇒ byte-identical 403 on all of it EXCEPT the
 *      unconditional bootstrap route /api/user/enable-creator (see block 6).
 *   4. MANAGER team members (role=CREATOR, no editor/VA confinement) reach
 *      creator pages AND creator APIs untouched by the allowlist — the gates
 *      never applied to them (with or without the flag).
 *   5. Impersonation-cookie and admin paths are unchanged (regression).
 *
 * Mirrors the harness in __tests__/middleware-creator-auth.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { IMPERSONATION_COOKIE } from "@/lib/community/cookie";
import { ADMIN_IMPERSONATION_COOKIE } from "@/lib/admin/impersonation-cookie";

const mockGetToken = vi.hoisted(() => vi.fn());

vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { middleware } from "@/middleware";

/** Every creator PAGE prefix guarded by the wall (mirrors CREATOR_ROUTE_PREFIXES). */
const CREATOR_PAGE_PREFIXES = [
  "/dashboard",
  // No "/accounts": the Auto Poster redesign (D5) deleted that route. Its
  // surface is a modal on /posts/create, which "/posts" below already walls.
  "/campaigns",
  "/engagement",
  "/finances",
  "/posts",
  "/roadmap",
  "/settings",
  "/tools",
  "/video-feedback",
  "/billing",
];

// The unified-settings carve-out (feature #71): /settings is the ONE canonical
// settings page and MUST stay reachable by a flagless role=BRAND owner (brand or
// community leader), so the wall does NOT eject them from it — while every OTHER
// creator prefix still does. These are the prefixes the wall STILL ejects.
const WALL_EJECTED_PREFIXES = CREATOR_PAGE_PREFIXES.filter(
  (p) => p !== "/settings",
);

function reqFor(
  path: string,
  cookie?: string,
  method: string = "GET",
): NextRequest {
  const headers = cookie ? { cookie } : undefined;
  return new NextRequest(
    new Request(`https://app.test${path}`, { headers, method }),
  );
}

const EDITOR_TOKEN_BASE = {
  role: "CREATOR",
  teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }],
};
const VA_TOKEN_BASE = {
  role: "CREATOR",
  teamMemberships: [{ role: "VA", orgType: "BRAND" }],
};
const MANAGER_TOKEN_BASE = {
  role: "CREATOR",
  teamMemberships: [{ role: "MANAGER", orgType: "BRAND" }],
};

// Concrete instances of individually-verified session-self-scoped creator ROUTES
// (round-2 fix: an EXACT route list, no longer open prefixes). A flagged editor/VA
// must pass ALL of these; an unflagged one must 403 on ALL of them.
const ALLOWLISTED_API_SAMPLE = [
  "/api/dashboard",
  "/api/dashboard/instagram-insights",
  "/api/campaigns",
  "/api/campaigns/abc123",
  "/api/campaigns/abc123/videos",
  "/api/campaigns/abc123/videos/earnings",
  "/api/posts",
  "/api/posts/xyz",
  "/api/posts/xyz/insights",
  "/api/posts/xyz/retry-target",
  "/api/accounts/acc-1/cookies",
  "/api/finances/post-payment",
  "/api/videos/presign",
  "/api/videos/multipart/create",
  "/api/videos/multipart/complete",
  "/api/videos/multipart/abort",
  "/api/videos/serve",
  "/api/user/plan",
  "/api/user/profile",
  "/api/creator/dashboard-block-visibility",
  "/api/creator/brand-payout-info/brand-A",
  "/api/drive/folders",
  "/api/sapient/scans",
  "/api/tutorial/cleanup",
];
// BRAND-AUTHORITY + destructive routes that the round-1 `/api/posts` prefix wrongly
// admitted (approve/reject/comments authorize on brand/org context, not the
// session user; /api/user/delete nukes the whole account). A FLAGGED editor/VA
// MUST be 403'd on every one of these — this is the exact privilege-escalation
// blocker. Tested with each route's REAL method.
//
// MUTATION-SMOKE anchor (a): revert isCreatorApiPath to the old prefix match and
// these ALLOW-through (200), turning this suite RED.
const BRAND_AUTHORITY_DENIED: readonly { path: string; method: string }[] = [
  { path: "/api/posts/xyz/approve", method: "POST" },
  { path: "/api/posts/xyz/reject", method: "POST" },
  { path: "/api/posts/xyz/comments", method: "GET" },
  { path: "/api/posts/xyz/comments", method: "POST" },
  { path: "/api/user/delete", method: "DELETE" },
];
// Must STILL 403 for a flagged editor/VA — unlisted, brand/admin, VA-management,
// the deliberately-excluded creator-adjacent trees, and the brand-authority
// routes above.
const DENIED_API_SAMPLE = [
  "/api/brand/team",
  "/api/admin/impersonate/status",
  "/api/community/member/todos", // excluded whole tree (mixed self/org scoping)
  "/api/stripe/portal", // money surface stays behind the staff wall
  "/api/user", // no bare /api/user route — fail closed
  "/api/posts/xyz/approve", // brand authority — must never inherit the exemption
  "/api/posts/xyz/comments", // brand authority (checkBrandAccess)
  "/api/user/delete", // destructive whole-account delete
  "/api/foobar", // any unlisted /api/*
];

beforeEach(() => {
  vi.clearAllMocks();
});

describe("dual-account wall — role=BRAND owner", () => {
  it("WITHOUT the flag, still ejects from EVERY creator route prefix EXCEPT /settings (regression)", async () => {
    mockGetToken.mockResolvedValue({ role: "BRAND" });
    for (const prefix of WALL_EJECTED_PREFIXES) {
      const res = await middleware(reqFor(prefix));
      expect(res.status, `${prefix} should eject`).toBe(307);
      expect(res.headers.get("location") ?? "").toContain("/brand/dashboard");
    }
  });

  it("WITHOUT the flag, a role=BRAND owner REACHES /settings (unified-settings carve-out)", async () => {
    // Feature #71: the ONE canonical settings page renders the brand facet group
    // for a brand owner, so the wall must NOT eject them from /settings. Every
    // OTHER creator route still ejects them (asserted above).
    mockGetToken.mockResolvedValue({ role: "BRAND" });
    const res = await middleware(reqFor("/settings"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("the /settings carve-out is EXACT — a nested /settings/* path is still ejected", async () => {
    // Only the exact /settings page is carved out; there is no /settings/* creator
    // subroute, and a hypothetical one must remain walled (minimal surface).
    mockGetToken.mockResolvedValue({ role: "BRAND" });
    const res = await middleware(reqFor("/settings/anything"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/brand/dashboard");
  });

  it("WITHOUT the flag, ejects from a nested creator path too", async () => {
    mockGetToken.mockResolvedValue({ role: "BRAND" });
    const res = await middleware(reqFor("/campaigns/abc123"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/brand/dashboard");
  });

  it("WITH isCreatorEnabled=true, passes EVERY creator route prefix", async () => {
    mockGetToken.mockResolvedValue({ role: "BRAND", isCreatorEnabled: true });
    for (const prefix of CREATOR_PAGE_PREFIXES) {
      const res = await middleware(reqFor(prefix));
      expect(res.headers.get("location"), `${prefix} should pass`).toBeNull();
      expect(res.status, `${prefix} should pass`).toBe(200);
    }
  });

  it("WITH the flag, still passes a nested creator path", async () => {
    mockGetToken.mockResolvedValue({ role: "BRAND", isCreatorEnabled: true });
    const res = await middleware(reqFor("/campaigns/abc123"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("treats a non-true flag value as locked (still ejected)", async () => {
    // Malformed/legacy claim shapes must fail closed — only strict `true` opens.
    for (const bad of [false, undefined, "true", 1, null]) {
      mockGetToken.mockResolvedValue({ role: "BRAND", isCreatorEnabled: bad });
      const res = await middleware(reqFor("/dashboard"));
      expect(res.status, `flag=${String(bad)} must stay locked`).toBe(307);
      expect(res.headers.get("location") ?? "").toContain("/brand/dashboard");
    }
  });

  it("still exempts the flagless BRAND owner while impersonating (regression)", async () => {
    mockGetToken.mockResolvedValue({ role: "BRAND" });
    const res = await middleware(
      reqFor("/dashboard", `${IMPERSONATION_COOKIE}=signed.jwt.token`),
    );
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("does NOT eject a plain creator (no flag needed) — regression", async () => {
    mockGetToken.mockResolvedValue({ role: "CREATOR" });
    const res = await middleware(reqFor("/dashboard"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });
});

describe("dual-account wall — COMMUNITY owner (role=BRAND, orgType=COMMUNITY)", () => {
  // Round-3 dual accounts: a community leader is role=BRAND. The middleware wall
  // keys on ROLE, not orgType, so the community owner behaves IDENTICALLY to the
  // brand owner — unflagged ⇒ ejected to /brand/dashboard, flagged ⇒ admitted to
  // every creator route. (The redirect target is the shared /brand/dashboard
  // eject; the /brand layout then re-homes a community session to /community.)
  it("WITHOUT the flag, still ejects a community owner from EVERY creator route prefix EXCEPT /settings", async () => {
    mockGetToken.mockResolvedValue({ role: "BRAND", orgType: "COMMUNITY" });
    for (const prefix of WALL_EJECTED_PREFIXES) {
      const res = await middleware(reqFor(prefix));
      expect(res.status, `${prefix} should eject`).toBe(307);
      expect(res.headers.get("location") ?? "").toContain("/brand/dashboard");
    }
  });

  it("WITHOUT the flag, a community owner REACHES /settings (unified-settings carve-out)", async () => {
    // A community leader is role=BRAND; the unified settings page renders the
    // community facet group for them, so the wall must not eject them from
    // /settings.
    mockGetToken.mockResolvedValue({ role: "BRAND", orgType: "COMMUNITY" });
    const res = await middleware(reqFor("/settings"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("WITH isCreatorEnabled=true, admits a community owner to EVERY creator route prefix", async () => {
    mockGetToken.mockResolvedValue({
      role: "BRAND",
      orgType: "COMMUNITY",
      isCreatorEnabled: true,
    });
    for (const prefix of CREATOR_PAGE_PREFIXES) {
      const res = await middleware(reqFor(prefix));
      expect(res.headers.get("location"), `${prefix} should pass`).toBeNull();
      expect(res.status, `${prefix} should pass`).toBe(200);
    }
  });

  it("treats a non-true flag value on a community owner as locked (still ejected)", async () => {
    for (const bad of [false, undefined, "true", 1, null]) {
      mockGetToken.mockResolvedValue({
        role: "BRAND",
        orgType: "COMMUNITY",
        isCreatorEnabled: bad,
      });
      const res = await middleware(reqFor("/dashboard"));
      expect(res.status, `flag=${String(bad)} must stay locked`).toBe(307);
      expect(res.headers.get("location") ?? "").toContain("/brand/dashboard");
    }
  });
});

describe("dual-account confinement — EDITOR / HEAD_EDITOR", () => {
  it("WITHOUT the flag, an editor is still bounced off a creator page to /editor", async () => {
    mockGetToken.mockResolvedValue(EDITOR_TOKEN_BASE);
    const res = await middleware(reqFor("/dashboard"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/editor");
  });

  it("WITH the flag, an editor reaches creator PAGES", async () => {
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN_BASE, isCreatorEnabled: true });
    for (const prefix of ["/dashboard", "/posts", "/campaigns", "/billing"]) {
      const res = await middleware(reqFor(prefix));
      expect(res.headers.get("location"), `${prefix}`).toBeNull();
      expect(res.status, `${prefix}`).toBe(200);
    }
  });

  it("WITH the flag, an editor STILL reaches /editor (nothing removed)", async () => {
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN_BASE, isCreatorEnabled: true });
    const page = await middleware(reqFor("/editor"));
    expect(page.headers.get("location")).toBeNull();
    expect(page.status).toBe(200);
    const api = await middleware(reqFor("/api/editor/students"));
    expect(api.status).toBe(200);
  });

  it("HEAD_EDITOR with the flag reaches creator pages too", async () => {
    mockGetToken.mockResolvedValue({
      role: "CREATOR",
      isCreatorEnabled: true,
      teamMemberships: [{ role: "HEAD_EDITOR", orgType: "BRAND" }],
    });
    const res = await middleware(reqFor("/dashboard"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  // ── Round-2 allowlist matrix (REPLACES the round-1 KNOWN-LIMITATION test) ──
  it("NEW: a flagged editor PASSES every allowlisted creator DATA API", async () => {
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN_BASE, isCreatorEnabled: true });
    for (const path of ALLOWLISTED_API_SAMPLE) {
      const res = await middleware(reqFor(path));
      expect(res.status, `${path} should pass`).toBe(200);
    }
  });

  it("NEW: a flagged editor is STILL 403'd on unlisted / brand / admin / VA-management APIs", async () => {
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN_BASE, isCreatorEnabled: true });
    for (const path of DENIED_API_SAMPLE) {
      const res = await middleware(reqFor(path));
      expect(res.status, `${path} must stay 403`).toBe(403);
    }
  });

  it("BLOCKER: a flagged editor is 403'd on approve / reject / comments / delete (brand authority — real methods)", async () => {
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN_BASE, isCreatorEnabled: true });
    for (const { path, method } of BRAND_AUTHORITY_DENIED) {
      const res = await middleware(reqFor(path, undefined, method));
      expect(res.status, `${method} ${path} must be 403 even when flagged`).toBe(403);
    }
  });

  it("REGRESSION: an UNFLAGGED editor is 403'd on the SAME creator APIs (byte-identical to today)", async () => {
    mockGetToken.mockResolvedValue(EDITOR_TOKEN_BASE);
    for (const path of ALLOWLISTED_API_SAMPLE) {
      const res = await middleware(reqFor(path));
      expect(res.status, `${path} must 403 without the flag`).toBe(403);
    }
  });

  it("still keeps a flagged editor OUT of the VA workspace APIs (cross-staff confinement)", async () => {
    // /api/va is NOT allowlisted and NOT the editor's own surface — the flag
    // opens the creator surface, never another staff role's.
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN_BASE, isCreatorEnabled: true });
    const res = await middleware(reqFor("/api/va/today"));
    expect(res.status).toBe(403);
  });
});

describe("dual-account confinement — VA", () => {
  it("WITHOUT the flag, a VA is still bounced off a creator page to /va", async () => {
    mockGetToken.mockResolvedValue(VA_TOKEN_BASE);
    const res = await middleware(reqFor("/dashboard"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/va");
  });

  it("WITH the flag, a VA reaches creator PAGES", async () => {
    mockGetToken.mockResolvedValue({ ...VA_TOKEN_BASE, isCreatorEnabled: true });
    for (const prefix of ["/dashboard", "/posts", "/finances", "/billing"]) {
      const res = await middleware(reqFor(prefix));
      expect(res.headers.get("location"), `${prefix}`).toBeNull();
      expect(res.status, `${prefix}`).toBe(200);
    }
  });

  it("WITH the flag, a VA STILL reaches /va (nothing removed)", async () => {
    mockGetToken.mockResolvedValue({ ...VA_TOKEN_BASE, isCreatorEnabled: true });
    const page = await middleware(reqFor("/va"));
    expect(page.headers.get("location")).toBeNull();
    expect(page.status).toBe(200);
    const api = await middleware(reqFor("/api/va/today"));
    expect(api.status).toBe(200);
  });

  // ── Round-2 allowlist matrix (REPLACES the round-1 KNOWN-LIMITATION test) ──
  it("NEW: a flagged VA PASSES every allowlisted creator DATA API", async () => {
    mockGetToken.mockResolvedValue({ ...VA_TOKEN_BASE, isCreatorEnabled: true });
    for (const path of ALLOWLISTED_API_SAMPLE) {
      const res = await middleware(reqFor(path));
      expect(res.status, `${path} should pass`).toBe(200);
    }
  });

  it("NEW: a flagged VA is STILL 403'd on unlisted / brand / admin / VA-management APIs", async () => {
    mockGetToken.mockResolvedValue({ ...VA_TOKEN_BASE, isCreatorEnabled: true });
    for (const path of DENIED_API_SAMPLE) {
      const res = await middleware(reqFor(path));
      expect(res.status, `${path} must stay 403`).toBe(403);
    }
  });

  it("BLOCKER: a flagged VA is 403'd on approve / reject / comments / delete (brand authority — real methods)", async () => {
    mockGetToken.mockResolvedValue({ ...VA_TOKEN_BASE, isCreatorEnabled: true });
    for (const { path, method } of BRAND_AUTHORITY_DENIED) {
      const res = await middleware(reqFor(path, undefined, method));
      expect(res.status, `${method} ${path} must be 403 even when flagged`).toBe(403);
    }
  });

  it("REGRESSION: an UNFLAGGED VA is 403'd on the SAME creator APIs (byte-identical to today)", async () => {
    mockGetToken.mockResolvedValue(VA_TOKEN_BASE);
    for (const path of ALLOWLISTED_API_SAMPLE) {
      const res = await middleware(reqFor(path));
      expect(res.status, `${path} must 403 without the flag`).toBe(403);
    }
  });

  it("still keeps a flagged VA OUT of the editor workspace APIs (cross-staff confinement)", async () => {
    mockGetToken.mockResolvedValue({ ...VA_TOKEN_BASE, isCreatorEnabled: true });
    const res = await middleware(reqFor("/api/editor/students"));
    expect(res.status).toBe(403);
  });
});

describe("dual-account — MANAGER team member (role=CREATOR, no confinement)", () => {
  // Managers are BrandTeamMember role=MANAGER, session role=CREATOR. They are
  // subject to NEITHER the role=BRAND creator wall NOR the editor/VA confinement,
  // so they already reach the creator surface — the round-2 allowlist must leave
  // them exactly as they were, flagged or not.
  it("reaches creator PAGES with the flag (untouched)", async () => {
    mockGetToken.mockResolvedValue({ ...MANAGER_TOKEN_BASE, isCreatorEnabled: true });
    for (const prefix of ["/dashboard", "/campaigns", "/posts"]) {
      const res = await middleware(reqFor(prefix));
      expect(res.headers.get("location"), `${prefix}`).toBeNull();
      expect(res.status, `${prefix}`).toBe(200);
    }
  });

  it("reaches creator PAGES even WITHOUT the flag (never walled/confined)", async () => {
    mockGetToken.mockResolvedValue(MANAGER_TOKEN_BASE);
    const res = await middleware(reqFor("/dashboard"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("reaches creator APIs with the flag — including ones OUTSIDE the allowlist", async () => {
    // The allowlist governs editor/VA confinement only; a manager hits none of
    // those gates, so even a non-allowlisted creator API is not 403'd for them.
    mockGetToken.mockResolvedValue({ ...MANAGER_TOKEN_BASE, isCreatorEnabled: true });
    for (const path of ["/api/campaigns", "/api/posts", "/api/community/member/todos"]) {
      const res = await middleware(reqFor(path));
      expect(res.status, `${path}`).toBe(200);
    }
  });

  it("reaches creator APIs even WITHOUT the flag (untouched by round 2)", async () => {
    mockGetToken.mockResolvedValue(MANAGER_TOKEN_BASE);
    const res = await middleware(reqFor("/api/campaigns"));
    expect(res.status).toBe(200);
  });
});

describe("dual-account — dashboard-block-visibility reachable by a flagged editor/VA (F1 fix)", () => {
  // REGRESSION anchor: before this route was added to the allowlist the
  // fail-closed matcher 403'd it, so the /dashboard hub's visibility hook fell
  // through to its fail-open default and BOTH the org toggles and the creator
  // self-hide silently no-op'd for a creator-enabled editor/VA. A flagged
  // editor/VA must reach it (GET, session-self-scoped → their OWN visibility);
  // an unflagged one must still 403 (byte-identical confinement).
  const ROUTE = "/api/creator/dashboard-block-visibility";

  it("a FLAGGED editor GETs it (200, not 403 — reaches the handler that resolves THEIR OWN visibility)", async () => {
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN_BASE, isCreatorEnabled: true });
    const res = await middleware(reqFor(ROUTE, undefined, "GET"));
    expect(res.status).toBe(200);
  });

  it("a FLAGGED VA GETs it (200, not 403)", async () => {
    mockGetToken.mockResolvedValue({ ...VA_TOKEN_BASE, isCreatorEnabled: true });
    const res = await middleware(reqFor(ROUTE, undefined, "GET"));
    expect(res.status).toBe(200);
  });

  it("an UNFLAGGED editor is STILL 403'd on it (confinement byte-identical without the flag)", async () => {
    mockGetToken.mockResolvedValue(EDITOR_TOKEN_BASE);
    const res = await middleware(reqFor(ROUTE, undefined, "GET"));
    expect(res.status).toBe(403);
  });

  it("an UNFLAGGED VA is STILL 403'd on it", async () => {
    mockGetToken.mockResolvedValue(VA_TOKEN_BASE);
    const res = await middleware(reqFor(ROUTE, undefined, "GET"));
    expect(res.status).toBe(403);
  });
});

describe("dual-account — Discord identity link reachable by a flagged editor/VA", () => {
  // ROOT CAUSE this pins. /settings is a creator PAGE, so a flagged editor/VA
  // reaches it and DiscordConnectionCard mounts and fetches its status. The
  // three Discord identity-link routes were NOT in the fail-closed allowlist, so
  // middleware 403'd the status read and the card rendered its "We could not
  // read your Discord connection just now" branch — an ERROR message shown to an
  // account that was simply not connected. Pressing Connect would have 403'd on
  // the OAuth start for the same reason.
  const STATUS = "/api/discord/link";
  const START = "/api/oauth/discord/link";
  // The callback carries `code`; without it the /api/oauth/**/callback crawler
  // guard 404s any callback path, editor or not.
  const CALLBACK = "/api/oauth/discord/link/callback?code=abc";

  it("a FLAGGED editor reads the link status (200, not 403)", async () => {
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN_BASE, isCreatorEnabled: true });
    expect((await middleware(reqFor(STATUS, undefined, "GET"))).status).toBe(200);
  });

  it("a FLAGGED editor can START and FINISH the OAuth link (both halves, not just the read)", async () => {
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN_BASE, isCreatorEnabled: true });
    expect((await middleware(reqFor(START, undefined, "GET"))).status).toBe(200);
    expect((await middleware(reqFor(CALLBACK, undefined, "GET"))).status).toBe(200);
  });

  it("a FLAGGED editor can DISCONNECT (the DELETE half of the same route)", async () => {
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN_BASE, isCreatorEnabled: true });
    expect((await middleware(reqFor(STATUS, undefined, "DELETE"))).status).toBe(200);
  });

  it("a FLAGGED VA gets the same three routes", async () => {
    mockGetToken.mockResolvedValue({ ...VA_TOKEN_BASE, isCreatorEnabled: true });
    for (const p of [STATUS, START, CALLBACK]) {
      expect((await middleware(reqFor(p, undefined, "GET"))).status).toBe(200);
    }
  });

  it("an UNFLAGGED editor is STILL 403'd on all three (confinement unchanged)", async () => {
    mockGetToken.mockResolvedValue(EDITOR_TOKEN_BASE);
    for (const p of [STATUS, START, CALLBACK]) {
      expect((await middleware(reqFor(p, undefined, "GET"))).status).toBe(403);
    }
  });

  it("an UNFLAGGED VA is STILL 403'd on all three", async () => {
    mockGetToken.mockResolvedValue(VA_TOKEN_BASE);
    for (const p of [STATUS, START, CALLBACK]) {
      expect((await middleware(reqFor(p, undefined, "GET"))).status).toBe(403);
    }
  });

  it("stays MINIMAL — the BRAND BOT-INSTALL Discord routes are NOT opened by this", async () => {
    // /api/oauth/discord (scope=bot, brand-session-scoped) is a different
    // feature and must keep failing closed for a flagged editor/VA.
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN_BASE, isCreatorEnabled: true });
    for (const p of ["/api/oauth/discord", "/api/discord/link/anything"]) {
      expect((await middleware(reqFor(p, undefined, "GET"))).status).toBe(403);
    }
  });
});

describe("dual-account — creator multipart video uploads reachable by a flagged editor/VA", () => {
  // REGRESSION anchor: `/api/videos/presign` was already on the allowlist, so a
  // flagged editor could upload a file under 16 MiB. The matcher is
  // segment-exact and fail-closed, and `/api/videos/multipart/{create,complete,
  // abort}` were missing, so the same staffer 403'd the moment the file crossed
  // MULTIPART_THRESHOLD_BYTES. Each handler is session-self-scoped
  // (requireSession + Video row keyed on the acting userId), same as presign.
  const UPLOAD_ROUTES = [
    "/api/videos/presign",
    "/api/videos/multipart/create",
    "/api/videos/multipart/complete",
    "/api/videos/multipart/abort",
  ] as const;

  it("a FLAGGED editor POSTs every upload route (200, not 403 — same status as presign)", async () => {
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN_BASE, isCreatorEnabled: true });
    for (const path of UPLOAD_ROUTES) {
      const res = await middleware(reqFor(path, undefined, "POST"));
      expect(res.status, `POST ${path} should pass`).toBe(200);
    }
  });

  it("a FLAGGED VA POSTs every upload route (200, not 403)", async () => {
    mockGetToken.mockResolvedValue({ ...VA_TOKEN_BASE, isCreatorEnabled: true });
    for (const path of UPLOAD_ROUTES) {
      const res = await middleware(reqFor(path, undefined, "POST"));
      expect(res.status, `POST ${path} should pass`).toBe(200);
    }
  });

  it("an UNFLAGGED editor is STILL 403'd on every upload route (confinement without the flag)", async () => {
    mockGetToken.mockResolvedValue(EDITOR_TOKEN_BASE);
    for (const path of UPLOAD_ROUTES) {
      const res = await middleware(reqFor(path, undefined, "POST"));
      expect(res.status, `POST ${path} must 403 without the flag`).toBe(403);
    }
  });

  it("an UNFLAGGED VA is STILL 403'd on every upload route", async () => {
    mockGetToken.mockResolvedValue(VA_TOKEN_BASE);
    for (const path of UPLOAD_ROUTES) {
      const res = await middleware(reqFor(path, undefined, "POST"));
      expect(res.status, `POST ${path} must 403 without the flag`).toBe(403);
    }
  });

  it("a FLAGGED editor is STILL 403'd on unlisted /api/*", async () => {
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN_BASE, isCreatorEnabled: true });
    const res = await middleware(reqFor("/api/foobar", undefined, "POST"));
    expect(res.status).toBe(403);
  });
});

describe("dual-account BOOTSTRAP — enable-creator reachable while UNFLAGGED", () => {
  // The opt-in is chicken-and-egg: an editor/VA who wants to ENABLE is by
  // definition UNFLAGGED, so a flag-gated confinement would 403 the very
  // bootstrap call. `/api/user/enable-creator` is self-row-only (POST on / DELETE
  // off — never another row, never destructive) and is therefore exempt
  // UNCONDITIONALLY, before the flag check. This is the exact regression the
  // panel found (the mocked-fetch sidebar test could not catch it).
  //
  // MUTATION-SMOKE anchor (b): re-gate the bootstrap behind the flag (drop the
  // `isCreatorBootstrapApi ||` from editorCreatorExempt / vaCreatorExempt) and
  // these ALLOW tests go RED.

  it("an UNFLAGGED editor can POST /api/user/enable-creator through confinement", async () => {
    mockGetToken.mockResolvedValue(EDITOR_TOKEN_BASE); // no isCreatorEnabled
    const res = await middleware(
      reqFor("/api/user/enable-creator", undefined, "POST"),
    );
    expect(res.status).toBe(200);
  });

  it("an UNFLAGGED VA can POST /api/user/enable-creator through confinement", async () => {
    mockGetToken.mockResolvedValue(VA_TOKEN_BASE);
    const res = await middleware(
      reqFor("/api/user/enable-creator", undefined, "POST"),
    );
    expect(res.status).toBe(200);
  });

  it("a COMMUNITY-scoped editor can POST enable-creator through confinement (round-3, orgType-agnostic)", async () => {
    // The editor/VA confinement keys on the membership ROLE (sessionIsEditor),
    // never orgType, and the bootstrap is exempt unconditionally — so a
    // community-scoped staffer reaches the opt-in exactly like a brand one.
    mockGetToken.mockResolvedValue({
      role: "CREATOR",
      teamMemberships: [{ role: "EDITOR", orgType: "COMMUNITY" }],
    });
    const res = await middleware(
      reqFor("/api/user/enable-creator", undefined, "POST"),
    );
    expect(res.status).toBe(200);
  });

  it("a COMMUNITY-scoped VA can POST enable-creator through confinement (round-3)", async () => {
    mockGetToken.mockResolvedValue({
      role: "CREATOR",
      teamMemberships: [{ role: "VA", orgType: "COMMUNITY" }],
    });
    const res = await middleware(
      reqFor("/api/user/enable-creator", undefined, "POST"),
    );
    expect(res.status).toBe(200);
  });

  it("the bootstrap also allows the DELETE (disable) direction for an editor", async () => {
    mockGetToken.mockResolvedValue(EDITOR_TOKEN_BASE);
    const res = await middleware(
      reqFor("/api/user/enable-creator", undefined, "DELETE"),
    );
    expect(res.status).toBe(200);
  });

  it("bootstrap stays MINIMAL — an UNFLAGGED editor is STILL 403'd on other /api/user/* routes", async () => {
    mockGetToken.mockResolvedValue(EDITOR_TOKEN_BASE);
    for (const { path, method } of [
      { path: "/api/user/plan", method: "GET" }, // listed but flag-gated → denied unflagged
      { path: "/api/user/delete", method: "DELETE" }, // not listed at all
      { path: "/api/user/profile", method: "GET" },
    ]) {
      const res = await middleware(reqFor(path, undefined, method));
      expect(res.status, `${method} ${path} must 403 while unflagged`).toBe(403);
    }
  });

  it("a FLAGGED editor keeps enable-creator working (POST + DELETE)", async () => {
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN_BASE, isCreatorEnabled: true });
    const post = await middleware(
      reqFor("/api/user/enable-creator", undefined, "POST"),
    );
    expect(post.status).toBe(200);
    const del = await middleware(
      reqFor("/api/user/enable-creator", undefined, "DELETE"),
    );
    expect(del.status).toBe(200);
  });
});

describe("dual-account — untouched adjacent gates (regression)", () => {
  it("admin gate: a flagged BRAND owner is NOT auto-admitted to /admin", async () => {
    // The flag only opens CREATOR routes; /admin is gated by adminRole, so a
    // flagged non-admin must not slip through.
    mockGetToken.mockResolvedValue({
      role: "BRAND",
      isCreatorEnabled: true,
      adminRole: "USER",
    });
    const res = await middleware(reqFor("/admin"));
    expect(res.status).toBe(307);
    // bounced to /dashboard (non-admin reaching admin surface)
    expect(res.headers.get("location") ?? "").toContain("/dashboard");
  });

  it("the flag never opens /brand for a plain creator", async () => {
    // /brand has its own auth (any token passes the middleware layer, but the
    // page/layout guards enforce brand access) — the flag must not change that
    // gate. A token with the flag but CREATOR role just passes the token check.
    mockGetToken.mockResolvedValue({ role: "CREATOR", isCreatorEnabled: true });
    const res = await middleware(reqFor("/brand/dashboard"));
    // Token present → middleware brand block lets it reach the page guard.
    expect(res.status).toBe(200);
  });
});
