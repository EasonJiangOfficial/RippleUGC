/**
 * app/api/videos/from-drive-batch/__tests__/snap-wiring.adversarial.test.ts
 *
 * Inc 5b merge-gate — the REAL batch route's snap WIRING (snap LOGIC is covered
 * by lib/ultra/__tests__/snap-schedule*.test.ts). Drives POST end-to-end with a
 * controllable `@/lib/ultra/snap-schedule` to prove:
 *   - non-managed rows persist scheduledAt BYTE-IDENTICAL to new Date(scheduledAt)
 *     — millisecond precision, never touched;
 *   - a managed row whose grid is exhausted yields a PER-FILE error result (the
 *     batch route never returns a top-level 409), and OTHER files in the same
 *     batch are still processed;
 *   - a managed row that snaps persists the SNAPPED slot, not the client time;
 *   - the gate is fed the loaded planUser + the per-file campaign.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const db = vi.hoisted(() => ({
  scheduledPost: { create: vi.fn(), update: vi.fn() },
  video: { create: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
  campaign: { findFirst: vi.fn() },
  user: { findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

const snapMocks = vi.hoisted(() => ({
  // isVaGridManaged: mirror production semantics off the campaign brand so a
  // two-file batch can mix managed + own campaigns deterministically. (The
  // plan/brand gate LOGIC itself is unit-tested separately.)
  isVaGridManaged: vi.fn(
    (_planUser: unknown, campaign: { brandId?: string | null; brand?: { orgType?: string | null } | null } | null) =>
      !!campaign &&
      campaign.brandId != null &&
      campaign.brand?.orgType != null &&
      campaign.brand.orgType !== "COMMUNITY",
  ),
  snapUltraScheduledAt: vi.fn(),
}));
vi.mock("@/lib/ultra/snap-schedule", () => snapMocks);

const planMocks = vi.hoisted(() => ({
  requireProUser: vi.fn(),
  canCreatePost: vi.fn(),
  incrementPostUsage: vi.fn(),
  EFFECTIVE_PLAN_SELECT: {},
}));
vi.mock("@/lib/plan", () => planMocks);

const storageMocks = vi.hoisted(() => ({
  uploadBuffer: vi.fn(),
  deleteStorageObject: vi.fn(),
}));
vi.mock("@/lib/storage", () => storageMocks);

const queueMocks = vi.hoisted(() => ({ postQueueAdd: vi.fn(), enqueuePostReminder: vi.fn() }));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: queueMocks.postQueueAdd },
  enqueuePostReminder: queueMocks.enqueuePostReminder,
}));

const warmupMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/va/warmup-reminder", () => ({
  scheduleVaWarmupRemindersForUltraPost: warmupMock,
}));

const notifyMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/messaging", () => ({ notifyApprovalRequest: notifyMock }));

const rateLimitMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: rateLimitMock }));

import { POST } from "@/app/api/videos/from-drive-batch/route";

const USER_ID = "user-1";
const ACCOUNT_ID = "acct-ig-1";

/** Minimal valid MP4 head (ftyp box) + padding — passes the integrity gate. */
function fakeMp4(totalBytes = 2048): Buffer {
  const head = Buffer.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32,
  ]);
  return Buffer.concat([head, Buffer.alloc(Math.max(0, totalBytes - head.length))]);
}
function driveResponse(buffer: Buffer): Response {
  const headers: Record<string, string> = {
    "content-type": "video/mp4",
    "content-length": String(buffer.length),
  };
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
    arrayBuffer: async () =>
      buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
  } as unknown as Response;
}

const OWN_CAMPAIGN = {
  id: "camp-own",
  brandId: null,
  name: "Own",
  requireApproval: false,
  approvalMode: "NONE",
  brand: null,
};
const BRAND_CAMPAIGN = {
  id: "camp-brand",
  brandId: "brand-1",
  name: "Brand",
  requireApproval: false,
  approvalMode: "NONE",
  brand: { orgType: "BRAND" },
};

/** ISO ~1h in the future with a deliberately odd millisecond field. */
function futureIsoWithMs(ms: string): string {
  return new Date(Date.now() + 60 * 60 * 1000)
    .toISOString()
    .replace(/\.\d{3}Z$/, `.${ms}Z`);
}

function batchReq(files: Array<Record<string, unknown>>): NextRequest {
  return new NextRequest("http://localhost/api/videos/from-drive-batch", {
    method: "POST",
    body: JSON.stringify({ files }),
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  planMocks.requireProUser.mockResolvedValue({ userId: USER_ID, error: null });
  planMocks.canCreatePost.mockResolvedValue({ allowed: true });
  planMocks.incrementPostUsage.mockResolvedValue(undefined);
  rateLimitMock.mockResolvedValue({ allowed: true });
  db.user.findUnique.mockResolvedValue({ id: USER_ID, plan: "ULTRA" });
  db.connectedAccount.findMany.mockResolvedValue([
    { id: ACCOUNT_ID, userId: USER_ID, platform: "INSTAGRAM", username: "ig_user" },
  ]);
  db.campaign.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) =>
    where.id === "camp-brand" ? BRAND_CAMPAIGN : where.id === "camp-own" ? OWN_CAMPAIGN : null,
  );
  db.video.create.mockResolvedValue({ id: "vid-x" });
  db.scheduledPost.create.mockImplementation(async ({ data }: { data: { scheduledAt: Date } }) => ({
    id: "post-x",
    userId: USER_ID,
    scheduledAt: data.scheduledAt,
    status: "SCHEDULED",
    videoId: "vid-x",
  }));
  db.scheduledPost.update.mockResolvedValue({ id: "post-x" });
  storageMocks.uploadBuffer.mockResolvedValue(undefined);
  storageMocks.deleteStorageObject.mockResolvedValue(undefined);
  queueMocks.postQueueAdd.mockResolvedValue(undefined);
  queueMocks.enqueuePostReminder.mockResolvedValue(undefined);
  warmupMock.mockResolvedValue(undefined);
  // Default: no snap needed (overridden per test).
  snapMocks.snapUltraScheduledAt.mockResolvedValue({ conflict: true });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(driveResponse(fakeMp4())));
});

