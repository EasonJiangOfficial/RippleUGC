/**
 * Tests for POST /api/posts/draft — handler-level integration test.
 *
 * Complements __tests__/api/posts-draft-schema.test.ts (which covers the
 * zod schema). This file exercises the route handler end-to-end with the
 * session, plan, rate-limit, and Prisma layers mocked so we can:
 *
 *   1. Verify unauthorized callers get 401.
 *   2. Verify plan-gated users get 403.
 *   3. Verify rate-limit triggers 429.
 *   4. Verify ownership check on campaignId.
 *   5. Verify a valid request creates a draft and returns the expected
 *      shape (matches GET /api/posts list items so the client can splice
 *      directly into local state).
 *   6. Verify default scheduledAt + creativePhase application.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { plannableCampaignWhere } from "@/lib/campaigns/creator-scope";
import { NextRequest } from "next/server";

// ─── Mocks ──────────────────────────────────────────────────────────────────

const requireSessionMock = vi.fn();
const checkRateLimitMock = vi.fn();
const canCreatePostMock = vi.fn();
const campaignFindFirstMock = vi.fn();
const scheduledPostCreateMock = vi.fn();
// Backs the accounts-gate (lib/posts/require-linked-account-campaign.ts).
const connectedAccountCountMock = vi.fn();
// Settings -> "Require approval by default" (owner 2026-10-23).
const userFindUniqueMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
}));

vi.mock("@/lib/plan", () => ({
  canCreatePost: (uid: string) => canCreatePostMock(uid),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    driveWatchFolder: { findFirst: vi.fn(async () => null) },
    user: { findUnique: (args: unknown) => userFindUniqueMock(args) },
    campaign: {
      findFirst: (args: unknown) => campaignFindFirstMock(args),
    },
    scheduledPost: {
      create: (args: unknown) => scheduledPostCreateMock(args),
    },
    // `count` backs the accounts-gate
    // (lib/posts/require-linked-account-campaign.ts) — satisfied by default
    // so this suite (draft-row defaults/response shape) is unaffected.
    connectedAccount: { count: (...args: unknown[]) => connectedAccountCountMock(...args) },
  },
}));

// Feature flag — gate the entire route behind PLANNER_OPTIMISTIC_DRAFTS.
// The flag defaults to OFF per hotfix; the existing happy-path tests below
// need the route to actually run, so we mock it ON. A dedicated test
// further down asserts the 410 behavior when it's OFF.
vi.mock("@/lib/feature-flags", () => ({
  PLANNER_OPTIMISTIC_DRAFTS: true,
}));

// Import AFTER mocks are wired so the route picks up the mocked modules.
import { POST } from "@/app/api/posts/draft/route";

function makeRequest(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/posts/draft", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  // Sensible defaults — happy path. Individual tests override as needed.
  requireSessionMock.mockResolvedValue({ userId: "user-1", error: null });
  checkRateLimitMock.mockResolvedValue({ allowed: true });
  canCreatePostMock.mockResolvedValue({ allowed: true });
  campaignFindFirstMock.mockResolvedValue({ id: "cmp-1" });
  connectedAccountCountMock.mockResolvedValue(1);
  userFindUniqueMock.mockResolvedValue({ requireApprovalByDefault: false });
  scheduledPostCreateMock.mockImplementation(
    ({ data }: { data: Record<string, unknown> }) =>
      Promise.resolve({
        id: "draft-123",
        userId: data.userId,
        campaignId: data.campaignId ?? null,
        description: data.description,
        scheduledAt: data.scheduledAt,
        status: data.status,
        creativePhase: data.creativePhase,
        referenceVideoType: null,
        referenceVideoId: null,
        referenceVideoSnapshot: null,
        campaign: data.campaignId
          ? { id: "cmp-1", name: "Test", color: "#000", brandId: null }
          : null,
      }),
  );
});

// ─── Approval is OPT-IN (owner 2026-10-22) ─────────────────────────────────

describe("POST /api/posts/draft — the creator approval hold is opt-in", () => {
  /**
   * ⚠️ SPEC CHANGE, owner 2026-10-22: *"make require approval off by defualt
   * instead of on"*. The row is still born with the value written EXPLICITLY
   * (never NULL, never a column default) — the value is now `false`.
   *
   * History — owner, 2026-08-10: *"this should be on by default not off it should be opt
   * out not opt in"* — screenshotting the planner slide-out's "Require approval
   * before publishing" toggle rendered OFF.
   *
   * The slide-out's local default was ALREADY `useState(true)`. It never
   * applied, because `effectiveRequireApproval` reads the PERSISTED column the
   * moment a row exists (deliberately — that derivation is the fix for the
   * owner's thrice-reported #1198/#1199 bug), and the planner PRE-CREATES this
   * row before opening the slide-out. Every planner row therefore arrived with
   * a NULL column, which `=== true` collapses to OFF.
   *
   * So the default has to live on the ROW, and this is where the row is born.
   */
  it("writes creatorRequireApproval: false (explicitly, not NULL) on a freshly created draft", async () => {
    const res = await POST(makeRequest({}));
    expect(res.status).toBe(201);

    // Guard the guard: if the create was never called, an `expect` on
    // `undefined?.data` would vacuously pass.
    expect(scheduledPostCreateMock).toHaveBeenCalledTimes(1);
    const { data } = scheduledPostCreateMock.mock.calls[0][0];
    expect(data.creatorRequireApproval).toBe(false);
  });

  it("still writes it when the draft is created against a campaign", async () => {
    const res = await POST(makeRequest({ campaignId: "cmp-1" }));
    expect(res.status).toBe(201);
    expect(scheduledPostCreateMock).toHaveBeenCalledTimes(1);
    expect(
      scheduledPostCreateMock.mock.calls[0][0].data.creatorRequireApproval,
    ).toBe(false);
  });
});

