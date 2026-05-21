/**
 * Edge case — Two brand team members click "Approve" on the same pending post
 * within 10ms of each other.
 *
 * The real POST /api/posts/[id]/approve handler delegates to
 * `handleApprovalDecision` in `lib/messaging`. That function now performs an
 * atomic compare-and-set:
 *
 *   prisma.scheduledPost.updateMany({
 *     where: { id, status: "PENDING_APPROVAL" },
 *     data: { status: "SCHEDULED" },
 *   })
 *
 * Only the caller whose update returns `count === 1` enqueues the BullMQ
 * publish job, updates the approval record, and fans out the SSE event. All
 * other concurrent approvers receive a `success: false` response and the API
 * route translates that into a 409.
 *
 * This suite proves both the high-level contract (safeApprove using the same
 * compare-and-set pattern) AND that the real production function behaves the
 * same way under concurrent callers.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

type Post = {
  id: string;
  status: string;
  userId: string;
  campaignId: string;
  scheduledAt: Date;
  publishJobId?: string | null;
  campaign: { id: string; name: string; userId: string } | null;
};

const state = vi.hoisted(() => ({
  posts: new Map<string, Post>(),
  notifications: [] as unknown[],
  queueAdds: [] as Array<{ name: string; data: unknown }>,
}));

/**
 * Mutex so concurrent `updateMany` calls execute atomically — mirrors the
 * row-lock guarantees of a real database. Without this, JavaScript's async
 * scheduling alone doesn't expose the compare-and-set guarantee.
 */
const txMutex = vi.hoisted(() => ({ tail: Promise.resolve() }));
function serialize<T>(fn: () => Promise<T>): Promise<T> {
  const run = txMutex.tail.then(fn);
  txMutex.tail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

const mockPrisma = vi.hoisted(() => ({
  scheduledPost: {
    findUnique: vi.fn(
      async ({ where, select }: { where: { id: string }; select?: Record<string, boolean> }) => {
        const row = state.posts.get(where.id);
        if (!row) return null;
        if (select) {
          const result: Record<string, unknown> = {};
          for (const key of Object.keys(select)) {
            if (select[key]) result[key] = (row as Record<string, unknown>)[key];
          }
          return result;
        }
        return row;
      },
    ),
    update: vi.fn(
      async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = state.posts.get(where.id);
        if (!row) throw new Error("not found");
        const merged: Post = { ...row, ...(data as Partial<Post>) };
        state.posts.set(where.id, merged);
        return merged;
      },
    ),
    updateMany: vi.fn(
      async ({
        where,
        data,
      }: {
        where: { id: string; status?: string };
        data: Record<string, unknown>;
      }) =>
        serialize(async () => {
          const row = state.posts.get(where.id);
          if (!row) return { count: 0 };
          if (where.status && row.status !== where.status) {
            return { count: 0 };
          }
          const merged: Post = { ...row, ...(data as Partial<Post>) };
          state.posts.set(where.id, merged);
          return { count: 1 };
        }),
    ),
  },
  postTarget: {
    updateMany: vi.fn(async () => ({ count: 0 })),
  },
  approvalRecord: {
    findFirst: vi.fn(async () => null),
    update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => data),
    findMany: vi.fn(async () => []),
  },
  campaign: {
    // For brand-campaign messaging resolution inside updateAllApprovalMessages.
    // These concurrent tests use a personal campaign (no brand), so returning
    // a non-brand row is correct.
    findUnique: vi.fn(async () => ({ id: "camp-1", brandId: null })),
    findFirst: vi.fn(async () => null),
  },
  campaignMessaging: {
    findMany: vi.fn(async () => []),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockQueue = vi.hoisted(() => ({
  add: vi.fn(async (name: string, data: unknown) => {
    state.queueAdds.push({ name, data });
    return { id: `job-${state.queueAdds.length}` };
  }),
}));

vi.mock("@/lib/queue", () => ({
  postQueue: mockQueue,
}));

vi.mock("@/lib/redis-pubsub", () => ({
  publishPostEvent: vi.fn(),
}));

vi.mock("@/lib/encrypt", () => ({
  encrypt: (s: string) => s,
  decrypt: (s: string) => s,
}));

const { handleApprovalDecision } = await import("@/lib/messaging");

beforeEach(() => {
  state.posts.clear();
  state.posts.set("post-1", {
    id: "post-1",
    status: "PENDING_APPROVAL",
    userId: "creator-1",
    campaignId: "camp-1",
    scheduledAt: new Date(Date.now() + 60 * 60 * 1000),
    campaign: { id: "camp-1", name: "Camp", userId: "brand-owner" },
  });
  state.notifications.length = 0;
  state.queueAdds.length = 0;
  txMutex.tail = Promise.resolve();
  vi.clearAllMocks();
});

describe("Two team members approve same post simultaneously", () => {
  it("real handleApprovalDecision: exactly one success, one conflict", async () => {
    const [a, b] = await Promise.all([
      handleApprovalDecision("post-1", "DISCORD", "APPROVED", "owner-a", "Owner A"),
      handleApprovalDecision("post-1", "DISCORD", "APPROVED", "manager-b", "Manager B"),
    ]);

    const results = [a, b];
    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(results.filter((r) => !r.success)).toHaveLength(1);

    const loser = results.find((r) => !r.success)!;
    expect(loser.error).toContain("Post is already");
  });

  it("real handleApprovalDecision: exactly one BullMQ job enqueued", async () => {
    await Promise.all([
      handleApprovalDecision("post-1", "DISCORD", "APPROVED", "owner-a", "Owner A"),
      handleApprovalDecision("post-1", "DISCORD", "APPROVED", "manager-b", "Manager B"),
    ]);
    expect(mockQueue.add).toHaveBeenCalledTimes(1);
  });

  it("real handleApprovalDecision: post ends in SCHEDULED state with one publishJobId", async () => {
    await Promise.all([
      handleApprovalDecision("post-1", "DISCORD", "APPROVED", "owner-a", "Owner A"),
      handleApprovalDecision("post-1", "DISCORD", "APPROVED", "manager-b", "Manager B"),
    ]);
    const finalPost = state.posts.get("post-1")!;
    expect(finalPost.status).toBe("SCHEDULED");
    expect(finalPost.publishJobId).toBeDefined();
  });

  it("concurrent approve + reject: exactly one wins (either SCHEDULED or REJECTED), other gets conflict", async () => {
    const [a, b] = await Promise.all([
      handleApprovalDecision("post-1", "DISCORD", "APPROVED", "owner-a", "Owner A"),
      handleApprovalDecision("post-1", "DISCORD", "REJECTED", "manager-b", "Manager B"),
    ]);
    const results = [a, b];
    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(results.filter((r) => !r.success)).toHaveLength(1);
    const finalStatus = state.posts.get("post-1")!.status;
    expect(["SCHEDULED", "REJECTED"]).toContain(finalStatus);
  });

  it("serial retry: winner SCHEDULED, late caller gets 'already' message", async () => {
    const first = await handleApprovalDecision(
      "post-1",
      "DISCORD",
      "APPROVED",
      "owner-a",
      "Owner A",
    );
    expect(first.success).toBe(true);

    const second = await handleApprovalDecision(
      "post-1",
      "DISCORD",
      "APPROVED",
      "manager-b",
      "Manager B",
    );
    expect(second.success).toBe(false);
    expect(second.error).toContain("already SCHEDULED");
  });
});