function file(over: Record<string, unknown>): Record<string, unknown> {
  return {
    driveFileId: "drivefile-1",
    filename: "clip.mp4",
    description: "",
    scheduledAt: futureIsoWithMs("789"),
    campaignId: "camp-own",
    accountIds: [ACCOUNT_ID],
    ...over,
  };
}

describe("from-drive-batch snap wiring", () => {
  it("NON-managed (own campaign) persists scheduledAt BYTE-IDENTICAL (ms precision), never snapping", async () => {
    const iso = futureIsoWithMs("789");
    const res = await POST(batchReq([file({ campaignId: "camp-own", scheduledAt: iso })]));
    const json = (await res.json()) as { results: Array<{ status: string }> };

    expect(res.status).toBe(200);
    expect(json.results[0].status).toBe("success");
    // The snap was NEVER invoked for a non-managed row.
    expect(snapMocks.snapUltraScheduledAt).not.toHaveBeenCalled();
    // scheduledAt is byte-identical to new Date(iso) — millisecond field intact.
    expect(db.scheduledPost.create).toHaveBeenCalledTimes(1);
    const created = db.scheduledPost.create.mock.calls[0][0].data as { scheduledAt: Date };
    expect(created.scheduledAt.getTime()).toBe(new Date(iso).getTime());
    expect(created.scheduledAt.getMilliseconds()).toBe(789);
  });

  it("MANAGED grid exhausted → PER-FILE error (no top-level 409) AND other files still processed", async () => {
    snapMocks.snapUltraScheduledAt.mockResolvedValue({ conflict: true });
    const ownIso = futureIsoWithMs("123");

    const res = await POST(
      batchReq([
        file({ filename: "brand.mp4", campaignId: "camp-brand" }),
        file({ filename: "own.mp4", campaignId: "camp-own", scheduledAt: ownIso }),
      ]),
    );
    const json = (await res.json()) as {
      results: Array<{ filename: string; status: string; error?: string; postId: string }>;
    };

    // Top-level response is 200 with a results[] — NOT a 409.
    expect(res.status).toBe(200);
    expect(json.results).toHaveLength(2);

    const brand = json.results.find((r) => r.filename === "brand.mp4")!;
    expect(brand.status).toBe("error");
    expect(brand.error).toMatch(/no available va posting slot/i);
    expect(brand.postId).toBe("");

    // The OWN file was still processed to success despite the sibling conflict.
    const own = json.results.find((r) => r.filename === "own.mp4")!;
    expect(own.status).toBe("success");

    // Exactly ONE post created (the own file); the conflicted brand file created
    // no ScheduledPost and consumed no plan usage.
    expect(db.scheduledPost.create).toHaveBeenCalledTimes(1);
    const created = db.scheduledPost.create.mock.calls[0][0].data as {
      campaignId: string;
      scheduledAt: Date;
    };
    expect(created.campaignId).toBe("camp-own");
    expect(created.scheduledAt.getTime()).toBe(new Date(ownIso).getTime());
    expect(planMocks.incrementPostUsage).toHaveBeenCalledTimes(1);

    // The gate saw the loaded planUser + the per-file campaign.
    expect(snapMocks.isVaGridManaged).toHaveBeenCalledWith(
      { id: USER_ID, plan: "ULTRA" },
      BRAND_CAMPAIGN,
    );
  });

  it("MANAGED + snap success persists the SNAPPED slot, not the client time", async () => {
    const requestedIso = futureIsoWithMs("456");
    const snappedSlot = new Date(Date.now() + 3 * 60 * 60 * 1000); // 3h out, distinct
    snapMocks.snapUltraScheduledAt.mockResolvedValue({ slot: snappedSlot });

    const res = await POST(
      batchReq([file({ filename: "brand.mp4", campaignId: "camp-brand", scheduledAt: requestedIso })]),
    );
    const json = (await res.json()) as { results: Array<{ status: string }> };
    expect(json.results[0].status).toBe("success");

    // The snap was called with the requested time, and the SNAPPED slot was
    // persisted — the raw client time must NOT survive for a managed row.
    expect(snapMocks.snapUltraScheduledAt).toHaveBeenCalledTimes(1);
    const snapArg = snapMocks.snapUltraScheduledAt.mock.calls[0][0] as {
      campaignId: string;
      creatorUserId: string;
      requestedAt: Date;
    };
    expect(snapArg.campaignId).toBe("camp-brand");
    expect(snapArg.creatorUserId).toBe(USER_ID);
    expect(snapArg.requestedAt.getTime()).toBe(new Date(requestedIso).getTime());

    const created = db.scheduledPost.create.mock.calls[0][0].data as { scheduledAt: Date };
    expect(created.scheduledAt.getTime()).toBe(snappedSlot.getTime());
    expect(created.scheduledAt.getTime()).not.toBe(new Date(requestedIso).getTime());
  });
});
