/**
 * Channel-binding tests for handleApprovalDecision (Codex defense-in-depth).
 *
 * The webhook signature is already verified upstream. THIS suite proves the
 * orthogonal guarantee: a legitimately-signed interaction can only act on a post
 * whose approval was routed to the SAME channel the interaction came from.
 *
 *   - MATCH  (interaction channel === ApprovalRecord.channelId) ⇒ decision applied.
 *   - MISMATCH (signed-but-wrong-channel / wrong-workspace)     ⇒ refused: no
 *     status change, no enqueue, no publish, record stays PENDING.
 *
 * Covers both DISCORD and SLACK, and confirms back-compat: a call with NO origin
 * (on-site, or the legacy 5-arg form) is NOT channel-bound and behaves as before.
 *
 * Uses the same in-memory prisma (updateMany compare-and-set) as the decision
 * flow test so the atomic-claim / enqueue / SSE side effects are real.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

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
    Object.entries(where ?? {}).every(([k, v]) => {
      if (k === "scheduledPost") {
        const parent = store.posts.get(row.scheduledPostId);
        return Boolean(parent) && matchWhere(parent, v);
      }
      if (k === "plannedEditRequests") {
        const statuses = (v as any).none.status.in;
        return !(row.plannedEditRequests ?? []).some((request: any) => statuses.includes(request.status));
      }
      if (k === "batchEditRequest") {
        const statuses = (v as any).isNot.status.in;
        return !row.batchEditRequest || !statuses.includes(row.batchEditRequest.status);
      }
      return row[k] === v;
    });
  const prisma = {
    user: { findUnique: vi.fn(async () => ({ plan: "LITE", trialDecisionMade: true })) },
    scheduledPost: {
      findUnique: vi.fn(async ({ where }: any) => {
        const p = store.posts.get(where.id);
        return p ? { ...p } : null;
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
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
    creatorApprovalChannel: { findUnique: vi.fn(async () => null) },
    campaignMessaging: { findMany: vi.fn(async () => []) },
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
    publishTransport: null,
    id,
    userId: "creator-1",
    status: "PENDING_APPROVAL",
    videoId: "finished-video",
    scheduledAt,
    campaignId: "camp-1",
    publishJobId: null,
  });
  store.targets.push(
    { id: `${id}-t1`, scheduledPostId: id, status: "PENDING_APPROVAL" },
    { id: `${id}-t2`, scheduledPostId: id, status: "PENDING_APPROVAL" },
  );
}

function seedRecord(
  postId: string,
  platform: "DISCORD" | "SLACK",
  channelId: string,
) {
  store.approvalRecords.push({
    id: `rec-${platform}-${channelId}`,
    scheduledPostId: postId,
    platform,
    status: "PENDING",
    messageId: `msg-${channelId}`,
    channelId,
  });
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

describe("channel binding — DISCORD", () => {
  it("MATCH: interaction channel === the record's channel ⇒ approve is applied", async () => {
    seedHeldPost("post-d", new Date(Date.now() + 60_000));
    seedRecord("post-d", "DISCORD", "creator-A-channel");

    const res = await handleApprovalDecision(
      "post-d",
      "DISCORD",
      "APPROVED",
      "u-brand",
      "Acme",
      { channelId: "creator-A-channel", guildId: "guild-1" },
    );

    expect(res.success).toBe(true);
    expect(store.posts.get("post-d").status).toBe("SCHEDULED");
    expect(queueAdd).toHaveBeenCalledTimes(1);
    // The matching record is stamped decided.
    expect(
      store.approvalRecords.find((r) => r.id === "rec-DISCORD-creator-A-channel")
        .status,
    ).toBe("APPROVED");
  });

  it("MISMATCH: signed-but-WRONG-channel ⇒ refused (no status change, no publish, record stays PENDING)", async () => {
    seedHeldPost("post-d2", new Date(Date.now() + 60_000));
    // Approval was sent to creator A's channel...
    seedRecord("post-d2", "DISCORD", "creator-A-channel");

    // ...but a (legitimately-signed) interaction arrives from a DIFFERENT
    // channel (e.g. another creator's channel, or a forwarded message).
    const res = await handleApprovalDecision(
      "post-d2",
      "DISCORD",
      "APPROVED",
      "attacker-or-wrong-channel",
      "Mallory",
      { channelId: "creator-B-channel", guildId: "guild-1" },
    );

    expect(res.success).toBe(false);
    expect(res.error).toMatch(/channel mismatch/i);
    // Post never moved off PENDING_APPROVAL.
    expect(store.posts.get("post-d2").status).toBe("PENDING_APPROVAL");
    // Nothing enqueued, nothing published.
    expect(queueAdd).not.toHaveBeenCalled();
    expect(publishEvent).not.toHaveBeenCalled();
    // Targets untouched.
    expect(store.targets.every((t) => t.status === "PENDING_APPROVAL")).toBe(true);
    // The real record was NOT stamped.
    expect(
      store.approvalRecords.find((r) => r.id === "rec-DISCORD-creator-A-channel")
        .status,
    ).toBe("PENDING");
  });

  it("MISMATCH (reject): a wrong-channel REJECT is also refused", async () => {
    seedHeldPost("post-d3", new Date(Date.now() + 60_000));
    seedRecord("post-d3", "DISCORD", "creator-A-channel");

    const res = await handleApprovalDecision(
      "post-d3",
      "DISCORD",
      "REJECTED",
      "wrong",
      "Nope",
      { channelId: "some-other-channel" },
    );

    expect(res.success).toBe(false);
    expect(store.posts.get("post-d3").status).toBe("PENDING_APPROVAL");
    expect(publishEvent).not.toHaveBeenCalled();
  });
});

describe("channel binding — SLACK", () => {
  it("MATCH: interaction channel === the record's channel ⇒ reject is applied", async () => {
    seedHeldPost("post-s", new Date(Date.now() + 60_000));
    seedRecord("post-s", "SLACK", "C-CREATOR-A");

    const res = await handleApprovalDecision(
      "post-s",
      "SLACK",
      "REJECTED",
      "U-brand",
      "Acme",
      { channelId: "C-CREATOR-A", teamId: "T-WORKSPACE-1" },
    );

    expect(res.success).toBe(true);
    expect(store.posts.get("post-s").status).toBe("REJECTED");
    expect(publishEvent).toHaveBeenCalledWith("post-s", { status: "REJECTED" });
    expect(
      store.approvalRecords.find((r) => r.id === "rec-SLACK-C-CREATOR-A").status,
    ).toBe("REJECTED");
  });

  it("MISMATCH: signed-but-WRONG-workspace/channel ⇒ refused (no status change, no publish)", async () => {
    seedHeldPost("post-s2", new Date(Date.now() + 60_000));
    seedRecord("post-s2", "SLACK", "C-CREATOR-A");

    const res = await handleApprovalDecision(
      "post-s2",
      "SLACK",
      "APPROVED",
      "U-wrong",
      "Mallory",
      { channelId: "C-CREATOR-B", teamId: "T-OTHER-WORKSPACE" },
    );

    expect(res.success).toBe(false);
    expect(res.error).toMatch(/channel mismatch/i);
    expect(store.posts.get("post-s2").status).toBe("PENDING_APPROVAL");
    expect(queueAdd).not.toHaveBeenCalled();
    expect(publishEvent).not.toHaveBeenCalled();
    expect(
      store.approvalRecords.find((r) => r.id === "rec-SLACK-C-CREATOR-A").status,
    ).toBe("PENDING");
  });

  it("MISMATCH: a SLACK interaction's channel must not match a DISCORD record on the same post", async () => {
    seedHeldPost("post-cross", new Date(Date.now() + 60_000));
    // Same channel STRING exists only on a DISCORD record — a SLACK decision
    // for that channel id must still be refused (binding is per-platform).
    seedRecord("post-cross", "DISCORD", "shared-channel-id");

    const res = await handleApprovalDecision(
      "post-cross",
      "SLACK",
      "APPROVED",
      "U-x",
      "X",
      { channelId: "shared-channel-id" },
    );

    expect(res.success).toBe(false);
    expect(store.posts.get("post-cross").status).toBe("PENDING_APPROVAL");
  });
});

describe("channel binding — back-compat (no origin)", () => {
  it("a platform decision with NO origin is NOT channel-bound (legacy 5-arg form still applies)", async () => {
    seedHeldPost("post-legacy", new Date(Date.now() + 60_000));
    seedRecord("post-legacy", "DISCORD", "creator-A-channel");

    // No 6th arg — the existing webhook/test surface before this change.
    const res = await handleApprovalDecision(
      "post-legacy",
      "DISCORD",
      "APPROVED",
      "u",
      "Acme",
    );

    expect(res.success).toBe(true);
    expect(store.posts.get("post-legacy").status).toBe("SCHEDULED");
  });

  it("an ON-SITE decision (platform=null) is never channel-bound even if an origin is passed", async () => {
    seedHeldPost("post-onsite", new Date(Date.now() + 60_000));
    seedRecord("post-onsite", "SLACK", "C-CREATOR-A");

    const res = await handleApprovalDecision(
      "post-onsite",
      null,
      "APPROVED",
      "brand-1",
      "Acme",
      { channelId: "totally-unrelated-channel" },
    );

    // On-site has no single channel; binding is skipped → applied, and EVERY
    // pending record is stamped (existing on-site semantics preserved).
    expect(res.success).toBe(true);
    expect(store.posts.get("post-onsite").status).toBe("SCHEDULED");
    expect(
      store.approvalRecords.find((r) => r.id === "rec-SLACK-C-CREATOR-A").status,
    ).toBe("APPROVED");
  });
});