describe("POST /api/posts/draft — the creator's Settings default seeds the row (owner 2026-10-23)", () => {
  it("writes creatorRequireApproval: true when \"Require approval by default\" is on", async () => {
    userFindUniqueMock.mockResolvedValue({ requireApprovalByDefault: true });
    const res = await POST(makeRequest({}));
    expect(res.status).toBe(201);
    expect(scheduledPostCreateMock).toHaveBeenCalledTimes(1);
    expect(scheduledPostCreateMock.mock.calls[0][0].data.creatorRequireApproval).toBe(true);
    // Read for THIS user, not anyone else's.
    expect(userFindUniqueMock).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "user-1" } }),
    );
  });
});

// ─── Auth + gating ─────────────────────────────────────────────────────────

describe("POST /api/posts/draft — auth + gating", () => {
  it("returns 401 when the session is missing", async () => {
    requireSessionMock.mockResolvedValueOnce({
      userId: null,
      error: new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
      }),
    });

    const res = await POST(makeRequest({}));
    expect(res.status).toBe(401);
  });

  it("returns 429 when the rate-limit budget is exhausted", async () => {
    checkRateLimitMock.mockResolvedValueOnce({ allowed: false });

    const res = await POST(makeRequest({}));
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.error).toMatch(/too many requests/i);
  });

  it("does NOT plan-gate draft creation — the daily quota applies at publish, not draft", async () => {
    // Drafts carry no video, and canCreatePost only counts rows with a video,
    // so the route intentionally skips the post-quota gate here: a creator can
    // line up drafts even at their daily cap, and the cap is enforced when a
    // video is attached / the post is published. (Previously this asserted a
    // 403; the gate was removed when optimistic drafts shipped video-less.)
    canCreatePostMock.mockResolvedValueOnce({
      allowed: false,
      reason: "Free plan limit reached",
    });

    const res = await POST(makeRequest({}));
    expect(res.status).toBe(201);
  });

  it("returns 400 when the body has an invalid campaignId (empty string)", async () => {
    const res = await POST(makeRequest({ campaignId: "" }));
    expect(res.status).toBe(400);
  });

  it("returns 400 when the body has an invalid scheduledAt (not ISO)", async () => {
    const res = await POST(makeRequest({ scheduledAt: "tomorrow at 5" }));
    expect(res.status).toBe(400);
  });
});

