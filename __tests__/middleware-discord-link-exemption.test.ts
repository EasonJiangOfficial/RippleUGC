/**
 * __tests__/middleware-discord-link-exemption.test.ts
 *
 * ═══ THE DEAD END THIS PINS ════════════════════════════════════════════════
 * `User.discordUserId` has exactly ONE writer in the repo: the two routes
 * `/api/oauth/discord/link` and `/api/oauth/discord/link/callback`. An editor
 * session is confined by `middleware.ts` to /editor|/api/editor|/api/auth, and
 * neither link route is in `CREATOR_SELF_SCOPED_API_ROUTES`. So before this
 * exemption, an editor was 403'd on the only route that could set the field —
 * which meant `lib/discord/payout-gate.ts` could never answer anything but
 * "not linked" (no editor could ever request a withdrawal) and the editor
 * onboarding roadmap's Discord step could never complete (with
 * `EDITOR_ONBOARDING_BLOCKS_CLAIMING` on, no editor could ever claim a job).
 *
 * It was invisible because Discord is unconfigured on every deployment today,
 * so both gates refuse with `not_configured` and never reach `not_linked`.
 * CONFIGURING DISCORD WOULD HAVE MADE THE EDITOR SIDE STRICTLY WORSE. That is
 * the property worth a guard: the fix must not be quietly reverted by someone
 * tidying the confinement block.
 *
 * ═══ THE THIRD ROUTE, AND WHY THIS FILE'S OLD PREMISE WAS WRONG (2026-08-28) ═
 * This file used to pin `/api/discord/link` (GET *and* DELETE) in STILL_DENIED
 * on the stated ground that "an editor reads their Discord state through
 * /api/editor/onboarding". That is true of the ROADMAP STEP and remains true of
 * it — and it was never true of the CARD, which is the only UI anyone can
 * actually connect from. components/editor/EditorSettingsView.tsx mounts
 * `DiscordConnectionCard` on /editor/settings, and that card reads
 * `GET /api/discord/link` before it can choose a state.
 *
 * So the confinement produced the exact inversion the card was written to
 * avoid: the owner, signed in as an editor and genuinely NOT connected, got the
 * `loadFailed` branch — "We could not read your Discord connection just now"
 * plus a Try again button that re-failed forever — instead of a Connect button.
 * NOT CONNECTED WAS BEING DRAWN AS A FAILURE, and the working Connect flow
 * behind it was unreachable because the card never rendered its button.
 *
 * DELETE is admitted together with GET, on purpose. `User.discordUserId` is
 * @unique, so an editor who links the WRONG Discord account with no undo also
 * strands the RIGHT one permanently. A live Connect button beside a dead
 * Disconnect button is a worse dead end than the one being fixed.
 *
 * ═══ AND THE HALF THAT MUST NOT MOVE ═══════════════════════════════════════
 * The exemption is EXACTLY three paths, matched WHOLE: the two OAuth routes,
 * GET only, and `/api/discord/link`, GET or DELETE only. The sibling route
 * `/api/oauth/discord` (+ `/callback`) is the BRAND BOT-INSTALL flow
 * (`scope=bot`) and must stay 403'd for a confined editor, so the "still
 * denied" half below is the more important half of this file: it is what
 * proves the fix was an exemption and not a hole.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetToken = vi.hoisted(() => vi.fn());

vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { middleware } from "@/middleware";

function reqFor(path: string, method = "GET"): NextRequest {
  return new NextRequest(new Request(`https://app.test${path}`, { method }));
}

const EDITOR_TOKEN = {
  role: "CREATOR",
  teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }],
};
const VA_TOKEN = {
  role: "CREATOR",
  teamMemberships: [{ role: "VA", orgType: "BRAND" }],
};

/** The two routes, and nothing else. */
const LINK_ROUTES = [
  "/api/oauth/discord/link",
  "/api/oauth/discord/link/callback",
];

/**
 * The status read + undo the card on /editor/settings actually uses. GET and
 * DELETE, whole path, nothing else.
 */
const STATUS_ROUTE = "/api/discord/link";

