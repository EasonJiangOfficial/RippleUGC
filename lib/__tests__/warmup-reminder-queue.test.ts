import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ add: vi.fn(), findUnique: vi.fn() }));
vi.mock("bullmq", () => ({ Queue: class { add = mocks.add; } }));
vi.mock("@/lib/redis-connection", () => ({ getRedisConnection: () => ({}), getQueuePrefix: () => "qa" }));
vi.mock("@/lib/prisma", () => ({ prisma: { scheduledPost: { findUnique: mocks.findUnique } } }));
import { enqueuePostReminder } from "../queue";
const native = { status: "SCHEDULED", premiumRail: false, publishTransport: null, publishHandoff: null, userId: "u", campaignId: "c", targets: [{ connectedAccount: { platform: "INSTAGRAM", username: "native", provider: "POST_FOR_ME", userId: "u", campaignId: "c", disconnectedAt: null } }] };
beforeEach(() => vi.clearAllMocks());
describe("enqueue warmup reminder", () => {
  it.each([null, { ...native, premiumRail: true }, { ...native, publishTransport: "SWELLO" }])("does not enqueue ineligible persisted posts", async post => {
    mocks.findUnique.mockResolvedValueOnce(post);
    await enqueuePostReminder("p", new Date(3_600_000), 0);
    expect(mocks.add).not.toHaveBeenCalled();
  });
  it("retains native scheduling and idempotent job ID", async () => {
    mocks.findUnique.mockResolvedValueOnce(native);
    await enqueuePostReminder("p", new Date(3_600_000), 0);
    expect(mocks.add).toHaveBeenCalledWith("post-reminder", { scheduledPostId: "p" }, expect.objectContaining({ delay: expect.any(Number), jobId: expect.any(String) }));
  });
  it("keeps the too-late no-op without a DB read", async () => {
    await enqueuePostReminder("p", new Date(0), 0);
    expect(mocks.findUnique).not.toHaveBeenCalled();
    expect(mocks.add).not.toHaveBeenCalled();
  });
});