// ─── Ownership ─────────────────────────────────────────────────────────────

describe("POST /api/posts/draft — campaign ownership", () => {
  it("returns 404 when the provided campaignId does not belong to the user", async () => {
    campaignFindFirstMock.mockResolvedValueOnce(null);

    const res = await POST(makeRequest({ campaignId: "stolen-cmp" }));
    expect(res.status).toBe(404);
    // Verify the ownership query asks the SHARED admission rule — the same
    // `plannableCampaignWhere` GET /api/campaigns builds the creator's UGC
    // Deal picker from — rather than a filter spelled out here. Written
    // against the helper, not a literal, so the door and the picker cannot
    // drift apart again without this failing.
    expect(campaignFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "stolen-cmp", ...plannableCampaignWhere("user-1") },
      }),
    );
    expect(scheduledPostCreateMock).not.toHaveBeenCalled();
  });

  it("rejects an ARCHIVED campaign (the archivedAt: null filter excludes it → 404)", async () => {
    // An archived campaign won't match `archivedAt: null`, so the lookup
    // returns null exactly like a non-owned campaign.
    campaignFindFirstMock.mockResolvedValueOnce(null);
    const res = await POST(makeRequest({ campaignId: "archived-cmp" }));
    const json = await res.json().catch(() => ({}));
    expect(res.status).toBe(404);
    expect(json.error).toMatch(/archived/i);
    expect(scheduledPostCreateMock).not.toHaveBeenCalled();
  });

  it("skips the ownership check entirely when no campaignId is supplied", async () => {
    const res = await POST(makeRequest({}));
    expect(res.status).toBe(201);
    expect(campaignFindFirstMock).not.toHaveBeenCalled();
  });
});

// ─── Defaults ──────────────────────────────────────────────────────────────

