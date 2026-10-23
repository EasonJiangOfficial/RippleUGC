/**
 * Q17 — "for the posts delivered it should allow the editor to click on it
 * and see the performance if the post was posted" (owner, verbatim).
 *
 * ⚠️ THE HEADLINE CONTRACT: never a zero-valued chart standing in for "not
 * posted yet". `getEditRequestPerformance` returns one of three DISTINCT
 * states — NO_POST, NOT_POSTED, LIVE — and these tests pin all three, plus:
 *   - the SAME access predicate `decideEditRequestAssetAccess` already
 *     enforces for downloading a request's ingredients (no second rule);
 *   - the /editing-flow join (no `scheduledPostId`) resolves through the
 *     delivered `Video.storagePath`, exactly like `addDeliveredEditToPlanner`;
 *   - the payload is money-free BY CONSTRUCTION — asserted on the actual
 *     returned object, not merely "we didn't render it".
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  editRequest: { findUnique: vi.fn() },
  scheduledPost: { findFirst: vi.fn() },
  video: { findUnique: vi.fn() },
  postTarget: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
  postViewSnapshot: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { getEditRequestPerformance } from "@/lib/editor/request-performance";

const EDITOR = "ed-1";
const CREATOR = "creator-1";

function baseRequest(over: Record<string, unknown> = {}) {
  return {
    creatorUserId: CREATOR,
    editorUserId: EDITOR,
    status: "DELIVERED",
    scheduledPostId: null,
    deliveredAssetPath: "edit-deliveries/r1/final.mp4",
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("access — the SAME predicate as the assets download route", () => {
  it("404s for an editor who never held this claim", async () => {
    mockPrisma.editRequest.findUnique.mockResolvedValue(
      baseRequest({ editorUserId: "someone-else" }),
    );
    const result = await getEditRequestPerformance({
      editRequestId: "r1",
      viewerUserId: EDITOR,
      isStaff: false,
    });
    expect(result).toEqual({ ok: false, status: 404 });
    // Denied before any post-resolution query runs.
    expect(mockPrisma.scheduledPost.findFirst).not.toHaveBeenCalled();
  });

  it("404s (never 403) when the request does not exist", async () => {
    mockPrisma.editRequest.findUnique.mockResolvedValue(null);
    const result = await getEditRequestPerformance({
      editRequestId: "missing",
      viewerUserId: EDITOR,
      isStaff: false,
    });
    expect(result).toEqual({ ok: false, status: 404 });
  });

  it("admits the CREATOR, even though they never held the claim", async () => {
    mockPrisma.editRequest.findUnique.mockResolvedValue(baseRequest());
    mockPrisma.video.findUnique.mockResolvedValue(null);
    const result = await getEditRequestPerformance({
      editRequestId: "r1",
      viewerUserId: CREATOR,
      isStaff: false,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.as).toBe("CREATOR");
  });
});

describe("the three states — never a zero standing in for 'not posted'", () => {
  it("NO_POST — nothing to key on at all", async () => {
    mockPrisma.editRequest.findUnique.mockResolvedValue(
      baseRequest({ scheduledPostId: null, deliveredAssetPath: null }),
    );
    const result = await getEditRequestPerformance({
      editRequestId: "r1",
      viewerUserId: EDITOR,
      isStaff: false,
    });
    expect(result).toMatchObject({ ok: true, state: "NO_POST" });
  });

  it("NO_POST — a scheduledPostId is set but no longer resolves (SetNull, or another creator's row)", async () => {
    mockPrisma.editRequest.findUnique.mockResolvedValue(
      baseRequest({ scheduledPostId: "sp-1", deliveredAssetPath: null }),
    );
    mockPrisma.scheduledPost.findFirst.mockResolvedValue(null);
    const result = await getEditRequestPerformance({
      editRequestId: "r1",
      viewerUserId: EDITOR,
      isStaff: false,
    });
    expect(result).toMatchObject({ ok: true, state: "NO_POST" });
  });

  it("NOT_POSTED — a planner row exists but has no live platform target yet", async () => {
    mockPrisma.editRequest.findUnique.mockResolvedValue(
      baseRequest({ scheduledPostId: "sp-1" }),
    );
    mockPrisma.scheduledPost.findFirst.mockResolvedValue({ id: "sp-1" });
    mockPrisma.postTarget.findMany.mockResolvedValue([]);
    const result = await getEditRequestPerformance({
      editRequestId: "r1",
      viewerUserId: EDITOR,
      isStaff: false,
    });
    expect(result).toMatchObject({ ok: true, state: "NOT_POSTED" });
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("/editing-flow (no scheduledPostId) resolves through the delivered Video, same as addDeliveredEditToPlanner", async () => {
    mockPrisma.editRequest.findUnique.mockResolvedValue(
      baseRequest({ scheduledPostId: null }),
    );
    mockPrisma.video.findUnique.mockResolvedValue({ id: "vid-1" });
    mockPrisma.scheduledPost.findFirst.mockResolvedValue({ id: "sp-2" });
    mockPrisma.postTarget.findMany.mockResolvedValue([]);

    const result = await getEditRequestPerformance({
      editRequestId: "r1",
      viewerUserId: EDITOR,
      isStaff: false,
    });

    expect(mockPrisma.video.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { storagePath: "edit-deliveries/r1/final.mp4" },
      }),
    );
    expect(mockPrisma.scheduledPost.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: CREATOR, videoId: "vid-1" },
      }),
    );
    expect(result).toMatchObject({ ok: true, state: "NOT_POSTED" });
  });

  it("LIVE — a published target resolves real view-history series", async () => {
    mockPrisma.editRequest.findUnique.mockResolvedValue(
      baseRequest({ scheduledPostId: "sp-1" }),
    );
    mockPrisma.scheduledPost.findFirst.mockResolvedValue({ id: "sp-1" });
    mockPrisma.postTarget.findMany.mockResolvedValue([
      { connectedAccountId: "ca-1", platformPostId: "pp-1" },
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        id: "pp-1",
        platform: "TIKTOK",
        connectedAccount: { username: "nova" },
      },
    ]);
    mockPrisma.postViewSnapshot.findMany.mockResolvedValue([
      { platformPostId: "pp-1", views: 120, capturedAt: new Date("2026-08-01") },
      { platformPostId: "pp-1", views: 900, capturedAt: new Date("2026-08-02") },
    ]);

    const result = await getEditRequestPerformance({
      editRequestId: "r1",
      viewerUserId: EDITOR,
      isStaff: false,
    });

    expect(result.ok).toBe(true);
    if (!result.ok || result.state !== "LIVE") throw new Error("expected LIVE");
    expect(result.series).toEqual([
      {
        id: "pp-1",
        platform: "TIKTOK",
        username: "nova",
        points: [
          { capturedAt: "2026-08-01T00:00:00.000Z", views: 120 },
          { capturedAt: "2026-08-02T00:00:00.000Z", views: 900 },
        ],
      },
    ]);
  });

  it("PostTarget rows exist but none have actually published (platformPostId filtered) — NOT_POSTED, not LIVE with an empty series", async () => {
    mockPrisma.editRequest.findUnique.mockResolvedValue(
      baseRequest({ scheduledPostId: "sp-1" }),
    );
    mockPrisma.scheduledPost.findFirst.mockResolvedValue({ id: "sp-1" });
    // The query itself filters `platformPostId: { not: null }` — simulate the
    // DB doing that filtering by returning none.
    mockPrisma.postTarget.findMany.mockResolvedValue([]);

    const result = await getEditRequestPerformance({
      editRequestId: "r1",
      viewerUserId: EDITOR,
      isStaff: false,
    });
    expect(result).toMatchObject({ ok: true, state: "NOT_POSTED" });
  });
});

describe("money-free by construction — assert the ABSENCE, not merely 'we didn't render it'", () => {
  it("no key anywhere in the LIVE payload mentions pay, earnings, credits or a rate", async () => {
    mockPrisma.editRequest.findUnique.mockResolvedValue(
      baseRequest({ scheduledPostId: "sp-1" }),
    );
    mockPrisma.scheduledPost.findFirst.mockResolvedValue({ id: "sp-1" });
    mockPrisma.postTarget.findMany.mockResolvedValue([
      { connectedAccountId: "ca-1", platformPostId: "pp-1" },
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      { id: "pp-1", platform: "TIKTOK", connectedAccount: { username: "nova" } },
    ]);
    mockPrisma.postViewSnapshot.findMany.mockResolvedValue([
      { platformPostId: "pp-1", views: 42, capturedAt: new Date("2026-08-01") },
    ]);

    const result = await getEditRequestPerformance({
      editRequestId: "r1",
      viewerUserId: EDITOR,
      isStaff: false,
    });

    const moneyPattern = /pay|earn|credit|rate|salary|wage|invoice/i;
    const seen: string[] = [];
    const walk = (value: unknown) => {
      if (value === null || value === undefined) return;
      if (Array.isArray(value)) {
        value.forEach(walk);
        return;
      }
      if (typeof value === "object") {
        for (const [key, v] of Object.entries(value)) {
          seen.push(key);
          walk(v);
        }
      }
    };
    walk(result);

    const offenders = seen.filter((k) => moneyPattern.test(k));
    expect(offenders).toEqual([]);

    // And the fields that ARE selected off PlatformPost/PostViewSnapshot are
    // exactly the money-free whitelist the reused view-history route uses.
    expect(mockPrisma.platformPost.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: {
          id: true,
          platform: true,
          connectedAccount: { select: { username: true } },
        },
      }),
    );
    expect(mockPrisma.postViewSnapshot.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: { platformPostId: true, views: true, capturedAt: true },
      }),
    );
  });
});
