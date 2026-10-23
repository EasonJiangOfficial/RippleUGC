/**
 * The pre-publish hold — the undo window that makes an anonymous approval
 * survivable.
 *
 * Two things are proven here, and the second matters as much as the first:
 *   1. a LINK approval gets the 30-minute floor
 *      (LINK_APPROVAL_PUBLISH_BUFFER_MS), so the brand always has a real
 *      window to cancel before the post publishes irreversibly; and
 *   2. an AUTHENTICATED approval is BYTE-IDENTICAL to its previous behaviour —
 *      the 5-minute buffer still applies only when the scheduled time has
 *      already passed, and a future-scheduled post still gets its exact
 *      remaining delay.
 *
 * (2) is what makes the change to the shared core safe. This suite kills the
 * "remove the extended hold so link approvals publish on the 5-minute buffer"
 * mutation.
 *
 * Harness mirrors lib/messaging/__tests__/dispatcher-decision-email.test.ts —
 * the same in-memory prisma with real compare-and-set semantics.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const store = vi.hoisted(() => ({
  posts: new Map<string, any>(),
  targets: [] as any[],
  approvalRecords: [] as any[],
}));

const queueAdd = vi.hoisted(() => vi.fn(async (..._a: any[]) => {}));

vi.mock("@/lib/prisma", () => {
  const matchWhere = (row: any, where: any): boolean =>
    Object.entries(where ?? {}).every(([k, v]) => {
      if (k === "scheduledPost") {
        const parent = store.posts.get(row.scheduledPostId);
        return Boolean(parent) && matchWhere(parent, v);
      }
      if (k === "plannedEditRequests") {
        const relation = v as { none: { status: { in: string[] } } };
        if (!relation.none?.status?.in) throw new Error("Unmodelled request filter");
        return !row.plannedEditRequests.some((request: { status: string }) => relation.none.status.in.includes(request.status));
      }
      if (k === "batchEditRequest") {
        const relation = v as { isNot: { status: { in: string[] } } };
        return !row.batchEditRequest || !relation.isNot.status.in.includes(row.batchEditRequest.status);
      }
      return row[k] === v;
    });
  const prisma = {
    user: { findUnique: vi.fn(async () => ({ plan: "MAX", stripeSubscriptionId: "sub_test", trialEndsAt: null })) },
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
    },
    postTarget: { updateMany: vi.fn(async () => ({ count: 0 })) },
    approvalRecord: {
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    campaign: { findUnique: vi.fn(async () => null), findFirst: vi.fn(async () => null) },
    video: { findUnique: vi.fn(async () => null) },
    creatorApprovalChannel: { findUnique: vi.fn(async () => null) },
    campaignMessaging: {
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(async () => null),
    },
  };
  return { prisma };
});

vi.mock("@/lib/queue", () => ({
  postQueue: { add: (...a: unknown[]) => queueAdd(...a) },
}));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/encrypt", () => ({ decrypt: (s: string) => s }));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: async () => "https://signed.example/v.webm",
}));
vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: vi.fn(async () => ({ outboxId: "ob-1", deduped: false })),
  normaliseEmail: (e: string) => e.trim().toLowerCase(),
}));

import {
  handleApprovalDecision,
  LINK_APPROVAL_PUBLISH_BUFFER_MS,
} from "@/lib/messaging";

const FIVE_MIN = 5 * 60 * 1000;

function seedHeldPost(id: string, scheduledInMs: number) {
  store.posts.set(id, {
    publishTransport: null,
    id,
    userId: "creator-1",
    status: "PENDING_APPROVAL",
    scheduledAt: new Date(Date.now() + scheduledInMs),
    campaignId: "camp-1",
    publishJobId: null,
    premiumRail: false,
    videoId: "final-cut", editedVideoId: null, creativePhase: "FEEDBACK",
    editClaimDueAt: null, editDeliveryDueAt: null, plannedEditRequests: [],
    rejectionReason: null,
    reviewFeedback: null,
    description: "caption",
    user: { email: "creator@example.com" },
    campaign: { name: "Camp" },
    targets: [],
  });
}

/** The `delay` the publish job was enqueued with. */
function enqueuedDelay(): number {
  return queueAdd.mock.calls[0][2].delay;
}

beforeEach(() => {
  store.posts.clear();
  store.targets.length = 0;
  store.approvalRecords.length = 0;
  queueAdd.mockClear();
  process.env.NEXTAUTH_URL = "https://app.rippleugc.test";
});

describe("the constant itself", () => {
  it("is 30 minutes — six times the authenticated buffer", () => {
    expect(LINK_APPROVAL_PUBLISH_BUFFER_MS).toBe(30 * 60 * 1000);
    expect(LINK_APPROVAL_PUBLISH_BUFFER_MS).toBeGreaterThan(FIVE_MIN);
  });
});