describe("POST /api/posts/draft — defaults", () => {
  it("creates a draft with creativePhase=NOT_STARTED and scheduledAt today @ 09:00 when none provided", async () => {
    const res = await POST(makeRequest({}));
    expect(res.status).toBe(201);

    const callArgs = scheduledPostCreateMock.mock.calls[0][0];
    expect(callArgs.data.creativePhase).toBe("NOT_STARTED");
    expect(callArgs.data.userId).toBe("user-1");
    expect(callArgs.data.status).toBe("SCHEDULED");
    expect(callArgs.data.description).toBe("");

    // With no stored creator zone, the shared rule is 09:00 UTC.
    const sched = new Date(callArgs.data.scheduledAt);
    expect(sched.getUTCHours()).toBe(9);
    expect(sched.getUTCMinutes()).toBe(0);
  });

  it("honors caller-supplied creativePhase", async () => {
    const res = await POST(makeRequest({ creativePhase: "FEEDBACK" }));
    expect(res.status).toBe(201);
    const callArgs = scheduledPostCreateMock.mock.calls[0][0];
    expect(callArgs.data.creativePhase).toBe("FEEDBACK");
  });

  /**
   * Editing is an ordinary column (owner, 2026-10-13: *"it's just a stage"*).
   * A row added from the Editing group's "Add video" is created IN Editing,
   * with no job clock, so nothing holds it and no editor is told.
   */
  it("stores a caller-supplied EDITING phase as asked, with no job", async () => {
    const res = await POST(makeRequest({ creativePhase: "EDITING" }));
    expect(res.status).toBe(201);
    const callArgs = scheduledPostCreateMock.mock.calls[0][0];
    expect(callArgs.data.creativePhase).toBe("EDITING");
    expect(callArgs.data).not.toHaveProperty("editClaimDueAt");
    expect(callArgs.data).not.toHaveProperty("editDeliveryDueAt");
  });

  it("creates the draft with a POSITIVE sortOrder (never the 0 sentinel)", async () => {
    // Regression: drafts used to inherit the migration default
    // (sortOrder=0) which acted as a section "head" and broke
    // cross-section drop math — see CRITICAL 2 in the code-review notes.
    const res = await POST(makeRequest({}));
    expect(res.status).toBe(201);
    const callArgs = scheduledPostCreateMock.mock.calls[0][0];
    expect(typeof callArgs.data.sortOrder).toBe("number");
    expect(callArgs.data.sortOrder).toBeGreaterThan(0);
  });

  it("HIGH 5: two concurrent draft creates get DISTINCT sortOrder values", async () => {
    // Codex HIGH 5: rapid-fire clicks used to all land on INITIAL_TOP
    // (1_000_000) → many siblings with identical sortOrder. Now the
    // route adds a `Date.now() % 1_000_000` offset so each call gets a
    // unique value. Two near-simultaneous calls should differ unless
    // they land on the exact same ms; even then the rebalance picks up.
    const a = await POST(makeRequest({}));
    // Force at least one ms of separation so the test is deterministic
    // (the actual fix relies on Date.now() resolution, not on this).
    await new Promise((r) => setTimeout(r, 2));
    const b = await POST(makeRequest({}));
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    const so1 = scheduledPostCreateMock.mock.calls[0][0].data.sortOrder;
    const so2 = scheduledPostCreateMock.mock.calls[1][0].data.sortOrder;
    expect(so1).not.toBe(so2);
  });

  it("honors caller-supplied scheduledAt", async () => {
    const iso = "2026-12-25T17:30:00.000Z";
    const res = await POST(makeRequest({ scheduledAt: iso }));
    expect(res.status).toBe(201);
    const callArgs = scheduledPostCreateMock.mock.calls[0][0];
    expect(new Date(callArgs.data.scheduledAt).toISOString()).toBe(iso);
  });
});

// ─── Response shape ────────────────────────────────────────────────────────

describe("POST /api/posts/draft — response shape", () => {
  it("returns the row shape the planner client splices into local state", async () => {
    const res = await POST(makeRequest({ campaignId: "cmp-1" }));
    expect(res.status).toBe(201);

    const body = await res.json();
    // All keys the client's `GET /api/posts` list items expose.
    expect(body).toMatchObject({
      id: expect.any(String),
      status: "SCHEDULED",
      description: "",
      scheduledAt: expect.any(String),
      campaignId: "cmp-1",
      video: null,
      targets: [],
      creativePhase: "NOT_STARTED",
      referenceVideoType: null,
      referenceVideoId: null,
      referenceVideoSnapshot: null,
      campaign: expect.objectContaining({ id: "cmp-1" }),
    });
  });
});

// ─── Feature-flag gate ─────────────────────────────────────────────────────

describe("POST /api/posts/draft — feature flag gate", () => {
  it("returns 410 Gone when PLANNER_OPTIMISTIC_DRAFTS is disabled", async () => {
    // Re-import the route with the flag forced OFF, mirroring the
    // production default. The flag check fires before any downstream
    // dependency is hit, so we only need to redefine that mock.
    vi.resetModules();
    vi.doMock("@/lib/feature-flags", () => ({
      PLANNER_OPTIMISTIC_DRAFTS: false,
    }));

    const { POST: PostGated } = await import("@/app/api/posts/draft/route");
    const req = new NextRequest("http://localhost/api/posts/draft", {
      method: "POST",
      body: JSON.stringify({}),
      headers: { "Content-Type": "application/json" },
    });
    const res = await PostGated(req);
    expect(res.status).toBe(410);

    // Restore the default-on flag mock so any subsequent test in this
    // file picks up the original.
    vi.doUnmock("@/lib/feature-flags");
    vi.resetModules();
  });
});
