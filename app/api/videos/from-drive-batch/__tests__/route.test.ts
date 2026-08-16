/**
 * Tests for POST /api/videos/from-drive-batch — download-integrity gate.
 *
 * Focus: the [HIGH] hardening bug where Google's large-file virus-scan HTML
 * interstitial (a 200 + HTML body from the public uc?export=download URL) was
 * uploaded to storage and turned into a Video + ScheduledPost + publish job +
 * reminder, consuming the plan cap, and only failing later at publish.
 *
 * These tests assert that:
 *   - An HTML interstitial body is rejected per-file (status "error") and NONE
 *     of the create/upload/enqueue side effects run.
 *   - A truncated transfer (fewer bytes than Content-Length) is rejected the
 *     same way.
 *   - A genuine binary video body still succeeds end-to-end (no regression).
 *
 * External deps mocked: session, prisma, storage, queue, plan, rate-limit,
 * youtube categories, and global fetch (the Drive download). No live DB/Redis.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireSessionMock = vi.fn();
const requireProUserMock = vi.fn();
const checkRateLimitMock = vi.fn();
const canCreatePostMock = vi.fn();
const uploadBufferMock = vi.fn();
const deleteStorageObjectMock = vi.fn();
const connectedAccountFindManyMock = vi.fn();
// Backs the accounts-gate (lib/posts/require-linked-account-campaign.ts).
const connectedAccountCountMock = vi.fn();
const campaignFindFirstMock = vi.fn();
const videoCreateMock = vi.fn();
const scheduledPostCreateMock = vi.fn();
const scheduledPostUpdateMock = vi.fn();
const postQueueAddMock = vi.fn();
const enqueuePostReminderMock = vi.fn();
// The success path awaits scheduleVaWarmupRemindersForUltraPost, which looks
// the creator up (prisma.user.findUnique + EFFECTIVE_PLAN_SELECT) to
// short-circuit on plan — a PRO user makes the Ultra VA-reminder helper no-op.
const userFindUniqueMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
}));

vi.mock("@/lib/plan", () => ({
  canCreatePost: (...args: unknown[]) => canCreatePostMock(...args),
  // Drive batch import is now Pro-gated server-side (requireSoftwareFeatureUser).
  requireSoftwareFeatureUser: (...args: unknown[]) => requireProUserMock(...args),
  // Used by the (transitively imported) Ultra VA warmup-reminder helper to
  // short-circuit on the creator's plan — PRO/FREE means no-op.
  EFFECTIVE_PLAN_SELECT: {
    plan: true,
    trialEndsAt: true,
    stripeSubscriptionId: true,
    trialDecisionMade: true,
  },
  effectivePlan: (user: { plan: string }) => user.plan,
}));

vi.mock("@/lib/storage", () => ({
  uploadBuffer: (...args: unknown[]) => uploadBufferMock(...args),
  deleteStorageObject: (...args: unknown[]) => deleteStorageObjectMock(...args),
}));

vi.mock("@/lib/prisma", () => {
  const prismaStub: Record<string, unknown> = {
    connectedAccount: {
      findMany: (args: unknown) => connectedAccountFindManyMock(args),
      count: (args: unknown) => connectedAccountCountMock(args),
    },
    campaign: {
      findFirst: (args: unknown) => campaignFindFirstMock(args),
      findUnique: (args: unknown) => campaignFindFirstMock(args),
    },
    video: {
      create: (args: unknown) => videoCreateMock(args),
    },
    scheduledPost: {
      create: (args: unknown) => scheduledPostCreateMock(args),
      update: (args: unknown) => scheduledPostUpdateMock(args),
    },
    user: {
      findUnique: (args: unknown) => userFindUniqueMock(args),
    },
    /**
     * ⚠️ Spec Q17. `scheduleVaWarmupRemindersForUltraPost` used to read the
     * creator's plan first and return early for a non-ULTRA creator, so it
     * never reached this delegate. The plan lookup is gone (the roster query
     * was always the stricter gate), so the helper now goes straight here.
     * Null = unrostered, which is every creator in this suite.
     */
    vaAssignment: { findUnique: async () => null },
    /**
     * The credit debit joins the insert's transaction (lib/scheduling/hooks.ts),
     * so the non-managed create path now opens one. The callback runs inline
     * against this same stub, preserving the exact call sequence this suite was
     * written against.
     */
    $transaction: async (fn: (tx: unknown) => unknown) => fn(prismaStub),
  };
  return { prisma: prismaStub };
});

