/**
 * Integration tests for GET /api/va/planner — the VA restricted planner.
 *
 * `@/lib/va/auth` (guard) and `@/lib/va/planner` (data) are mocked so we
 * exercise the ROUTE's wiring: the auth gate short-circuits before any DB
 * read, and ONLY the assignment-scoped creatorIds flow into the data layer
 * (IDOR). These are NEGATIVE tests first — they FAIL if the route ever reads
 * data for an unauthenticated/non-VA caller or widens the creator scope.
 *
 * Pinned:
 *  - AUTH: a guard error (401 anon / 403 non-VA) passes straight through; the
 *    data layer is never called (no cross-tenant read is even attempted).
 *  - IDOR: the exact creatorIds from the guard — never a caller-supplied set —
 *    are passed to getVaPlanner.
 *  - EMPTY STATE: a freshly invited VA with no assignments still gets a valid
 *    (empty) payload, not an error.
 *  - MONEY-SAFETY: the successful response carries no hashtags / targets /
 *    connected-account / token / pay key, and no raw video url for a VA.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mockRequireVa = vi.hoisted(() => vi.fn());
vi.mock("@/lib/va/auth", () => ({
  requireVa: () => mockRequireVa(),
}));

const mockGetVaPlanner = vi.hoisted(() => vi.fn());
vi.mock("@/lib/va/planner", () => ({
  getVaPlanner: (ids: string[]) => mockGetVaPlanner(ids),
}));

import { GET } from "@/app/api/va/planner/route";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/va/planner — auth negatives", () => {
  it("anonymous session → 401 passthrough, data layer NEVER called", async () => {
    mockRequireVa.mockResolvedValue({
      vaUserId: null,
      brandId: null,
      creatorIds: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await GET(new Request("http://localhost/api/va/planner"));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized" });
    expect(mockGetVaPlanner).not.toHaveBeenCalled();
  });

  it("authenticated non-VA (creator / editor / brand owner) → 403 passthrough, no data read", async () => {
    mockRequireVa.mockResolvedValue({
      vaUserId: null,
      brandId: null,
      creatorIds: null,
      error: NextResponse.json({ error: "VA access required" }, { status: 403 }),
    });

    const res = await GET(new Request("http://localhost/api/va/planner"));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "VA access required" });
    expect(mockGetVaPlanner).not.toHaveBeenCalled();
  });
});

describe("GET /api/va/planner — IDOR scoping", () => {
  it("passes ONLY the guard's assignment-scoped creatorIds into the data layer", async () => {
    mockRequireVa.mockResolvedValue({
      vaUserId: "va-1",
      brandId: "org-1",
      creatorIds: ["creator-a", "creator-b"],
      error: null,
    });
    mockGetVaPlanner.mockResolvedValue({ campaigns: [], posts: [] });

    await GET(new Request("http://localhost/api/va/planner"));

    expect(mockGetVaPlanner).toHaveBeenCalledTimes(1);
    expect(mockGetVaPlanner).toHaveBeenCalledWith(["creator-a", "creator-b"]);
    // There is no request-derived input at all — a caller can't smuggle a
    // creator id into the query (the route takes no params/body).
    const passed = mockGetVaPlanner.mock.calls[0][0];
    expect(passed).not.toContain("creator-of-another-va");
  });

  it("not-yet-assigned VA (empty creatorIds) → 200 with an EMPTY payload, no error", async () => {
    mockRequireVa.mockResolvedValue({
      vaUserId: "va-1",
      brandId: "org-1",
      creatorIds: [],
      error: null,
    });
    mockGetVaPlanner.mockResolvedValue({ campaigns: [], posts: [] });

    const res = await GET(new Request("http://localhost/api/va/planner"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ campaigns: [], posts: [] });
    expect(mockGetVaPlanner).toHaveBeenCalledWith([]);
  });
});

describe("GET /api/va/planner — payload money-safety", () => {
  it("returns the planner payload; no leaky key and NO raw video url for a VA", async () => {
    mockRequireVa.mockResolvedValue({
      vaUserId: "va-1",
      brandId: "org-1",
      creatorIds: ["creator-a"],
      error: null,
    });
    const payload = {
      campaigns: [
        { id: "c1", name: "Summer", color: "#abc", brandId: null, brand: null },
      ],
      posts: [
        {
          id: "p1",
          status: "SCHEDULED",
          creativePhase: "FEEDBACK",
          description: "caption",
          script: "script notes",
          scheduledAt: "2026-07-03T09:00:00.000Z",
          campaignId: "c1",
          sortOrder: 3,
          editorState: "DONE",
          // getVaPlanner projects with includeVideoUrl=false → url is null.
          video: {
            id: "v1",
            filename: "clip.mp4",
            durationSec: 12,
            thumbnailUrl: "https://cdn.example.com/thumbs/v1.jpg",
            url: null,
          },
          referenceVideoType: null,
          referenceVideoId: null,
          referenceVideoSnapshot: null,
        },
      ],
    };
    mockGetVaPlanner.mockResolvedValue(payload);

    const res = await GET(new Request("http://localhost/api/va/planner"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual(payload);

    // Money-/account-safety at the wire: no leaky key in the response.
    const json = JSON.stringify(body).toLowerCase();
    expect(json).not.toMatch(
      /hashtag|firstcomment|"targets"|connectedaccount|payout|earning|username|token|cookie|stripe/,
    );
    // A VA never receives the raw video file url.
    expect(body.posts[0].video.url).toBeNull();
  });
});
