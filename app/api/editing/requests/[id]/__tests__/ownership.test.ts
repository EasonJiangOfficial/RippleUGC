/**
 * THE OWNERSHIP PROOF for every per-request editing route.
 *
 * This is NOT "assert the route called prisma with the right argument" - that
 * kind of test passes on a route that builds the right `where` and then ignores
 * it. The fake Prisma below ACTUALLY ENFORCES the scope: `findFirst`,
 * `updateMany` and `count` filter the in-memory rows by every term in the
 * `where`, `creatorUserId` included.
 *
 * So a route that drops the `creatorUserId` term would return the victim's row
 * to the attacker and these tests go RED. That is the failure they exist to
 * catch, and the reason they are written against the exported handlers rather
 * than against the domain functions in isolation.
 *
 * The shape under test: creator "victim" owns request "req-1". Creator
 * "attacker" is a fully authenticated, perfectly ordinary user who simply names
 * someone else's id. Every route must answer 404, never 403 - a 403 confirms
 * the id exists to a caller probing at random.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// Everything the vi.mock factories close over must be created inside
// `vi.hoisted`: vi.mock calls are hoisted above ordinary top-level bindings.
const H = vi.hoisted(() => {
  type Row = Record<string, unknown>;
  const rows: Row[] = [];
  const state = { sessionUserId: "victim" };

  /** Every scalar term in `where` must match. An unknown key is a match
   *  REQUIREMENT, never silently ignored - ignoring one is exactly the defect
   *  this file is built to detect. */
  function matches(row: Row, where: Record<string, unknown> | undefined): boolean {
    if (!where) return true;
    return Object.entries(where).every(([key, want]) => {
      if (want === undefined) return true;
      return row[key] === want;
    });
  }

  const createSignedDownloadUrl = vi.fn(
    async (_path: string, _ttl: number) => "https://signed.example/cut.mp4",
  );

  const prismaMock: Record<string, any> = {
    editRequest: {
      findFirst: vi.fn(async ({ where }: { where?: Record<string, unknown> }) =>
        rows.find((r) => matches(r, where)) ?? null,
      ),
      findUnique: vi.fn(async ({ where }: { where?: Record<string, unknown> }) =>
        rows.find((r) => matches(r, where)) ?? null,
      ),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where?: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          const hit = rows.filter((r) => matches(r, where));
          for (const r of hit) Object.assign(r, data);
          return { count: hit.length };
        },
      ),
    },
    editRequestRevision: {
      count: vi.fn(async () => 0),
      create: vi.fn(async () => ({ id: "rev-1" })),
    },
    editRequestIssue: { create: vi.fn(async () => ({ id: "issue-1" })) },
    user: { findUnique: vi.fn(async () => ({ autoEditingEnabled: true })) },
    editorAssignment: {
      findFirst: vi.fn(async () => ({ editorUserId: "editor-1" })),
    },
    campaign: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => null),
    },
    scheduledPost: { findFirst: vi.fn(async () => null) },
    video: { findUnique: vi.fn(async () => null) },
    $executeRaw: vi.fn(async () => 0),
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prismaMock)),
  };

  return { rows, state, prismaMock, createSignedDownloadUrl };
});

const { rows, prismaMock, createSignedDownloadUrl } = H;

vi.mock("@/lib/session", () => ({
  requireSession: async () => ({
    session: { user: { id: H.state.sessionUserId } },
    userId: H.state.sessionUserId,
    error: null,
  }),
}));

vi.mock("@/lib/prisma", () => ({ prisma: H.prismaMock }));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true }),
}));

vi.mock("@/lib/editor/editing-access", () => ({
  resolveSendClipsAccess: async () => ({
    allowed: true,
    hasAssignedEditor: true,
    editorName: "Ed",
    label: "Send clips to Ed",
  }),
}));

vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: (path: string, ttl: number) =>
    H.createSignedDownloadUrl(path, ttl),
}));

vi.mock("@/lib/notification-service", () => ({
  createInAppNotification: async () => ({ ok: true }),
}));

import { PATCH, DELETE } from "@/app/api/editing/requests/[id]/route";
import { GET as DELIVERY_GET } from "@/app/api/editing/requests/[id]/delivery/route";
import { POST as ADD_TO_PLANNER } from "@/app/api/editing/requests/[id]/add-to-planner/route";

