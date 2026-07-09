/**
 * Middleware — VA-invite accept-surface exemption (Ultra Inc 9).
 *
 * The invite flow moved OFF /api/va/* (its middleware blanket 403'd every
 * non-VA caller) to /api/ultra/va-invites/* + the /va-invite/[token] page.
 * Anonymous/creator access there is unblocked by construction (no blanket),
 * but an EXISTING VA accepting a SECOND creator's invite hits paths outside
 * the VA confinement surface and must be exempted from the isVa bounce —
 * scoped exactly like the isPublicCalendarFeed precedent (method +
 * single-token-segment only).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetToken = vi.hoisted(() => vi.fn());

vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { middleware } from "@/middleware";

const VA_TOKEN = {
  role: "CREATOR",
  teamMemberships: [{ role: "VA", orgType: "BRAND" }],
};

function reqFor(path: string, method = "GET"): NextRequest {
  return new NextRequest(new Request(`https://app.test${path}`, { method }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("middleware — VA-invite accept surface, EXISTING VA (second invite)", () => {
  beforeEach(() => {
    mockGetToken.mockResolvedValue(VA_TOKEN);
  });

  it("lets a logged-in VA open the /va-invite/[token] landing page", async () => {
    const res = await middleware(reqFor("/va-invite/rawTok123"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("lets a logged-in VA GET the invite details API", async () => {
    const res = await middleware(reqFor("/api/ultra/va-invites/rawTok123"));
    expect(res.status).toBe(200);
  });

  it("lets a logged-in VA POST the accept API", async () => {
    const res = await middleware(
      reqFor("/api/ultra/va-invites/rawTok123/accept", "POST"),
    );
    expect(res.status).toBe(200);
  });

  it("keeps the creator-facing collection root CONFINED for a VA (POST create)", async () => {
    const res = await middleware(reqFor("/api/ultra/va-invites", "POST"));
    expect(res.status).toBe(403);
  });

  it("keeps the collection list CONFINED for a VA (GET list)", async () => {
    const res = await middleware(reqFor("/api/ultra/va-invites"));
    expect(res.status).toBe(403);
  });

  it("keeps the revoke CONFINED for a VA (DELETE)", async () => {
    const res = await middleware(reqFor("/api/ultra/va-invites", "DELETE"));
    expect(res.status).toBe(403);
  });

  it("does NOT exempt POST to the details path (method-scoped)", async () => {
    const res = await middleware(
      reqFor("/api/ultra/va-invites/rawTok123", "POST"),
    );
    expect(res.status).toBe(403);
  });

  it("does NOT exempt GET on the accept path (method-scoped)", async () => {
    const res = await middleware(
      reqFor("/api/ultra/va-invites/rawTok123/accept", "GET"),
    );
    expect(res.status).toBe(403);
  });

  it("does NOT exempt deeper sub-paths (single token segment only)", async () => {
    const res = await middleware(
      reqFor("/api/ultra/va-invites/rawTok123/accept/extra", "POST"),
    );
    expect(res.status).toBe(403);
  });

  it("does NOT exempt /va-invite sub-paths beyond the token segment", async () => {
    const res = await middleware(reqFor("/va-invite/rawTok123/extra"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/va");
  });

  it("still bounces a VA off an unrelated creator API", async () => {
    const res = await middleware(reqFor("/api/campaigns", "GET"));
    expect(res.status).toBe(403);
  });
});

describe("middleware — VA-invite accept surface, EDITOR staff invited as VA (round-3 MED fix)", () => {
  // An EDITOR/HEAD_EDITOR staffer invited as a VA hits the accept surface
  // OUTSIDE /editor|/api/editor — without the exemption the editor
  // confinement redirects the page to /editor and 403s the accept POST,
  // making the invite un-acceptable for editor staff.
  const EDITOR_TOKEN = {
    role: "CREATOR",
    teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }],
  };
  const HEAD_EDITOR_TOKEN = {
    role: "CREATOR",
    teamMemberships: [{ role: "HEAD_EDITOR", orgType: "BRAND" }],
  };

  for (const [label, token] of [
    ["EDITOR", EDITOR_TOKEN],
    ["HEAD_EDITOR", HEAD_EDITOR_TOKEN],
  ] as const) {
    it(`lets a logged-in ${label} open the /va-invite/[token] landing page (no /editor bounce)`, async () => {
      mockGetToken.mockResolvedValue(token);
      const res = await middleware(reqFor("/va-invite/rawTok123"));
      expect(res.headers.get("location")).toBeNull();
      expect(res.status).toBe(200);
    });

    it(`lets a logged-in ${label} GET the invite details API`, async () => {
      mockGetToken.mockResolvedValue(token);
      const res = await middleware(reqFor("/api/ultra/va-invites/rawTok123"));
      expect(res.status).toBe(200);
    });

    it(`lets a logged-in ${label} POST the accept API`, async () => {
      mockGetToken.mockResolvedValue(token);
      const res = await middleware(
        reqFor("/api/ultra/va-invites/rawTok123/accept", "POST"),
      );
      expect(res.status).toBe(200);
    });
  }

  it("keeps an EDITOR confined everywhere else (unrelated API still 403)", async () => {
    mockGetToken.mockResolvedValue(EDITOR_TOKEN);
    const res = await middleware(reqFor("/api/campaigns", "GET"));
    expect(res.status).toBe(403);
  });

  it("keeps an EDITOR confined off unrelated pages (redirected to /editor)", async () => {
    mockGetToken.mockResolvedValue(EDITOR_TOKEN);
    const res = await middleware(reqFor("/dashboard"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/editor");
  });

  it("keeps the creator-facing collection root CONFINED for an EDITOR (POST create)", async () => {
    mockGetToken.mockResolvedValue(EDITOR_TOKEN);
    const res = await middleware(reqFor("/api/ultra/va-invites", "POST"));
    expect(res.status).toBe(403);
  });

  it("does NOT exempt deeper sub-paths for an EDITOR (single token segment only)", async () => {
    mockGetToken.mockResolvedValue(EDITOR_TOKEN);
    const res = await middleware(
      reqFor("/api/ultra/va-invites/rawTok123/accept/extra", "POST"),
    );
    expect(res.status).toBe(403);
  });
});

describe("middleware — VA-invite accept surface, NON-VA callers pass untouched", () => {
  it("anonymous GET of the landing page is not redirected (page handles sign-in)", async () => {
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(reqFor("/va-invite/rawTok123"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("anonymous GET of invite details reaches the route (route-level validity checks)", async () => {
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(reqFor("/api/ultra/va-invites/rawTok123"));
    expect(res.status).toBe(200);
  });

  it("a plain creator can reach the collection root (create/list — no /api/va blanket)", async () => {
    mockGetToken.mockResolvedValue({ role: "CREATOR", teamMemberships: [] });
    const res = await middleware(reqFor("/api/ultra/va-invites", "POST"));
    expect(res.status).toBe(200);
  });

  it("the OLD /api/va/invites surface stays fully blanketed (401 anonymous)", async () => {
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(reqFor("/api/va/invites/rawTok123"));
    expect(res.status).toBe(401);
  });

  it("the OLD /va/invites page stays confined (anonymous → login)", async () => {
    mockGetToken.mockResolvedValue(null);
    const res = await middleware(reqFor("/va/invites/rawTok123"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location") ?? "").toContain("/login");
  });
});