/**
 * Must STAY 403 for a confined editor/VA.
 *
 * `/api/oauth/discord` and `/api/oauth/discord/callback` are the BRAND
 * BOT-INSTALL flow. A prefix exemption (`pathname.startsWith("/api/oauth/discord")`)
 * would have opened them, which is why the match is whole-path.
 *
 * MUTATION-SMOKE anchor: change `isDiscordLinkSurface` to a `startsWith` and
 * the first two entries here go green-through (no 403), turning this RED.
 */
const STILL_DENIED: readonly { path: string; method: string }[] = [
  { path: "/api/oauth/discord", method: "GET" },
  { path: "/api/oauth/discord/callback", method: "GET" },
  // Not a prefix sibling — a longer path under the exempt one must not inherit.
  { path: "/api/oauth/discord/link/callback/extra", method: "GET" },
  // The status route is exempt for GET/DELETE only (see STATUS_ROUTE below).
  // Every other verb on it stays confined — the handler implements no others.
  { path: "/api/discord/link", method: "POST" },
  { path: "/api/discord/link", method: "PATCH" },
  // Not a prefix sibling: nothing DEEPER than the exact status path inherits.
  { path: "/api/discord/link/anything", method: "GET" },
  // A DIFFERENT /api/discord route, and it stays closed — proof the status
  // exemption is one whole path and not an `/api/discord` prefix.
  { path: "/api/discord/auto-edit-gate", method: "GET" },
  // Regression sample: the confinement itself is untouched.
  { path: "/api/brand/team", method: "GET" },
  { path: "/api/admin/users", method: "GET" },
  { path: "/api/user/delete", method: "DELETE" },
];

beforeEach(() => {
  vi.clearAllMocks();
});

describe("a CONFINED editor can reach the Discord identity-link routes", () => {
  for (const path of LINK_ROUTES) {
    it(`GET ${path} is not 403'd and not bounced to /editor`, async () => {
      mockGetToken.mockResolvedValue(EDITOR_TOKEN);
      const res = await middleware(reqFor(path));
      // `undefined` (fall through to the route) or an explicit NextResponse.next.
      expect(res?.status).not.toBe(403);
      // A pass-through has no Location header at all; a bounce would have one.
      expect(res?.headers.get("location") ?? "").not.toContain("/editor");
    });
  }

  it(`GET ${STATUS_ROUTE} is not 403'd — the card reads this BEFORE it can show Connect`, async () => {
    // The owner's bug, at the edge: this read 403'ing is what made a NOT
    // CONNECTED editor see "We could not read your Discord connection just now"
    // instead of a Connect button.
    mockGetToken.mockResolvedValue(EDITOR_TOKEN);
    const res = await middleware(reqFor(STATUS_ROUTE));
    expect(res?.status).not.toBe(403);
    expect(res?.headers.get("location") ?? "").not.toContain("/editor");
  });

  it(`DELETE ${STATUS_ROUTE} is not 403'd — connect without undo is a new dead end`, async () => {
    mockGetToken.mockResolvedValue(EDITOR_TOKEN);
    const res = await middleware(reqFor(STATUS_ROUTE, "DELETE"));
    expect(res?.status).not.toBe(403);
  });

  it("an UNFLAGGED editor reaches them — this cannot depend on the dual-account opt-in", async () => {
    // The whole point: an editor who has never opted into a creator account is
    // the ordinary case, and they are the ones who need to be paid.
    mockGetToken.mockResolvedValue({ ...EDITOR_TOKEN, isCreatorEnabled: false });
    for (const path of [...LINK_ROUTES, STATUS_ROUTE]) {
      const res = await middleware(reqFor(path));
      expect(res?.status, path).not.toBe(403);
    }
    // ...including the undo. An unflagged editor is the ordinary case, and the
    // earlier attempt at this fix (lib/creator/api-prefixes.ts, reverted in
    // 37cc0bce8) helped only `isCreatorEnabled` accounts — which is exactly
    // why it did not fix the owner's session.
    const del = await middleware(reqFor(STATUS_ROUTE, "DELETE"));
    expect(del?.status).not.toBe(403);
  });
});