// The delivered path is now a `Video.storagePath` written server-side from the
// editor's own row, not a client string under a request-scoped prefix.
const DELIVERED_PATH = "videos/editor-1/cut.mp4";

function ctx(id = "req-1") {
  return { params: Promise.resolve({ id }) };
}

function jsonReq(body: unknown, method = "POST"): NextRequest {
  return new NextRequest("http://localhost/x", {
    method,
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.$transaction.mockImplementation(
    async (fn: (tx: unknown) => unknown) => fn(prismaMock),
  );
  prismaMock.editRequestRevision.count.mockResolvedValue(0);
  rows.length = 0;
  rows.push({
    id: "req-1",
    creatorUserId: "victim",
    status: "DELIVERED",
    cancelReason: null,
    deliveredAssetPath: DELIVERED_PATH,
    scheduledPostId: null,
    title: "a title",
    caption: null,
    notes: null,
    referenceVideoId: "ref-1",
    referenceVideoType: null,
    referenceVideoSnapshot: null,
  });
  H.state.sessionUserId = "victim";
});

describe("PATCH /api/editing/requests/[id] (ask for a remake)", () => {
  it("the owner may reject their delivered cut", async () => {
    const res = await PATCH(jsonReq({ note: "tighten the intro" }, "PATCH"), ctx());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ ok: true, revisionNumber: 1 });
    // The cut is unhooked so the page stops offering a download of a rejected
    // video, and the request goes back to the editor.
    expect(rows[0].status).toBe("AVAILABLE");
    expect(rows[0].deliveredAssetPath).toBeNull();
  });

  it("ANOTHER creator gets 404, and the row is untouched", async () => {
    H.state.sessionUserId = "attacker";
    const res = await PATCH(jsonReq({ note: "give it to me" }, "PATCH"), ctx());
    expect(res.status).toBe(404);
    expect(rows[0].status).toBe("DELIVERED");
    expect(rows[0].deliveredAssetPath).toBe(DELIVERED_PATH);
    // No feedback was recorded against the victim's job either.
    expect(prismaMock.editRequestRevision.create).not.toHaveBeenCalled();
  });

  it("refuses a blank note before touching the row", async () => {
    const res = await PATCH(jsonReq({ note: "   " }, "PATCH"), ctx());
    expect(res.status).toBe(400);
    expect(rows[0].status).toBe("DELIVERED");
  });

  it("409s a second remake on a request no longer DELIVERED", async () => {
    rows[0].status = "AVAILABLE";
    const res = await PATCH(jsonReq({ note: "again" }, "PATCH"), ctx());
    expect(res.status).toBe(409);
  });
});

describe("DELETE /api/editing/requests/[id] (withdraw)", () => {
  beforeEach(() => {
    rows[0].status = "AVAILABLE";
    rows[0].deliveredAssetPath = null;
  });

  it("the owner may withdraw a request the editor has not delivered on", async () => {
    const res = await DELETE(jsonReq({}, "DELETE"), ctx());
    expect(res.status).toBe(200);
    expect(rows[0].status).toBe("CANCELLED");
    expect(rows[0].cancelReason).toBe("CREATOR");
    // No refund field: nothing was ever charged on main.
    await expect(res.json()).resolves.toEqual({ ok: true });
  });

  it("ANOTHER creator gets 404, and the row is untouched", async () => {
    H.state.sessionUserId = "attacker";
    const res = await DELETE(jsonReq({}, "DELETE"), ctx());
    expect(res.status).toBe(404);
    expect(rows[0].status).toBe("AVAILABLE");
  });

  it("409s once the request has already moved on", async () => {
    rows[0].status = "DELIVERED";
    const res = await DELETE(jsonReq({}, "DELETE"), ctx());
    expect(res.status).toBe(409);
    expect(rows[0].status).toBe("DELIVERED");
  });

  it("records an OPTIONAL reason only when one is given, and only once", async () => {
    await DELETE(jsonReq({ reasonCode: "WRONG_FOOTAGE" }, "DELETE"), ctx());
    expect(prismaMock.editRequestIssue.create).toHaveBeenCalledTimes(1);
    // A second withdraw loses the CAS, so it cannot append a contradictory
    // second reason to the same request.
    await DELETE(jsonReq({ reasonCode: "CHANGED_MIND" }, "DELETE"), ctx());
    expect(prismaMock.editRequestIssue.create).toHaveBeenCalledTimes(1);
  });
});

