/**
 * ADVERSARIAL TESTS — Ultra Inc 9, AREA invite (independent test-author pass).
 *
 * Middleware reachability for the RELOCATED invite surface. The whole point of
 * the move was that /api/va/* is blanketed with a VA-role confinement (a
 * non-VA — i.e. every invite recipient — got 401/403 there, killing the flow).
 *
 * Pins:
 *  - the moved routes are reachable WITHOUT any VA role: anonymous AND plain
 *    creator sessions pass the middleware untouched (route-level auth takes
 *    over), and NO plan gating exists at the middleware layer (rail: never
 *    plan-gate invite routes — a PRO-plan session passes too);
 *  - the OLD /api/va/invites + /va/invites paths remain dead: still blanketed
 *    by middleware for outsiders AND physically deleted from the app tree
 *    (App Router → 404), so no stale email link resurrects the buggy flow;
 *  - exemption tightness: only the three method+shape combinations escape the
 *    VA bounce.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { existsSync } from "fs";
import { join } from "path";

const mockGetToken = vi.hoisted(() => vi.fn());

vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { middleware } from "@/middleware";

function reqFor(path: string, method = "GET"): NextRequest {
  return new NextRequest(new Request(`https://app.test${path}`, { method }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("middleware — moved invite routes need NO VA role", () => {
  it.each([
    ["/api/ultra/va-invites/rawTok123", "GET"],
    ["/api/ultra/va-invites/rawTok123/accept", "POST"],
    ["/va-invite/rawTok123", "GET"],
  ])("anonymous %s %s passes through to the route", async (path, method) => {
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(reqFor(path, method));
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });

  it.each([
    ["/api/ultra/va-invites", "POST"],
    ["/api/ultra/va-invites", "GET"],
    ["/api/ultra/va-invites", "DELETE"],
    ["/api/ultra/va-invites/rawTok123", "GET"],
    ["/api/ultra/va-invites/rawTok123/accept", "POST"],
    ["/va-invite/rawTok123", "GET"],
  ])(
    "a plain CREATOR session reaches %s %s (no blanket, no plan gate)",
    async (path, method) => {
      mockGetToken.mockResolvedValue({ role: "CREATOR", teamMemberships: [] });
      const res = await middleware(reqFor(path, method));
      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
    },
  );

  it("a NON-ULTRA (PRO plan) creator is NOT plan-gated at the middleware (rail pin)", async () => {
    // Rail: never plan-gate the invite routes at middleware level. The invite
    // RECIPIENT typically has no Ultra plan; the ULTRA check on invite
    // CREATION lives inside the route handler only. A PRO-plan JWT must pass
    // the middleware untouched on every invite surface.
    mockGetToken.mockResolvedValue({
      role: "CREATOR",
      plan: "PRO",
      teamMemberships: [],
    });
    for (const [path, method] of [
      ["/api/ultra/va-invites", "POST"],
      ["/api/ultra/va-invites/rawTok123", "GET"],
      ["/api/ultra/va-invites/rawTok123/accept", "POST"],
      ["/va-invite/rawTok123", "GET"],
    ] as const) {
      const res = await middleware(reqFor(path, method));
      expect(res.status, `${method} ${path}`).toBe(200);
      expect(res.headers.get("location")).toBeNull();
    }
  });
});

describe("middleware — OLD invite paths are dead", () => {
  it("anonymous hit on the old accept API is still blanketed (401)", async () => {
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(
      reqFor("/api/va/invites/rawTok123/accept", "POST"),
    );
    expect(res.status).toBe(401);
  });

  it("a CREATOR (the invite recipient persona) still cannot use the old API (403)", async () => {
    mockGetToken.mockResolvedValue({ role: "CREATOR", teamMemberships: [] });
    const res = await middleware(reqFor("/api/va/invites", "POST"));
    expect(res.status).toBe(403);
  });

  it("anonymous hit on the old accept PAGE bounces to /login (never renders)", async () => {
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(reqFor("/va/invites/rawTok123"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/login");
  });

  it("the old route/page files are DELETED from the app tree (App Router 404s them)", () => {
    const gone = [
      "app/api/va/invites/route.ts",
      "app/api/va/invites/[token]/route.ts",
      "app/api/va/invites/[token]/accept/route.ts",
      "app/va/invites/[token]/page.tsx",
    ];
    for (const rel of gone) {
      expect(
        existsSync(join(process.cwd(), rel)),
        `${rel} must be deleted — a surviving handler under /api/va/* would be unreachable-for-recipients dead code that a middleware change could resurrect`,
      ).toBe(false);
    }
  });

  it("the NEW route/page files exist where the emails point", () => {
    const present = [
      "app/api/ultra/va-invites/route.ts",
      "app/api/ultra/va-invites/[token]/route.ts",
      "app/api/ultra/va-invites/[token]/accept/route.ts",
      "app/va-invite/[token]/page.tsx",
    ];
    for (const rel of present) {
      expect(existsSync(join(process.cwd(), rel)), `${rel} missing`).toBe(true);
    }
  });
});

describe("middleware — VA-exemption tightness (an actual VA session)", () => {
  const VA_TOKEN = {
    role: "CREATOR",
    teamMemberships: [{ role: "VA", orgType: "BRAND" }],
  };

  it("a VA CAN open a second creator's invite (details + accept + landing page)", async () => {
    mockGetToken.mockResolvedValue(VA_TOKEN);
    for (const [path, method] of [
      ["/api/ultra/va-invites/tok2", "GET"],
      ["/api/ultra/va-invites/tok2/accept", "POST"],
      ["/va-invite/tok2", "GET"],
    ] as const) {
      const res = await middleware(reqFor(path, method));
      expect(res.status, `${method} ${path}`).toBe(200);
    }
  });

  it("a VA is still CONFINED off the creator-facing collection root", async () => {
    mockGetToken.mockResolvedValue(VA_TOKEN);
    for (const method of ["POST", "GET", "DELETE"] as const) {
      const res = await middleware(reqFor("/api/ultra/va-invites", method));
      expect(res.status, method).toBe(403);
    }
  });

  it("wrong METHOD on an exempted shape stays confined (DELETE details, PUT accept)", async () => {
    mockGetToken.mockResolvedValue(VA_TOKEN);
    expect(
      (await middleware(reqFor("/api/ultra/va-invites/tok2", "DELETE"))).status,
    ).toBe(403);
    expect(
      (await middleware(reqFor("/api/ultra/va-invites/tok2/accept", "PUT")))
        .status,
    ).toBe(403);
  });

  it("extra path segments do not widen the exemption", async () => {
    mockGetToken.mockResolvedValue(VA_TOKEN);
    expect(
      (
        await middleware(
          reqFor("/api/ultra/va-invites/tok2/accept/../../../admin", "POST"),
        )
      ).status,
    ).toBe(403);
    expect(
      (await middleware(reqFor("/api/ultra/va-invites/a/b", "GET"))).status,
    ).toBe(403);
  });

  it("the exemption does not leak the VA onto unrelated /api/ultra surfaces", async () => {
    mockGetToken.mockResolvedValue(VA_TOKEN);
    const res = await middleware(reqFor("/api/ultra/script-gen", "POST"));
    expect(res.status).toBe(403);
  });
});
