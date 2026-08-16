/**
 * Batch Drive import honors the folder caption setting when the per-file
 * caption is left empty. Typed captions still win.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireSessionMock = vi.fn();
const requireProUserMock = vi.fn();
const checkRateLimitMock = vi.fn();
const canCreatePostMock = vi.fn();
const incrementPostUsageMock = vi.fn();
const uploadBufferMock = vi.fn();
const deleteStorageObjectMock = vi.fn();
const connectedAccountFindManyMock = vi.fn();
const connectedAccountCountMock = vi.fn();
const campaignFindFirstMock = vi.fn();
const videoCreateMock = vi.fn();
const scheduledPostCreateMock = vi.fn();
const scheduledPostUpdateMock = vi.fn();
const postQueueAddMock = vi.fn();
const enqueuePostReminderMock = vi.fn();
const userFindUniqueMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
}));
vi.mock("@/lib/plan", () => ({
  canCreatePost: (...args: unknown[]) => canCreatePostMock(...args),
  incrementPostUsage: (...args: unknown[]) => incrementPostUsageMock(...args),
  requireProUser: (...args: unknown[]) => requireProUserMock(...args),
  requireSoftwareFeatureUser: (...args: unknown[]) => requireProUserMock(...args),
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
    vaAssignment: { findUnique: async () => null },
    $transaction: async (fn: (tx: unknown) => unknown) => fn(prismaStub),
  };
  return { prisma: prismaStub };
});
vi.mock("@/lib/queue", () => ({
  postQueue: { add: (...args: unknown[]) => postQueueAddMock(...args) },
  enqueuePostReminder: (...args: unknown[]) => enqueuePostReminderMock(...args),
}));
vi.mock("@/lib/va/warmup-reminder", () => ({
  scheduleVaWarmupRemindersForUltraPost: vi.fn(),
}));
vi.mock("@/lib/ultra/snap-schedule", () => ({
  isVaGridManaged: () => false,
  createManagedUltraPost: vi.fn(),
}));
vi.mock("@/lib/ultra/dispatch-effects", () => ({
  mintWarmupTasks: vi.fn(),
}));
vi.mock("@/lib/youtube/categories", () => ({
  isValidYouTubeCategoryId: () => true,
}));
vi.mock("@/lib/approval/gate", () => ({
  postNeedsApproval: () => false,
}));
vi.mock("@/lib/messaging", () => ({
  notifyApprovalRequest: vi.fn(),
}));
vi.mock("@/lib/campaigns/creator-scope", () => ({
  assertCreatorScopedCampaign: () => undefined,
}));
vi.mock("@/lib/review-link/auto-mint", () => ({
  syncReviewLinkForPostSafe: vi.fn(),
}));

import { POST } from "@/app/api/videos/from-drive-batch/route";

const USER_ID = "user-1";
const ACCOUNT_ID = "acct-1";

function fakeMp4(totalBytes = 64): Buffer {
  const head = Buffer.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32,
  ]);
  return Buffer.concat([head, Buffer.alloc(Math.max(0, totalBytes - head.length))]);
}

function driveResponse(buffer: Buffer): Response {
  return {
    ok: true,
    status: 200,
    headers: {
      get: (k: string) =>
        k.toLowerCase() === "content-type"
          ? "video/mp4"
          : k.toLowerCase() === "content-length"
            ? String(buffer.length)
            : null,
    },
    arrayBuffer: async () =>
      buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
  } as unknown as Response;
}

function makeRequest(overrides: Record<string, unknown> = {}): NextRequest {
  return new NextRequest("http://localhost/api/videos/from-drive-batch", {
    method: "POST",
    body: JSON.stringify({
      files: [
        {
          driveFileId: "abcdef1234567890",
          filename: "summer haul.mp4",
          description: "",
          scheduledAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
          campaignId: "camp-1",
          accountIds: [ACCOUNT_ID],
          ...overrides,
        },
      ],
    }),
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  requireProUserMock.mockResolvedValue({ userId: USER_ID, error: null });
  checkRateLimitMock.mockResolvedValue({ allowed: true });
  canCreatePostMock.mockResolvedValue({ allowed: true });
  incrementPostUsageMock.mockResolvedValue(undefined);
  connectedAccountCountMock.mockResolvedValue(1);
  connectedAccountFindManyMock.mockResolvedValue([
    { id: ACCOUNT_ID, userId: USER_ID, platform: "INSTAGRAM", username: "ig_user" },
  ]);
  uploadBufferMock.mockResolvedValue(undefined);
  deleteStorageObjectMock.mockResolvedValue(undefined);
  videoCreateMock.mockResolvedValue({ id: "vid-1" });
  scheduledPostCreateMock.mockResolvedValue({ id: "post-1" });
  scheduledPostUpdateMock.mockResolvedValue({ id: "post-1" });
  postQueueAddMock.mockResolvedValue(undefined);
  enqueuePostReminderMock.mockResolvedValue(undefined);
  userFindUniqueMock.mockResolvedValue({
    plan: "PRO",
    trialEndsAt: null,
    stripeSubscriptionId: "sub_1",
    trialDecisionMade: true,
  });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(driveResponse(fakeMp4())));
});

describe("from-drive-batch caption setting", () => {
  it("uses the file name when the folder has no caption fields", async () => {
    campaignFindFirstMock.mockResolvedValue({
      id: "camp-1",
      userId: USER_ID,
      brandId: null,
      name: "C",
      requireApproval: false,
      approvalMode: null,
      brand: { orgType: "BRAND" },
      driveWatchFolder: null,
    });

    const res = await POST(makeRequest());
    expect(res.status).toBe(200);
    const data = scheduledPostCreateMock.mock.calls[0][0].data;
    expect(data.description).toBe("summer haul");
  });

  it("uses the folder custom caption when the per-file caption is empty", async () => {
    campaignFindFirstMock.mockResolvedValue({
      id: "camp-1",
      userId: USER_ID,
      brandId: null,
      name: "C",
      requireApproval: false,
      approvalMode: null,
      brand: { orgType: "BRAND" },
      driveWatchFolder: { captionMode: "custom", customCaption: "Link in bio" },
    });

    const res = await POST(makeRequest());
    expect(res.status).toBe(200);
    const data = scheduledPostCreateMock.mock.calls[0][0].data;
    expect(data.description).toBe("Link in bio");
  });

  it("does not post blank when custom mode is empty; falls back to file name", async () => {
    campaignFindFirstMock.mockResolvedValue({
      id: "camp-1",
      userId: USER_ID,
      brandId: null,
      name: "C",
      requireApproval: false,
      approvalMode: null,
      brand: { orgType: "BRAND" },
      driveWatchFolder: { captionMode: "custom", customCaption: "" },
    });

    const res = await POST(makeRequest());
    expect(res.status).toBe(200);
    const data = scheduledPostCreateMock.mock.calls[0][0].data;
    expect(data.description).toBe("summer haul");
    expect(data.description).not.toBe("");
  });

  it("keeps a typed per-file caption over the folder setting", async () => {
    campaignFindFirstMock.mockResolvedValue({
      id: "camp-1",
      userId: USER_ID,
      brandId: null,
      name: "C",
      requireApproval: false,
      approvalMode: null,
      brand: { orgType: "BRAND" },
      driveWatchFolder: { captionMode: "custom", customCaption: "Folder caption" },
    });

    const res = await POST(makeRequest({ description: "This video only" }));
    expect(res.status).toBe(200);
    const data = scheduledPostCreateMock.mock.calls[0][0].data;
    expect(data.description).toBe("This video only");
  });
});
