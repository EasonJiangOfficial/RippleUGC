import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createHash } from "node:crypto";
import { canonicalSwelloRequest } from "@/lib/swello/operation-journal";

const mocks = vi.hoisted(() => ({ post: vi.fn(), operations: vi.fn() }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn(async () => ({ actingUserId: "owner", error: null })) }));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn(async () => ({ userId: "owner", error: null })) }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: vi.fn(), getJob: vi.fn() }, engagementQueue: { getJob: vi.fn() }, cancelWarmupJobs: vi.fn(), cancelPostReminderJob: vi.fn(), enqueuePostReminder: vi.fn() }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn(), deleteStorageObject: vi.fn(), getPublicUrl: vi.fn() }));
vi.mock("@/lib/plan", () => ({ canCreatePost: vi.fn() }));
vi.mock("@/lib/approval/gate", () => ({ postNeedsApproval: vi.fn(() => false) }));
vi.mock("@/lib/messaging", () => ({ notifyApprovalRequest: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: {
  scheduledPost: { findFirst: mocks.post }, swelloOperation: { findMany: mocks.operations },
  platformPost: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null) },
  unifiedVideo: { findFirst: vi.fn(async () => null) },
} }));
import { GET } from "@/app/api/posts/[id]/route";

const hash = (value: unknown) => createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");
beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllEnvs());

it.each([["UNKNOWN", "valid"], ["CONFIRMATION_REQUIRED", "valid"], ["REFUSED", "valid"], ["CONFIRMATION_REQUIRED", "extra"], ["CONFIRMATION_REQUIRED", "stale"], ["CONFIRMATION_REQUIRED", "eligible"]])("GET reload preserves %s/%s without private journal fields", async (state, evidenceCase) => {
  if (evidenceCase === "eligible") { vi.stubEnv("SWELLO_API_KEY", "synthetic"); vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true"); }
  const target = { id: "target", scheduledPostId: "post", status: "SCHEDULED", publishedAt: null, providerPostId: null, platformPostId: null, connectedAccountId: "account", connectedAccount: { id: "account", platform: "INSTAGRAM", username: "creator" } };
  const source = { kind: "ripple-swello-source-v2", userId: "owner", campaignId: "campaign", scheduledPostId: "post", video: { id: "video" }, targets: [{ targetId: "target", connectedAccountId: "account", accountMappingId: "mapping", remoteAccountId: 287, platform: "INSTAGRAM" }] };
  const operation = {
    id: "private-operation", state, revision: 1, requestHash: hash({}), remoteAccountId: 287, remotePostId: null, scheduledPostId: "post", remoteScheduledFor: null, remoteStatus: null, remoteUrl: null, remotePostedAt: null, remoteObservedAt: null,
    refusalCode: "private-warning", requestBody: { private: "private-body" },
    attemptToken: "private-attempt", version: 2,
    confirmationAttempt: null,
    confirmationWarningEvidence: { codes: ["duplicate_video"], attemptToken: "private-attempt", requestHash: hash({}), version: evidenceCase === "stale" ? 1 : 2, ...(evidenceCase === "extra" ? { message: "private-provider-message" } : {}) },
    authorizationSnapshot: { kind: "ripple-swello-authorized-v1", groupId: "625a5a9e-3905-4a94-9e6b-fcabcfaa3ea1", revision: 1, source, sourceHash: hash(source), expectedOperationCount: 1, operationIds: ["private-operation"], operationHashes: { "private-operation": hash({}) }, media: { issuedAt: "2026-09-07T12:00:00.000Z", expiresAt: "2026-09-07T13:00:00.000Z", sourceHash: hash(source.video) }, credit: { accountId: "credit", required: 0.5, charged: 0.5, refunded: 0 } },
    accountMapping: { id: "mapping", platform: "INSTAGRAM", remoteAccountId: 287, connectedAccountId: "account", connectedAccount: { platform: "INSTAGRAM", provider: "PARTNER", providerAccountId: "287", platformUserId: "partner:swello:287", scheduledPosts: [target] } },
  };
  mocks.post.mockImplementation(async ({ where }) => where.userId === "owner" ? { id: "post", userId: "owner", campaignId: "campaign", publishTransport: "SWELLO", status: "SCHEDULED", description: "Caption", scheduledAt: new Date(), createdAt: new Date(), video: null, campaign: null, targets: [target], logs: [], engagementSessions: [], approvalRecords: [] } : null);
  mocks.operations.mockImplementation(async ({ where }) => where.action === "SCHEDULE" && where.state.in.includes(state) ? [operation] : []);
  const response = await GET(new NextRequest("http://localhost/api/posts/post"), { params: Promise.resolve({ id: "post" }) });
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.targets[0]).toMatchObject({ submissionStatus: state === "UNKNOWN" ? "UNCONFIRMED" : state, remoteScheduledFor: null, providerStatus: null });
  expect(body.targets[0].confirmationWarningCodes).toEqual(state === "CONFIRMATION_REQUIRED" && ["valid", "eligible"].includes(evidenceCase) ? ["duplicate_video"] : null);
  expect(body.targets[0].confirmationAction).toEqual(evidenceCase === "eligible" ? { operationId: "private-operation", expectedVersion: 2 } : null);
  expect(JSON.stringify(body)).not.toMatch(/private-warning|private-body|authorizationSnapshot|operationHashes|private-attempt|confirmationWarningEvidence|requestHash|private-provider-message/);
  if (evidenceCase !== "eligible") expect(JSON.stringify(body)).not.toContain("private-operation");
  expect(mocks.operations.mock.calls[0][0].where.OR[0]).toMatchObject({ scheduledPostId: "post", scheduledPost: { userId: "owner", campaignId: "campaign" }, accountMapping: { connectedAccountId: { in: ["account"] } } });
});