vi.mock("@/lib/queue", () => ({
  postQueue: {
    add: (...args: unknown[]) => postQueueAddMock(...args),
  },
  enqueuePostReminder: (...args: unknown[]) => enqueuePostReminderMock(...args),
}));

vi.mock("@/lib/youtube/categories", () => ({
  isValidYouTubeCategoryId: () => true,
}));

import { POST } from "../route";

const USER_ID = "user-1";
const ACCOUNT_ID = "acct-instagram-1";

/** A minimal valid-looking MP4 buffer (box size + "ftyp" + brand + padding). */
function fakeMp4(totalBytes = 2048): Buffer {
  const head = Buffer.from([
    0x00, 0x00, 0x00, 0x18, // box size
    0x66, 0x74, 0x79, 0x70, // "ftyp"
    0x6d, 0x70, 0x34, 0x32, // "mp42"
  ]);
  return Buffer.concat([head, Buffer.alloc(Math.max(0, totalBytes - head.length))]);
}

/** Build a Response-like object for the mocked global fetch. */
function driveResponse(buffer: Buffer, headers: Record<string, string>): Response {
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
    arrayBuffer: async () =>
      buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
  } as unknown as Response;
}

function makeRequest(overrides: Record<string, unknown> = {}): NextRequest {
  const body = {
    files: [
      {
        driveFileId: "abcdef1234567890",
        filename: "clip.mp4",
        description: "",
        scheduledAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        campaignId: "camp-1",
        accountIds: [ACCOUNT_ID],
        ...overrides,
      },
    ],
  };
  return new NextRequest("http://localhost/api/videos/from-drive-batch", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

/** Asserts none of the persistence/enqueue side effects ran for a file. */
function expectNoSideEffects() {
  expect(uploadBufferMock).not.toHaveBeenCalled();
  expect(videoCreateMock).not.toHaveBeenCalled();
  expect(scheduledPostCreateMock).not.toHaveBeenCalled();
  expect(postQueueAddMock).not.toHaveBeenCalled();
  expect(enqueuePostReminderMock).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  // Pro gate passes by default (a paying user) — the route's first guard.
  requireProUserMock.mockResolvedValue({ userId: USER_ID, error: null });
  checkRateLimitMock.mockResolvedValue({ allowed: true });
  canCreatePostMock.mockResolvedValue({ allowed: true });
  connectedAccountFindManyMock.mockResolvedValue([
    { id: ACCOUNT_ID, userId: USER_ID, platform: "INSTAGRAM", username: "ig_user" },
  ]);
  // Accounts gate satisfied by default — this suite is about the
  // download-integrity/org-root/scheduledAt gates, not the accounts gate.
  connectedAccountCountMock.mockResolvedValue(1);
  campaignFindFirstMock.mockResolvedValue({ id: "camp-1", userId: USER_ID });
  uploadBufferMock.mockResolvedValue(undefined);
  deleteStorageObjectMock.mockResolvedValue(undefined);
  videoCreateMock.mockResolvedValue({ id: "vid-1" });
  scheduledPostCreateMock.mockResolvedValue({ id: "post-1" });
  scheduledPostUpdateMock.mockResolvedValue({ id: "post-1" });
  postQueueAddMock.mockResolvedValue(undefined);
  enqueuePostReminderMock.mockResolvedValue(undefined);
  // Non-ULTRA creator: the awaited Ultra VA-reminder helper must no-op.
  // ADMIN, not PRO: this suite is about download integrity, storage cleanup and
  // enqueue ordering, and ADMIN is a real `requireSoftwareFeatureUser`-passing tier that is
  // NOT credit-metered (lib/credits/plans.ts) — so the schedule-time credit
  // debit returns before any balance read and cannot make these assertions
  // depend on a seeded balance. The charge itself is covered by
  // lib/scheduling/__tests__/credit-charge.test.ts and its call-site sweep.
  userFindUniqueMock.mockResolvedValue({
    plan: "ADMIN",
    trialEndsAt: null,
    stripeSubscriptionId: "sub_1",
    trialDecisionMade: true,
  });
});

describe("POST /api/videos/from-drive-batch — download-integrity gate", () => {
  it("rejects Google's HTML virus-scan interstitial without creating a post", async () => {
    const html = Buffer.from(
      "<!DOCTYPE html><html><body>Google Drive can't scan this file for viruses.</body></html>",
    );
    const fetchMock = vi
      .fn()
      .mockResolvedValue(driveResponse(html, { "content-type": "text/html", "content-length": String(html.length) }));
    vi.stubGlobal("fetch", fetchMock);

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.results).toHaveLength(1);
    expect(json.results[0].status).toBe("error");
    expect(json.results[0].error).toMatch(/not a video|html/i);
    expect(json.results[0].videoId).toBe("");
    expect(json.results[0].postId).toBe("");
    expectNoSideEffects();
  });

  it("rejects a truncated transfer (fewer bytes than Content-Length)", async () => {
    const partial = fakeMp4(900);
    const fetchMock = vi.fn().mockResolvedValue(
      // Advertises far more bytes than the body actually contains.
      driveResponse(partial, { "content-type": "video/mp4", "content-length": "500000" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(json.results[0].status).toBe("error");
    expect(json.results[0].error).toMatch(/truncated/i);
    expectNoSideEffects();
  });

  it("succeeds for a genuine binary video body (no regression)", async () => {
    const mp4 = fakeMp4(4096);
    const fetchMock = vi.fn().mockResolvedValue(
      driveResponse(mp4, { "content-type": "video/mp4", "content-length": String(mp4.length) }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(json.results[0].status).toBe("success");
    expect(uploadBufferMock).toHaveBeenCalledTimes(1);
    expect(videoCreateMock).toHaveBeenCalledTimes(1);
    expect(scheduledPostCreateMock).toHaveBeenCalledTimes(1);
    expect(postQueueAddMock).toHaveBeenCalledTimes(1);
    expect(enqueuePostReminderMock).toHaveBeenCalledTimes(1);
  });

  it("does not consume the plan cap or upload when integrity fails", async () => {
    const json = Buffer.from('{"error":"File too large to scan"}');
    const fetchMock = vi.fn().mockResolvedValue(
      driveResponse(json, { "content-type": "application/json", "content-length": String(json.length) }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await POST(makeRequest());
    const body = await res.json();

    expect(body.results[0].status).toBe("error");
    // Storage cleanup must not fire either — we reject BEFORE uploadBuffer.
    expect(deleteStorageObjectMock).not.toHaveBeenCalled();
    expectNoSideEffects();
  });
});

describe("POST /api/videos/from-drive-batch — Pro gate (paywall enforcement)", () => {
  it("rejects a Free user at the API even when the UI is bypassed", async () => {
    // requireSoftwareFeatureUser returns a 403 for an over-tier (Free) caller. The route's
    // FIRST guard must short-circuit before any download/upload/post happens —
    // this is the server-side enforcement of the marketed Pro-only feature.
    requireProUserMock.mockResolvedValue({
      userId: null,
      error: new Response(
        JSON.stringify({ error: "This is a Pro feature. Upgrade to access it." }),
        { status: 403, headers: { "content-type": "application/json" } },
      ),
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const res = await POST(makeRequest());
    expect(res.status).toBe(403);
    // No download, no upload, no post — the gate stops everything up front.
    expect(fetchMock).not.toHaveBeenCalled();
    expectNoSideEffects();
  });
});

describe("POST /api/videos/from-drive-batch — scheduledAt bounds (LOW)", () => {
  it("rejects a past scheduledAt before any download or fetch", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    // 1 hour in the PAST — would otherwise clamp delayMs to 0 and publish now.
    const past = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const res = await POST(makeRequest({ scheduledAt: past }));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.results[0].status).toBe("error");
    expect(json.results[0].error).toMatch(/5 minutes in the future/i);
    expect(fetchMock).not.toHaveBeenCalled();
    expectNoSideEffects();
  });

  it("rejects a scheduledAt within the 5-minute publish buffer", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    // 1 minute out — inside the worker's 5-min buffer.
    const soon = new Date(Date.now() + 60 * 1000).toISOString();
    const res = await POST(makeRequest({ scheduledAt: soon }));
    const json = await res.json();

    expect(json.results[0].status).toBe("error");
    expect(json.results[0].error).toMatch(/5 minutes in the future/i);
    expect(fetchMock).not.toHaveBeenCalled();
    expectNoSideEffects();
  });

  it("rejects a far-future scheduledAt beyond the max horizon", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    // 2 years out — would park a delayed BullMQ job in Redis indefinitely.
    const farFuture = new Date(Date.now() + 2 * 365 * 24 * 60 * 60 * 1000).toISOString();
    const res = await POST(makeRequest({ scheduledAt: farFuture }));
    const json = await res.json();

    expect(json.results[0].status).toBe("error");
    expect(json.results[0].error).toMatch(/too far in the future/i);
    expect(fetchMock).not.toHaveBeenCalled();
    expectNoSideEffects();
  });

  it("accepts a scheduledAt comfortably past the buffer (no regression)", async () => {
    const mp4 = fakeMp4(4096);
    const fetchMock = vi.fn().mockResolvedValue(
      driveResponse(mp4, { "content-type": "video/mp4", "content-length": String(mp4.length) }),
    );
    vi.stubGlobal("fetch", fetchMock);

    // 1 hour out — the default makeRequest time; explicit here for clarity.
    const ok = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const res = await POST(makeRequest({ scheduledAt: ok }));
    const json = await res.json();

    expect(json.results[0].status).toBe("success");
    expect(postQueueAddMock).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/videos/from-drive-batch — storage cleanup vs. persistence (E1)", () => {
  function okDriveFetch() {
    const mp4 = fakeMp4(4096);
    const fetchMock = vi.fn().mockResolvedValue(
      driveResponse(mp4, { "content-type": "video/mp4", "content-length": String(mp4.length) }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("PRESERVES storage when the BullMQ enqueue fails AFTER the Video + ScheduledPost commit", async () => {
    okDriveFetch();
    // The Video + ScheduledPost + publishJobId update all succeed; only the
    // delayed-job enqueue throws (e.g. Redis down).
    postQueueAddMock.mockRejectedValueOnce(new Error("redis unavailable"));

    const res = await POST(makeRequest());
    const json = await res.json();

    // The file surfaces as an error (the enqueue failed) ...
    expect(res.status).toBe(200);
    expect(json.results[0].status).toBe("error");
    // ... but the durable rows WERE committed and the plan cap consumed.
    expect(videoCreateMock).toHaveBeenCalledTimes(1);
    expect(scheduledPostCreateMock).toHaveBeenCalledTimes(1);
    // CRITICAL (E1): the uploaded media is NOT deleted. The committed post points
    // at it and the (userId, driveFileId) dedupe marker still matches real media,
    // so a later poll neither strands the post on missing media nor re-imports it.
    expect(deleteStorageObjectMock).not.toHaveBeenCalled();
  });

  it("PRESERVES storage when a post-commit reminder step fails (any failure past persistence)", async () => {
    okDriveFetch();
    // Enqueue succeeds; the warm-up reminder (a later post-commit step) throws.
    enqueuePostReminderMock.mockRejectedValueOnce(new Error("reminder queue down"));

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(json.results[0].status).toBe("error");
    expect(scheduledPostCreateMock).toHaveBeenCalledTimes(1);
    // Invariant: durable rows exist ⇒ storage is never deleted.
    expect(deleteStorageObjectMock).not.toHaveBeenCalled();
  });

  it("STILL deletes storage when the ScheduledPost create throws (pre-commit failure — unchanged)", async () => {
    okDriveFetch();
    // Upload + Video.create succeed; the ScheduledPost create throws → NO durable
    // post exists, so the orphaned upload MUST be freed exactly as before.
    scheduledPostCreateMock.mockRejectedValueOnce(new Error("db write failed"));

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(json.results[0].status).toBe("error");
    expect(uploadBufferMock).toHaveBeenCalledTimes(1);
    // Storage freed exactly once; the plan cap was NOT consumed (no durable post).
    expect(deleteStorageObjectMock).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/videos/from-drive-batch — org-root guard (task #75 D5)", () => {
  // The dual-account F1 leak: an isCreatorEnabled brand owner's session userId IS
  // the brand id, so the `userId: userId!` campaign filter ALSO matches the org's
  // ROOT program campaign (userId === brandId). A batch import must NEVER mint
  // into it — once published it would pay the org's own owner (creatorId ===
  // brandId). The guard fires BEFORE the Drive download, so nothing runs.

  it("rejects an org-root campaign (userId === brandId) with the neutral error and NO side effects", async () => {
    // The query returns the org-root row (it matches the userId filter); the
    // JS guard must exclude it. brandId === USER_ID is the org-root signature.
    campaignFindFirstMock.mockResolvedValue({
      id: "camp-1",
      userId: USER_ID,
      brandId: USER_ID,
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.results[0].status).toBe("error");
    // Neutral error — indistinguishable from not-found/archived (no oracle).
    expect(json.results[0].error).toMatch(/not found or is archived/i);
    expect(json.results[0].videoId).toBe("");
    expect(json.results[0].postId).toBe("");
    // Guard is BEFORE the download: not even a Drive fetch happens.
    expect(fetchMock).not.toHaveBeenCalled();
    expectNoSideEffects();
  });

  it("rejects org-root EVEN with a genuine video body — proving the org-root guard, not the integrity gate, blocks it", async () => {
    campaignFindFirstMock.mockResolvedValue({
      id: "camp-1",
      userId: USER_ID,
      brandId: USER_ID,
    });
    // A perfectly valid MP4 is available — if the guard were absent this would
    // download, upload, and mint. It must still be rejected.
    const mp4 = fakeMp4(4096);
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        driveResponse(mp4, {
          "content-type": "video/mp4",
          "content-length": String(mp4.length),
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(json.results[0].status).toBe("error");
    expect(json.results[0].error).toMatch(/not found or is archived/i);
    expect(fetchMock).not.toHaveBeenCalled();
    expectNoSideEffects();
  });

  it("ALLOWS a replica campaign the enabled owner joined in another org (brandId ≠ userId) — no over-blocking", async () => {
    // Contrast/no-regression: a real replica (brandId is a DIFFERENT brand id)
    // is a creator campaign and must still import successfully.
    campaignFindFirstMock.mockResolvedValue({
      id: "camp-1",
      userId: USER_ID,
      brandId: "brand-OTHER",
    });
    const mp4 = fakeMp4(4096);
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        driveResponse(mp4, {
          "content-type": "video/mp4",
          "content-length": String(mp4.length),
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(json.results[0].status).toBe("success");
    expect(videoCreateMock).toHaveBeenCalledTimes(1);
    expect(scheduledPostCreateMock).toHaveBeenCalledTimes(1);
  });
});
