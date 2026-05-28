/**
 * Unit tests for cancelWarmupJobs (lib/queue.ts).
 *
 * Verifies that the helper removes both the `warmup-pre-<postId>-<accountId>`
 * and `warmup-post-<postId>-<accountId>` jobs from the warmup queue for every
 * provided account ID, and that it is silent when the job does not exist.
 */
import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";

// ─── Mock BullMQ and Redis before importing lib/queue ────────────────────────

// We mock the entire bullmq module so no real Redis connection is attempted.
vi.mock("bullmq", () => {
  // Must use a plain function (not arrow) so `new Queue(...)` works.
  function Queue() {
    // Each Queue instance gets its own getJob mock.
    // We override warmupQueue.getJob in beforeEach below.
  }
  Queue.prototype.getJob = vi.fn();
  return { Queue };
});

// Redis connection module — must resolve before lib/queue is imported.
vi.mock("@/lib/redis-connection", () => ({
  getRedisConnection: vi.fn().mockReturnValue({}),
}));

// lib/queue imports @/lib/inspiration/ask for the AskRetrievalContext type.
// Prevent that from resolving to a real file in the test environment.
vi.mock("@/lib/inspiration/ask", () => ({}));

// ─── Import under test ────────────────────────────────────────────────────────

// Dynamic import so the mocks above are in place first.
const { warmupQueue, cancelWarmupJobs } = await import("@/lib/queue");

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeRemovableMockJob() {
  return { remove: vi.fn().mockResolvedValue(undefined) };
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("cancelWarmupJobs", () => {
  let getJobMock: Mock;

  beforeEach(() => {
    // Reset the getJob mock between tests.
    getJobMock = warmupQueue.getJob as Mock;
    getJobMock.mockReset();
  });

  it("removes warmup-pre and warmup-post jobs for a single account", async () => {
    const preJob = makeRemovableMockJob();
    const postJob = makeRemovableMockJob();

    getJobMock.mockImplementation((jobId: string) => {
      if (jobId === "warmup-pre-post123-acc1") return Promise.resolve(preJob);
      if (jobId === "warmup-post-post123-acc1") return Promise.resolve(postJob);
      return Promise.resolve(null);
    });

    await cancelWarmupJobs("post123", ["acc1"]);

    expect(getJobMock).toHaveBeenCalledWith("warmup-pre-post123-acc1");
    expect(getJobMock).toHaveBeenCalledWith("warmup-post-post123-acc1");
    expect(preJob.remove).toHaveBeenCalledTimes(1);
    expect(postJob.remove).toHaveBeenCalledTimes(1);
  });

  it("removes warmup jobs for multiple accounts", async () => {
    const jobs: Record<string, ReturnType<typeof makeRemovableMockJob>> = {};
    for (const accountId of ["acc1", "acc2"]) {
      for (const suffix of ["pre", "post"]) {
        const key = `warmup-${suffix}-postABC-${accountId}`;
        jobs[key] = makeRemovableMockJob();
      }
    }

    getJobMock.mockImplementation((jobId: string) =>
      Promise.resolve(jobs[jobId] ?? null),
    );

    await cancelWarmupJobs("postABC", ["acc1", "acc2"]);

    // All four jobs should have been looked up and removed.
    expect(getJobMock).toHaveBeenCalledTimes(4);
    for (const job of Object.values(jobs)) {
      expect(job.remove).toHaveBeenCalledTimes(1);
    }
  });

  it("is a no-op when getJob returns null (job not found)", async () => {
    getJobMock.mockResolvedValue(null);

    // Should not throw.
    await expect(
      cancelWarmupJobs("postXYZ", ["acc1"]),
    ).resolves.toBeUndefined();

    expect(getJobMock).toHaveBeenCalledWith("warmup-pre-postXYZ-acc1");
    expect(getJobMock).toHaveBeenCalledWith("warmup-post-postXYZ-acc1");
  });

  it("swallows errors from getJob (e.g. Redis connection failure)", async () => {
    getJobMock.mockRejectedValue(new Error("connection refused"));

    // Should not throw.
    await expect(
      cancelWarmupJobs("postERR", ["acc1"]),
    ).resolves.toBeUndefined();
  });

  it("is a no-op for an empty accountIds array", async () => {
    await cancelWarmupJobs("postEMPTY", []);

    expect(getJobMock).not.toHaveBeenCalled();
  });

  it("constructs job IDs with the correct format", async () => {
    getJobMock.mockResolvedValue(null);

    await cancelWarmupJobs("my-post-id", ["my-account-id"]);

    expect(getJobMock).toHaveBeenCalledWith("warmup-pre-my-post-id-my-account-id");
    expect(getJobMock).toHaveBeenCalledWith("warmup-post-my-post-id-my-account-id");
  });
});