describe("a CONFINED VA can reach them too (same three routes, same argument)", () => {
  for (const path of [...LINK_ROUTES, STATUS_ROUTE]) {
    it(`GET ${path} is not 403'd and not bounced to /va`, async () => {
      mockGetToken.mockResolvedValue(VA_TOKEN);
      const res = await middleware(reqFor(path));
      expect(res?.status).not.toBe(403);
      expect(res?.headers.get("location") ?? "").not.toContain("/va");
    });
  }
});

describe("THE CREATOR SIDE was never confined, and the join step is reachable", () => {
  // Asked for explicitly, and PROVEN here rather than reasoned about: the
  // editor/VA confinement blocks are wrapped in `if (isEditor)` / `if (isVa)`,
  // so a plain creator never entered them. But "the code looks like it does not
  // apply" is exactly the kind of claim that turns out to be wrong, and the new
  // creator join step is mandatory now, so a creator who could not reach the
  // link route would be walled with no way out.
  const CREATOR_TOKEN = { role: "CREATOR", teamMemberships: [] };
  const CREATOR_SURFACES = [
    ...LINK_ROUTES,
    "/settings", // where the callback lands them and the Discord card lives
    "/api/discord/link", // the link status/disconnect api the card reads
    "/api/discord/auto-edit-gate",
    "/api/creator/onboarding-roadmap", // carries the new join gate
  ];

  for (const path of CREATOR_SURFACES) {
    it(`a plain CREATOR reaches ${path}`, async () => {
      mockGetToken.mockResolvedValue(CREATOR_TOKEN);
      const res = await middleware(reqFor(path));
      expect(res?.status).not.toBe(403);
      expect(res?.headers.get("location") ?? "").not.toContain("/login");
    });
  }

  it("a BRAND owner can still reach the link routes and /settings", async () => {
    // The callback redirects EVERY authenticated session to /settings, brand
    // owners included — which is why DiscordConnectionCard is mounted above the
    // facet groups rather than inside the creator one. The routes have to match
    // that or a brand owner lands on a 403.
    mockGetToken.mockResolvedValue({ role: "BRAND", teamMemberships: [] });
    for (const path of [...LINK_ROUTES, "/settings"]) {
      const res = await middleware(reqFor(path));
      expect(res?.status, path).not.toBe(403);
    }
  });
});

/**
 * ⚠️ FORWARD-MERGE REPAIR (origin/main, 2026-08-27), and NOT a weakening.
 *
 * main added a Safe-Browsing guard that answers every `/api/oauth/**` request
 * that is not mid-flow with a bare text/plain 404, and it runs BEFORE the
 * editor/VA role wall (see __tests__/oauth-callback-crawler-guard.test.ts). So
 * an oauth path that used to be refused with 403 is now refused with 404 —
 * a STRICTER answer, since it tells a crawler nothing at all.
 *
 * The property this file exists for is "still refused", so oauth paths accept
 * either status and every other API path still has to be exactly 403.
 */
function expectApiRefused(status: number | undefined, path: string) {
  if (path.startsWith("/api/oauth/")) {
    expect([403, 404], path).toContain(status);
  } else {
    expect(status, path).toBe(403);
  }
}

describe("THE EXEMPTION IS EXACTLY THREE WHOLE PATHS — everything else stays closed", () => {
  for (const token of [
    { name: "editor", value: EDITOR_TOKEN, home: "/editor" },
    { name: "VA", value: VA_TOKEN, home: "/va" },
  ]) {
    for (const { path, method } of STILL_DENIED) {
      it(`${token.name}: ${method} ${path} is still refused`, async () => {
        mockGetToken.mockResolvedValue(token.value);
        const res = await middleware(reqFor(path, method));
        if (path.startsWith("/api/")) {
          expectApiRefused(res?.status, path);
        } else {
          expect(res?.headers.get("location") ?? "").toContain(token.home);
        }
      });
    }
  }

  it("a NON-GET on an exempt path is refused — the flow is a redirect pair, never a write", async () => {
    // Both routes are GET. Admitting POST/DELETE would widen the exemption to
    // methods the handlers do not even implement, for no benefit.
    mockGetToken.mockResolvedValue(EDITOR_TOKEN);
    for (const path of LINK_ROUTES) {
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        const res = await middleware(reqFor(path, method));
        expectApiRefused(res?.status, path);
      }
    }
  });
});
