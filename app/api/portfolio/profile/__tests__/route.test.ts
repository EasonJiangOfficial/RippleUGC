/**
 * Integration tests for /api/portfolio/profile (GET + PUT) — the session
 * creator's editable marketplace profile endpoint.
 *
 * Pinned:
 *  - Both verbs are requireSession-gated: the guard's error Response is
 *    propagated verbatim (401-ish) and NO marketplace logic runs.
 *  - PUT validates the body: invalid JSON → 400, schema-invalid body → 400 with
 *    `issues`, a save failure (e.g. invalid stored portfolio data) → its status
 *    propagated, and a successful save → 200 with the rebuilt editor data. (The
 *    old opt-in eligibility 422 path is gone — listing is no longer gated.)
 *  - The creator id passed to the marketplace layer is ALWAYS the session
 *    userId (no client-supplied id — IDOR-safe).
 *
 * `requireSession` and the marketplace builders/save are mocked; this test
 * exercises the route's auth passthrough, parsing, and status mapping — the
 * builder internals are covered by lib/marketplace/__tests__/profile.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockGetEditorData = vi.hoisted(() => vi.fn());
const mockSaveProfile = vi.hoisted(() => vi.fn());
vi.mock("@/lib/marketplace/profile", async () => {
  // Keep the REAL schema (the route uses it for validation); only the data
  // funcs are mocked so we control eligibility/save outcomes.
  const actual = await vi.importActual<
    typeof import("@/lib/marketplace/profile")
  >("@/lib/marketplace/profile");
  return {
    savePortfolioProfileSchema: actual.savePortfolioProfileSchema,
    getCreatorProfileEditorData: (...a: unknown[]) => mockGetEditorData(...a),
    savePortfolioProfile: (...a: unknown[]) => mockSaveProfile(...a),
  };
});

import { GET, PUT } from "@/app/api/portfolio/profile/route";

const sessionOk = { session: {}, userId: "creator-1", error: null };

/** A valid PUT body (matches savePortfolioProfileSchema). */
const validBody = {
  hidden: false,
  listed: false,
  tags: ["beauty"],
  headline: "hi",
  displayName: "Katie",
  bio: "bio",
  tagline: "tag",
  niches: ["beauty"],
  curation: {
    featuredPostIds: [],
    featuredAccountIds: [],
    featuredBrandIds: [],
  },
};

function putReq(body: unknown, raw = false): NextRequest {
  return new NextRequest("http://localhost/api/portfolio/profile", {
    method: "PUT",
    body: raw ? (body as string) : JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue(sessionOk);
  mockGetEditorData.mockResolvedValue({ hasPortfolio: true, slug: "katie" });
  mockSaveProfile.mockResolvedValue({
    ok: true,
    data: { hasPortfolio: true, slug: "katie" },
  });
});

// ─── GET ─────────────────────────────────────────────────────────────────────

describe("GET /api/portfolio/profile · auth", () => {
  it("propagates the guard's 401 and never reads editor data", async () => {
    const unauthorized = NextResponse.json(
      { error: "Unauthorized" },
      { status: 401 },
    );
    mockRequireSession.mockResolvedValue({
      session: null,
      userId: null,
      error: unauthorized,
    });
    const res = await GET();
    expect(res).toBe(unauthorized);
    expect(res.status).toBe(401);
    expect(mockGetEditorData).not.toHaveBeenCalled();
  });
});

describe("GET /api/portfolio/profile · happy path", () => {
  it("returns the editor data for the SESSION user (no client-supplied id)", async () => {
    mockGetEditorData.mockResolvedValue({
      hasPortfolio: true,
      slug: "katie",
      eligibility: { canList: true, reasons: [] },
    });
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.hasPortfolio).toBe(true);
    expect(body.slug).toBe("katie");
    expect(mockGetEditorData).toHaveBeenCalledWith("creator-1");
  });
});

// ─── PUT ─────────────────────────────────────────────────────────────────────

describe("PUT /api/portfolio/profile · auth", () => {
  it("propagates the guard's 401 and never saves", async () => {
    const unauthorized = NextResponse.json(
      { error: "Unauthorized" },
      { status: 401 },
    );
    mockRequireSession.mockResolvedValue({
      session: null,
      userId: null,
      error: unauthorized,
    });
    const res = await PUT(putReq(validBody));
    expect(res).toBe(unauthorized);
    expect(mockSaveProfile).not.toHaveBeenCalled();
  });
});

describe("PUT /api/portfolio/profile · body parsing", () => {
  it("returns 400 on invalid JSON", async () => {
    const res = await PUT(putReq("{not valid json", true));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Invalid JSON body.");
    expect(mockSaveProfile).not.toHaveBeenCalled();
  });

  it("returns 400 with flattened issues on a schema-invalid body", async () => {
    // Missing displayName + empty niches → schema rejects.
    const res = await PUT(putReq({ listed: true, niches: [] }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("Invalid input.");
    expect(body.issues).toBeDefined();
    expect(body.issues.fieldErrors).toBeDefined();
    expect(mockSaveProfile).not.toHaveBeenCalled();
  });
});

describe("PUT /api/portfolio/profile · save outcomes", () => {
  it("propagates a save failure status + error verbatim (no reasons key when absent)", async () => {
    mockSaveProfile.mockResolvedValue({
      ok: false,
      status: 409,
      error: "Portfolio data is invalid.",
    });
    const res = await PUT(putReq(validBody));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("Portfolio data is invalid.");
    // No reasons supplied by the save → the route omits the key entirely.
    expect(body).not.toHaveProperty("reasons");
  });

  it("still forwards a reasons array when a save result carries one", async () => {
    // The route stays generic — if a save ever returns reasons, they pass
    // through. (Listing itself is no longer gated, but the mapping is intact.)
    mockSaveProfile.mockResolvedValue({
      ok: false,
      status: 409,
      error: "Some error.",
      reasons: ["a", "b"],
    });
    const res = await PUT(putReq(validBody));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.reasons).toEqual(["a", "b"]);
  });

  it("returns 409 when stored formData is invalid", async () => {
    mockSaveProfile.mockResolvedValue({
      ok: false,
      status: 409,
      error: "Portfolio data is invalid.",
    });
    const res = await PUT(putReq(validBody));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("Portfolio data is invalid.");
  });

  it("returns 200 with the editor data on a successful save", async () => {
    mockSaveProfile.mockResolvedValue({
      ok: true,
      data: { hasPortfolio: true, slug: "katie", status: "PAID" },
    });
    const res = await PUT(putReq(validBody));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ hasPortfolio: true, slug: "katie", status: "PAID" });
  });

  it("calls savePortfolioProfile with the SESSION userId and the parsed body", async () => {
    await PUT(putReq(validBody));
    expect(mockSaveProfile).toHaveBeenCalledTimes(1);
    const [calledId, calledInput] = mockSaveProfile.mock.calls[0];
    expect(calledId).toBe("creator-1");
    // Schema defaults are applied before the save sees the input.
    expect(calledInput.displayName).toBe("Katie");
    expect(calledInput.curation).toEqual({
      featuredPostIds: [],
      featuredAccountIds: [],
      featuredBrandIds: [],
      hiddenBrandIds: [],
      showcaseBrands: [],
    });
  });
});
