/**
 * Integration flow: handleApprovalDecision — the shared approve/reject core.
 *
 * Covers test-matrix INT-4 (approve releases + enqueues), INT-5 (reject records),
 * EDGE-7/8 (double-approve / approve-then-reject races — atomic claim),
 * EDGE-15 (decide an already-finalized post), and STR-1 (N concurrent approvers
 * ⇒ exactly one enqueue). The atomic claim is the crux of the concurrency
 * safety: updateMany(where status=PENDING_APPROVAL) returns count===1 for
 * exactly one writer, who alone enqueues / fans out.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── In-memory prisma with updateMany compare-and-set semantics ──────────────
const store = vi.hoisted(() => ({
  posts: new Map<string, any>(),
  targets: [] as any[],
  approvalRecords: [] as any[],
  campaigns: new Map<string, any>(),
  videos: new Map<string, any>(),
  seq: 0,
}));

const queueAdd = vi.hoisted(() => vi.fn(async (..._a: any[]) => {}));
const publishEvent = vi.hoisted(() => vi.fn((..._a: any[]) => {}));

vi.mock("@/lib/prisma", () => {
  const genId = () => `id-${++store.seq}`;
  const matchWhere = (row: any, where: any): boolean =>
    Object.entries(where ?? {}).every(([k, v]: [string, any]) => {
      if (k === "scheduledPost") {
        const parent = store.posts.get(row.scheduledPostId);
        return !!parent && matchWhere(parent, v);
      }
      if (k === "plannedEditRequests") {
        if (!v.none?.status?.in) throw new Error("Unmodelled edit request predicate");
        return !(row.plannedEditRequests ?? []).some((r: any) => v.none.status.in.includes(r.status));
      }
      if (k === "batchEditRequest") {
        if (!v.isNot?.status?.in) throw new Error("Unmodelled batch edit request predicate");
        return !row.batchEditRequest || !v.isNot.status.in.includes(row.batchEditRequest.status);
      }
      return row[k] === v;
    });
  const prisma = {
    user: { findUnique: vi.fn(async () => null) },
    scheduledPost: {
      findUnique: vi.fn(async ({ where }: any) => {
        const p = store.posts.get(where.id);
        return p ? { ...p } : null;
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        // Atomic compare-and-set: only update rows matching ALL of `where`.
        let count = 0;
        for (const p of store.posts.values()) {
          if (matchWhere(p, where)) {
            Object.assign(p, data);
            count++;
          }
        }
        return { count };
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const p = store.posts.get(where.id);
        if (!p) throw new Error("not found");
        Object.assign(p, data);
        return { ...p };
      }),
    },
    postTarget: {
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const t of store.targets) {
          if (matchWhere(t, where)) {
            Object.assign(t, data);
            count++;
          }
        }
        return { count };
      }),
    },
    approvalRecord: {
      findFirst: vi.fn(async ({ where }: any) =>
        store.approvalRecords.find((r) => matchWhere(r, where)) ?? null,
      ),
      findMany: vi.fn(async ({ where }: any) =>
        store.approvalRecords.filter((r) => matchWhere(r, where)),
      ),
      create: vi.fn(async ({ data }: any) => {
        const rec = { id: genId(), status: "PENDING", ...data };
        store.approvalRecords.push(rec);
        return rec;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const rec = store.approvalRecords.find((r) => r.id === where.id);
        if (rec) Object.assign(rec, data);
        return rec;
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const r of store.approvalRecords) {
          if (matchWhere(r, where)) {
            Object.assign(r, data);
            count++;
          }
        }
        return { count };
      }),
    },
    campaign: {
      findUnique: vi.fn(async ({ where }: any) =>
        store.campaigns.get(where.id) ?? null,
      ),
      findFirst: vi.fn(async ({ where }: any) => {
        for (const c of store.campaigns.values()) {
          if (matchWhere(c, where)) return c;
        }
        return null;
      }),
    },
    video: {
      findUnique: vi.fn(async ({ where }: any) =>
        store.videos.get(where.id) ?? null,
      ),
    },
    creatorApprovalChannel: {
      findUnique: vi.fn(async () => null),
    },
    campaignMessaging: {
      findMany: vi.fn(async () => []),
    },
  };
  return { prisma };
});

vi.mock("@/lib/queue", () => ({
  postQueue: { add: (...a: unknown[]) => queueAdd(...a) },
}));
vi.mock("@/lib/redis-pubsub", () => ({
  publishPostEvent: (...a: unknown[]) => publishEvent(...a),
}));
vi.mock("@/lib/encrypt", () => ({ decrypt: (s: string) => s }));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: async () => "https://signed.example/v.mp4",
}));

import { handleApprovalDecision } from "@/lib/messaging";

function seedHeldPost(id: string, scheduledAt: Date) {
  store.posts.set(id, {
    id,
    userId: "creator-1",
    status: "PENDING_APPROVAL",
    publishTransport: null,
    scheduledAt,
    campaignId: "camp-1", videoId: "final-video",
    publishJobId: null,
    creativePhase: "FEEDBACK", editedVideoId: null,
    editClaimDueAt: null, editDeliveryDueAt: null, plannedEditRequests: [], batchEditRequest: null,
  });
  store.targets.push(
    { id: `${id}-t1`, scheduledPostId: id, status: "PENDING_APPROVAL" },
    { id: `${id}-t2`, scheduledPostId: id, status: "PENDING_APPROVAL" },
  );
}

beforeEach(() => {
  store.posts.clear();
  store.targets.length = 0;
  store.approvalRecords.length = 0;
  store.campaigns.clear();
  store.videos.clear();
  store.seq = 0;
  queueAdd.mockClear();
  publishEvent.mockClear();
});

describe("handleApprovalDecision — INT-4 approve releases + enqueues", () => {
  it("PENDING_APPROVAL → SCHEDULED, mints publishJobId, enqueues exactly once, flips targets, SSE", async () => {
    const future = new Date(Date.now() + 60 * 60 * 1000);
    seedHeldPost("post-1", future);

    const res = await handleApprovalDecision(
      "post-1",
      "DISCORD",
      "APPROVED",
      "u-brand",
      "Acme",
    );

    expect(res.success).toBe(true);
    const post = store.posts.get("post-1");
    expect(post.status).toBe("SCHEDULED");
    expect(post.publishJobId).toMatch(/^post-post-1-\d+$/);
    expect(queueAdd).toHaveBeenCalledTimes(1);
    expect(store.targets.every((t) => t.status === "SCHEDULED")).toBe(true);
    expect(publishEvent).toHaveBeenCalledWith("post-1", { status: "SCHEDULED" });
  });

  it("EDGE-10: approve AFTER scheduled time uses a 5-min buffer (positive delay), not negative", async () => {
    const past = new Date(Date.now() - 30 * 60 * 1000);
    seedHeldPost("post-late", past);

    await handleApprovalDecision("post-late", "DISCORD", "APPROVED", "u", "Acme");

    expect(queueAdd).toHaveBeenCalledTimes(1);
    const opts = (queueAdd.mock.calls[0] as any[])[2] as { delay: number };
    expect(opts.delay).toBe(5 * 60 * 1000);
    // scheduledAt was bumped forward.
    expect(store.posts.get("post-late").scheduledAt.getTime()).toBeGreaterThan(
      Date.now(),
    );
  });
});

describe("handleApprovalDecision — F3 enqueue failure is retryable (not stuck)", () => {
  it("a thrown postQueue.add resets the post to PENDING_APPROVAL + clears publishJobId, returns failure", async () => {
    seedHeldPost("post-enqfail", new Date(Date.now() + 60_000));
    // The enqueue fails (e.g. Redis is down) AFTER the atomic claim already
    // flipped the row to SCHEDULED + minted a publishJobId.
    queueAdd.mockImplementationOnce(async () => {
      throw new Error("redis unavailable");
    });

    const res = await handleApprovalDecision(
      "post-enqfail",
      "DISCORD",
      "APPROVED",
      "u",
      "Acme",
    );

    // Decision reports failure (caller surfaces an error / 4xx).
    expect(res.success).toBe(false);
    // The post is rolled back to PENDING_APPROVAL with NO orphan publishJobId,
    // so a second approve can re-claim it — it is NOT stuck at SCHEDULED.
    const post = store.posts.get("post-enqfail");
    expect(post.status).toBe("PENDING_APPROVAL");
    expect(post.publishJobId).toBeNull();
    // Targets were never flipped to SCHEDULED, and no SSE "SCHEDULED" fan-out.
    expect(store.targets.every((t) => t.status === "PENDING_APPROVAL")).toBe(true);
    expect(publishEvent).not.toHaveBeenCalledWith("post-enqfail", {
      status: "SCHEDULED",
    });
  });

  it("RETRY after an enqueue failure succeeds (post was left re-approvable)", async () => {
    seedHeldPost("post-retry", new Date(Date.now() + 60_000));
    queueAdd.mockImplementationOnce(async () => {
      throw new Error("redis unavailable");
    });

    const first = await handleApprovalDecision(
      "post-retry",
      "DISCORD",
      "APPROVED",
      "u",
      "Acme",
    );
    expect(first.success).toBe(false);
    expect(store.posts.get("post-retry").status).toBe("PENDING_APPROVAL");

    // Redis recovered — the brand retries approve. This time it succeeds.
    const second = await handleApprovalDecision(
      "post-retry",
      "DISCORD",
      "APPROVED",
      "u",
      "Acme",
    );
    expect(second.success).toBe(true);
    const post = store.posts.get("post-retry");
    expect(post.status).toBe("SCHEDULED");
    expect(post.publishJobId).toMatch(/^post-post-retry-\d+$/);
    // Exactly one successful enqueue across both attempts.
    expect(queueAdd).toHaveBeenCalledTimes(2); // 1 throwing + 1 succeeding
    expect(store.targets.every((t) => t.status === "SCHEDULED")).toBe(true);
  });
});

describe("handleApprovalDecision — INT-5 reject records", () => {
  it("PENDING_APPROVAL → REJECTED, flips targets, SSE, no enqueue", async () => {
    seedHeldPost("post-2", new Date(Date.now() + 60_000));

    const res = await handleApprovalDecision(
      "post-2",
      "DISCORD",
      "REJECTED",
      "u",
      "Acme",
    );

    expect(res.success).toBe(true);
    expect(store.posts.get("post-2").status).toBe("REJECTED");
    expect(store.targets.every((t) => t.status === "REJECTED")).toBe(true);
    expect(queueAdd).not.toHaveBeenCalled();
    expect(publishEvent).toHaveBeenCalledWith("post-2", { status: "REJECTED" });
  });
});

describe("handleApprovalDecision — on-site decision stamps ALL pending records", () => {
  it("on-site approve (platform=null) stamps a SLACK pending record — no orphan PENDING", async () => {
    seedHeldPost("post-slack", new Date(Date.now() + 60_000));
    // The post was routed for approval to a SLACK channel only — so the only
    // pending ApprovalRecord is platform SLACK. The on-site approve must still
    // stamp it (the route used to hardcode DISCORD, stranding this record).
    store.approvalRecords.push({
      id: "rec-slack",
      scheduledPostId: "post-slack",
      platform: "SLACK",
      status: "PENDING",
      messageId: "ts-1",
      channelId: "C1",
    });

    const res = await handleApprovalDecision(
      "post-slack",
      null, // ON-SITE: no single platform
      "APPROVED",
      "brand-1",
      "Acme",
    );

    expect(res.success).toBe(true);
    const rec = store.approvalRecords.find((r) => r.id === "rec-slack");
    expect(rec.status).toBe("APPROVED");
    expect(rec.decidedBy).toBe("brand-1");
    expect(rec.decidedByName).toBe("Acme");
    expect(rec.decidedAt).toBeInstanceOf(Date);
    // No pending ApprovalRecord remains for the post.
    expect(
      store.approvalRecords.filter(
        (r) => r.scheduledPostId === "post-slack" && r.status === "PENDING",
      ),
    ).toHaveLength(0);
  });

  it("on-site reject (platform=null) stamps BOTH a DISCORD and a SLACK pending record", async () => {
    seedHeldPost("post-both", new Date(Date.now() + 60_000));
    store.approvalRecords.push(
      {
        id: "rec-d",
        scheduledPostId: "post-both",
        platform: "DISCORD",
        status: "PENDING",
        messageId: "m-d",
        channelId: "Cd",
      },
      {
        id: "rec-s",
        scheduledPostId: "post-both",
        platform: "SLACK",
        status: "PENDING",
        messageId: "m-s",
        channelId: "Cs",
      },
    );

    const res = await handleApprovalDecision(
      "post-both",
      null,
      "REJECTED",
      "brand-1",
      "Acme",
    );

    expect(res.success).toBe(true);
    expect(store.approvalRecords.find((r) => r.id === "rec-d").status).toBe(
      "REJECTED",
    );
    expect(store.approvalRecords.find((r) => r.id === "rec-s").status).toBe(
      "REJECTED",
    );
    expect(
      store.approvalRecords.filter(
        (r) => r.scheduledPostId === "post-both" && r.status === "PENDING",
      ),
    ).toHaveLength(0);
  });

  it("a platform-scoped decision (DISCORD) stamps ONLY the DISCORD record, leaving SLACK pending", async () => {
    seedHeldPost("post-scoped", new Date(Date.now() + 60_000));
    store.approvalRecords.push(
      {
        id: "rec-d2",
        scheduledPostId: "post-scoped",
        platform: "DISCORD",
        status: "PENDING",
        messageId: "m-d2",
        channelId: "Cd2",
      },
      {
        id: "rec-s2",
        scheduledPostId: "post-scoped",
        platform: "SLACK",
        status: "PENDING",
        messageId: "m-s2",
        channelId: "Cs2",
      },
    );

    // A platform webhook (DISCORD) stamps only its own record; the SLACK one is
    // left for SLACK's own surface. Preserves per-platform webhook semantics.
    await handleApprovalDecision(
      "post-scoped",
      "DISCORD",
      "APPROVED",
      "u-discord",
      "Disc",
    );

    expect(store.approvalRecords.find((r) => r.id === "rec-d2").status).toBe(
      "APPROVED",
    );
    expect(store.approvalRecords.find((r) => r.id === "rec-s2").status).toBe(
      "PENDING",
    );
  });
});

describe("handleApprovalDecision — EDGE-15 already-finalized", () => {
  it("returns failure for a post that's not PENDING_APPROVAL", async () => {
    store.posts.set("post-pub", {
      id: "post-pub",
      userId: "c",
      status: "PUBLISHED",
      publishTransport: null,
      scheduledAt: new Date(),
      campaignId: "camp-1", videoId: "final-video",
    });
    const res = await handleApprovalDecision(
      "post-pub",
      "DISCORD",
      "APPROVED",
      "u",
      "Acme",
    );
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/already PUBLISHED/);
    expect(queueAdd).not.toHaveBeenCalled();
  });

  it("returns failure for a missing post", async () => {
    const res = await handleApprovalDecision(
      "nope",
      "DISCORD",
      "APPROVED",
      "u",
      "Acme",
    );
    expect(res.success).toBe(false);
  });
});

describe("handleApprovalDecision — EDGE-7/8/STR-1 atomic claim concurrency", () => {
  it("EDGE-7: two concurrent approvers ⇒ exactly one success + one enqueue", async () => {
    seedHeldPost("post-race", new Date(Date.now() + 60_000));

    const [a, b] = await Promise.all([
      handleApprovalDecision("post-race", "DISCORD", "APPROVED", "u1", "One"),
      handleApprovalDecision("post-race", "SLACK", "APPROVED", "u2", "Two"),
    ]);

    const successes = [a, b].filter((r) => r.success).length;
    expect(successes).toBe(1);
    expect(queueAdd).toHaveBeenCalledTimes(1);
    expect(store.posts.get("post-race").status).toBe("SCHEDULED");
  });

  it("EDGE-8: approve + reject in the same tick ⇒ one wins, status reflects the winner only", async () => {
    seedHeldPost("post-ar", new Date(Date.now() + 60_000));

    const [approve, reject] = await Promise.all([
      handleApprovalDecision("post-ar", "DISCORD", "APPROVED", "u1", "One"),
      handleApprovalDecision("post-ar", "DISCORD", "REJECTED", "u2", "Two"),
    ]);

    const successes = [approve, reject].filter((r) => r.success).length;
    expect(successes).toBe(1);
    const status = store.posts.get("post-ar").status;
    expect(["SCHEDULED", "REJECTED"]).toContain(status);
    // If approve won, exactly one enqueue; if reject won, none.
    expect(queueAdd.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it("STR-1: N concurrent approvers ⇒ exactly one enqueue, N-1 conflicts", async () => {
    seedHeldPost("post-n", new Date(Date.now() + 60_000));
    const N = 8;

    const results = await Promise.all(
      Array.from({ length: N }, (_, i) =>
        handleApprovalDecision("post-n", "DISCORD", "APPROVED", `u${i}`, `U${i}`),
      ),
    );

    const successes = results.filter((r) => r.success).length;
    expect(successes).toBe(1);
    expect(results.filter((r) => !r.success).length).toBe(N - 1);
    expect(queueAdd).toHaveBeenCalledTimes(1);
  });
});