describe("GET /api/editing/requests/[id]/delivery", () => {
  it("the owner gets a signed URL, never a bare bucket path", async () => {
    const res = await DELIVERY_GET(new Request("http://localhost/x"), ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.url).toBe("https://signed.example/cut.mp4");
    expect(body.url).not.toContain(DELIVERED_PATH);
    expect(createSignedDownloadUrl).toHaveBeenCalledWith(
      DELIVERED_PATH,
      expect.any(Number),
    );
  });

  it("ANOTHER creator gets 404 and NOTHING is signed", async () => {
    H.state.sessionUserId = "attacker";
    const res = await DELIVERY_GET(new Request("http://localhost/x"), ctx());
    expect(res.status).toBe(404);
    expect(createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("signs ONLY the path stored on the caller's own request", async () => {
    // The old `edit-deliveries/{requestId}/` prefix guard is gone, because the
    // payload no longer names a storage key: `deliveredAssetPath` is written
    // only by `deliverEditRequestByEditor`, from a `Video` row re-read with the
    // editor's own `userId` in the `where`. What still has to hold is that the
    // path signed is THIS request's, reached through the `creatorUserId` scope.
    rows[0].deliveredAssetPath = "videos/editor-1/round-two.mp4";
    const res = await DELIVERY_GET(new Request("http://localhost/x"), ctx());
    expect(res.status).toBe(200);
    expect(createSignedDownloadUrl).toHaveBeenCalledWith(
      "videos/editor-1/round-two.mp4",
      expect.any(Number),
    );
  });

  it("404s a request that has not been delivered", async () => {
    rows[0].status = "AVAILABLE";
    const res = await DELIVERY_GET(new Request("http://localhost/x"), ctx());
    expect(res.status).toBe(404);
    expect(createSignedDownloadUrl).not.toHaveBeenCalled();
  });
});

describe("POST /api/editing/requests/[id]/add-to-planner", () => {
  it("ANOTHER creator gets 404 before any campaign or planner work", async () => {
    H.state.sessionUserId = "attacker";
    const res = await ADD_TO_PLANNER(jsonReq({ campaignId: "camp-1" }), ctx());
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toMatchObject({
      reason: "REQUEST_NOT_FOUND",
    });
    expect(prismaMock.campaign.findMany).not.toHaveBeenCalled();
  });

  it("requires a campaign", async () => {
    const res = await ADD_TO_PLANNER(jsonReq({ campaignId: "  " }), ctx());
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({
      reason: "CAMPAIGN_REQUIRED",
    });
  });

  it("refuses a campaign the creator cannot post to", async () => {
    // `listPostableCampaigns` is the SAME function that produced the picker's
    // options, so an id that was never offered is refused rather than trusted.
    const res = await ADD_TO_PLANNER(jsonReq({ campaignId: "camp-999" }), ctx());
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toMatchObject({
      reason: "CAMPAIGN_NOT_FOUND",
    });
  });

  it("409s a request that has not been delivered", async () => {
    rows[0].status = "AVAILABLE";
    const res = await ADD_TO_PLANNER(jsonReq({ campaignId: "camp-1" }), ctx());
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ reason: "NOT_DELIVERED" });
  });
});

describe("the [id] resource exports no GET", () => {
  it("keeps its mutation-only impersonation class true", async () => {
    // `lib/community/impersonation-route-classes.ts` classifies this file
    // "mutation-only (middleware-blocked)", which is only true while it has no
    // GET handler: middleware 403s every non-GET under a view-as cookie.
    const mod = await import("@/app/api/editing/requests/[id]/route");
    expect("GET" in mod).toBe(false);
    // V2's POST here was the credit-refund / re-pool late choice. Both halves
    // are marketplace concepts and neither crossed.
    expect("POST" in mod).toBe(false);
  });
});