describe("LINK approval — the 30-minute hold is a FLOOR", () => {
  it("holds an imminently-scheduled post for the full 30 minutes", async () => {
    // Scheduled in 2 minutes: without the floor this would publish in 2
    // minutes, leaving effectively no window to notice and cancel.
    seedHeldPost("p1", 2 * 60 * 1000);

    const res = await handleApprovalDecision(
      "p1", null, "APPROVED", "PUBLIC_LINK", "Review link",
      undefined, { viaPublicLink: true },
    );

    expect(res.success).toBe(true);
    expect(enqueuedDelay()).toBe(LINK_APPROVAL_PUBLISH_BUFFER_MS);
  });

  it("holds a PASSED-DUE post for 30 minutes, not 5", async () => {
    seedHeldPost("p2", -60 * 1000);

    await handleApprovalDecision(
      "p2", null, "APPROVED", "PUBLIC_LINK", "Review link",
      undefined, { viaPublicLink: true },
    );

    expect(enqueuedDelay()).toBe(LINK_APPROVAL_PUBLISH_BUFFER_MS);
    expect(enqueuedDelay()).not.toBe(FIVE_MIN);
  });

  it("pushes scheduledAt forward so the stored time matches the real publish time", async () => {
    seedHeldPost("p3", 60 * 1000);
    const before = Date.now();

    await handleApprovalDecision(
      "p3", null, "APPROVED", "PUBLIC_LINK", "Review link",
      undefined, { viaPublicLink: true },
    );

    const newScheduledAt = store.posts.get("p3").scheduledAt.getTime();
    expect(newScheduledAt).toBeGreaterThanOrEqual(
      before + LINK_APPROVAL_PUBLISH_BUFFER_MS,
    );
  });

  it("NEVER publishes earlier than the creator scheduled it", async () => {
    // A post scheduled 3 days out keeps its own later time — the hold only
    // ever delays, never advances.
    const threeDays = 3 * 24 * 60 * 60 * 1000;
    seedHeldPost("p4", threeDays);

    await handleApprovalDecision(
      "p4", null, "APPROVED", "PUBLIC_LINK", "Review link",
      undefined, { viaPublicLink: true },
    );

    expect(enqueuedDelay()).toBeGreaterThan(threeDays - 5000);
    // scheduledAt untouched for a post already beyond the hold.
    expect(store.posts.get("p4").scheduledAt.getTime()).toBeGreaterThan(
      Date.now() + threeDays - 5000,
    );
  });

  it("always leaves at least the full hold before publication", async () => {
    for (const [id, offset] of [
      ["a", -600_000],
      ["b", 0],
      ["c", 60_000],
      ["d", LINK_APPROVAL_PUBLISH_BUFFER_MS - 1000],
    ] as const) {
      queueAdd.mockClear();
      seedHeldPost(id, offset);
      await handleApprovalDecision(
        id, null, "APPROVED", "PUBLIC_LINK", "Review link",
        undefined, { viaPublicLink: true },
      );
      expect(enqueuedDelay()).toBeGreaterThanOrEqual(
        LINK_APPROVAL_PUBLISH_BUFFER_MS,
      );
    }
  });
});

describe("AUTHENTICATED approval — byte-identical to the previous behaviour", () => {
  it("still uses the 5-minute buffer for a passed-due post", async () => {
    seedHeldPost("q1", -60 * 1000);

    await handleApprovalDecision("q1", null, "APPROVED", "brand-1", "Acme");

    expect(enqueuedDelay()).toBe(FIVE_MIN);
  });

  it("still uses the exact remaining time for a future-scheduled post", async () => {
    const inTenMin = 10 * 60 * 1000;
    seedHeldPost("q2", inTenMin);

    await handleApprovalDecision("q2", null, "APPROVED", "brand-1", "Acme");

    // Within a small tolerance for the clock advancing during the call.
    expect(enqueuedDelay()).toBeGreaterThan(inTenMin - 5000);
    expect(enqueuedDelay()).toBeLessThanOrEqual(inTenMin);
  });

  it("does NOT inherit the 30-minute hold when viaPublicLink is absent", async () => {
    seedHeldPost("q3", 60 * 1000);
    await handleApprovalDecision("q3", null, "APPROVED", "brand-1", "Acme");
    expect(enqueuedDelay()).toBeLessThan(LINK_APPROVAL_PUBLISH_BUFFER_MS);
  });

  it("does NOT inherit the hold when viaPublicLink is explicitly false", async () => {
    seedHeldPost("q4", 60 * 1000);
    await handleApprovalDecision(
      "q4", null, "APPROVED", "brand-1", "Acme",
      undefined, { viaPublicLink: false },
    );
    expect(enqueuedDelay()).toBeLessThan(LINK_APPROVAL_PUBLISH_BUFFER_MS);
  });

  it("leaves a future-scheduled post's scheduledAt untouched", async () => {
    seedHeldPost("q5", 10 * 60 * 1000);
    const original = store.posts.get("q5").scheduledAt.getTime();
    await handleApprovalDecision("q5", null, "APPROVED", "brand-1", "Acme");
    expect(store.posts.get("q5").scheduledAt.getTime()).toBe(original);
  });
});
