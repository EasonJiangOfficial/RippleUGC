/**
 * __tests__/u07-brand-approval-review-anchor.test.ts
 *
 * ═══ THE DEFECT (U07) ══════════════════════════════════════════════════════
 * `ScheduledPost.reviewDecidedVideoId` — the anchor that says WHICH cut the
 * recorded decision was about — was written by exactly ONE writer in the tree:
 * the anonymous public link (lib/review-link/actions.ts). Every AUTHENTICATED
 * decision (in-app approve/reject, the VA brand-decision route, the Discord and
 * Slack webhooks) routes through `handleApprovalDecision`, whose two atomic
 * claims wrote the status and nothing else. One missing write, two live bugs:
 *
 *   1. SWAP-AFTER-APPROVAL. Brand approves → row is SCHEDULED with a live
 *      publishJobId and a NULL anchor. The creator PATCHes a different
 *      `videoId`; `supersedesPriorDecision` (app/api/posts/[id]/route.ts)
 *      requires `reviewDecidedVideoId != null`, so nothing re-holds the post and
 *      the delayed job publishes a cut NO reviewer has ever seen. The same NULL
 *      defeats `firstUnmetGate`'s G3 (lib/posts/edit-gates.ts), which blocks
 *      only when `anchor != null && anchor !== videoId`.
 *   2. RESUBMIT-WITHOUT-CHANGING-ANYTHING. Brand rejects → NULL anchor →
 *      `resubmitGateFor` compares `videoId === (null ?? null)` → false → the
 *      identical denied cut goes straight back into the reviewer's queue. Owner
 *      2026-07-31, verbatim: "I just hit resubmit without doing anything and it
 *      worked".
 *
 * The assertions below are on the PERSISTED COLUMN and on the real shared
 * predicates that read it — never on a status code, which was green throughout
 * the whole bug.
 *
 * ⚠️ NO NETWORK. Prisma, the queue, the outbox and the platform message editors
 * are doubles; the Discord bot is live in a customer's server and is never
 * reached (no ApprovalRecord and no CampaignMessaging row exists in the store).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const store = vi.hoisted(() => ({
  posts: new Map<string, any>(),
  targets: [] as any[],
  /**
   * Fields grafted onto the row that `findUnique` RETURNS, without touching the
   * stored row. That is the read/write skew the claim's `videoId` pin exists to
   * survive: the handler read one cut, the row now holds another.
   */
  staleRead: null as Record<string, unknown> | null,
}));

const queueAdd = vi.hoisted(() => vi.fn(async (..._a: any[]) => {}));
const dispatchUltra = vi.hoisted(() => vi.fn(async (_a: any) => ({ ok: true }) as any));

vi.mock("@/lib/prisma", () => {
  const matchWhere = (row: any, where: any) =>
    Object.entries(where ?? {}).every(([k, v]) => row[k] === v);
  const prisma = {
    scheduledPost: {
      findUnique: vi.fn(async ({ where }: any) => {
        const p = store.posts.get(where.id);
        return p ? { ...p, ...(store.staleRead ?? {}) } : null;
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
    user: { findUnique: vi.fn(async () => null) },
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
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    campaign: { findUnique: vi.fn(async () => null), findFirst: vi.fn(async () => null) },
    video: { findUnique: vi.fn(async () => null) },
    creatorApprovalChannel: { findUnique: vi.fn(async () => null) },
    campaignMessaging: { findMany: vi.fn(async () => []), findUnique: vi.fn(async () => null) },
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (fn: any) => fn(prisma)),
  };
  return { prisma };
});

vi.mock("@/lib/queue", () => ({ postQueue: { add: (...a: unknown[]) => queueAdd(...a) } }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/encrypt", () => ({ decrypt: (s: string) => s }));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: async () => "https://signed.example/v.mp4",
}));
vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: async () => ({ outboxId: "ob-1", deduped: false }),
  normaliseEmail: (e: string) => e.trim().toLowerCase(),
}));
// ⛔ TOMBSTONE (2026-08-26). This USED to be a THIRD arm of the handler: a
// VA-managed creator's approval routed through `lib/ultra/dispatch.ts`, which
// owned its own claim. `lib/ultra/**` is GONE — owner ruling, "the Ultra tier
// shouldn't exist anywhere" — and every approval now takes the ONE path.
// The mock stays so the spy below can prove the arm did NOT come back; the
// factory means it does not need the deleted module to exist.
vi.mock("@/lib/ultra/dispatch", () => ({
  dispatchUltraPost: (a: any) => dispatchUltra(a),
}));

import { handleApprovalDecision } from "@/lib/messaging";
import { firstUnmetGate, EDIT_GATE } from "@/lib/posts/edit-gates";
import {
  resubmitGateFor,
  RESUBMIT_NEEDS_NEW_VIDEO_MESSAGE,
} from "@/lib/review-link/resubmit-gate";

const APPROVED_CUT = "vid-approved";
const SWAPPED_CUT = "vid-swapped";

/** A VA-managed MAX creator — the only shape that takes the dispatch arm. */
const MANAGED_USER = {
  managedByVa: { id: "va-1" },
  plan: "MAX",
  trialEndsAt: null,
  stripeSubscriptionId: "sub_live_max",
  trialDecisionMade: true,
} as const;

function seedHeldPost(id: string, extra: Record<string, unknown> = {}): void {
  store.posts.set(id, {
    id,
    userId: "creator-1",
    status: "PENDING_APPROVAL",
    scheduledAt: new Date(Date.now() + 60 * 60_000),
    campaignId: null,
    videoId: APPROVED_CUT,
    premiumRail: false,
    publishJobId: null,
    rejectionReason: null,
    reviewDecidedVideoId: null,
    description: "caption",
    user: { email: "creator@example.com", managedByVa: null },
    ...extra,
  });
  store.targets.push({ id: `${id}-t1`, scheduledPostId: id, status: "PENDING_APPROVAL" });
}

beforeEach(() => {
  store.posts.clear();
  store.targets.length = 0;
  store.staleRead = null;
  queueAdd.mockClear();
  dispatchUltra.mockClear();
  dispatchUltra.mockImplementation(async () => ({ ok: true }));
  process.env.NEXTAUTH_URL = "https://app.rippleugc.test";
});

describe("U07 — an authenticated brand APPROVAL anchors the decision to the cut it decided", () => {
  it("stamps reviewDecidedVideoId, so a later video swap is caught", async () => {
    seedHeldPost("post-approve");

    const res = await handleApprovalDecision("post-approve", null, "APPROVED", "brand-1", "Acme");

    expect(res.success).toBe(true);
    const row = store.posts.get("post-approve");
    expect(row.status).toBe("SCHEDULED");
    // The row now carries a LIVE publish job. Everything that can still stop it
    // from publishing an unreviewed cut keys off this one column.
    expect(row.publishJobId).toEqual(expect.any(String));
    expect(row.reviewDecidedVideoId).toBe(APPROVED_CUT);

    // The route's re-hold predicate, verbatim (app/api/posts/[id]/route.ts is
    // owned by another unit and cannot be imported here without dragging the
    // whole PATCH handler in).
    const supersedesPriorDecision =
      row.reviewDecidedVideoId != null && SWAPPED_CUT !== row.reviewDecidedVideoId;
    expect(supersedesPriorDecision).toBe(true);

    // And G3, the auto-edit publish gate, which reads the same anchor.
    expect(
      firstUnmetGate({ ...row, videoId: SWAPPED_CUT }, [{ autoEdit: true, status: "DELIVERED" }]),
    ).toBe(EDIT_GATE.BRAND_APPROVAL);
  });

  it("stamps the anchor for a VA-managed creator, on the ONE path", async () => {
    // Was "…on the VA-managed dispatch arm too". There is no second arm any
    // more (see the tombstone above): the assertion that the anchor is written
    // for a managed creator is the half that survives, and the dispatch spy is
    // now the proof the deleted arm has NOT come back.
    seedHeldPost("post-ultra", { user: MANAGED_USER, campaignId: "camp-1" });

    const res = await handleApprovalDecision("post-ultra", null, "APPROVED", "brand-1", "Acme");

    expect(res.success).toBe(true);
    expect(dispatchUltra).not.toHaveBeenCalled();
    expect(store.posts.get("post-ultra").status).toBe("SCHEDULED");
    expect(store.posts.get("post-ultra").reviewDecidedVideoId).toBe(APPROVED_CUT);
  });

  it("refuses the claim outright when the cut was swapped under the read", async () => {
    seedHeldPost("post-race");
    // The handler reads APPROVED_CUT; the row already holds SWAPPED_CUT.
    store.posts.get("post-race").videoId = SWAPPED_CUT;
    store.staleRead = { videoId: APPROVED_CUT };

    const res = await handleApprovalDecision("post-race", null, "APPROVED", "brand-1", "Acme");

    expect(res.success).toBe(false);
    const row = store.posts.get("post-race");
    // Fail CLOSED: still held, no job, and above all no anchor naming a cut the
    // brand never saw.
    expect(row.status).toBe("PENDING_APPROVAL");
    expect(row.publishJobId).toBeNull();
    expect(row.reviewDecidedVideoId).toBeNull();
    expect(queueAdd).not.toHaveBeenCalled();
  });
});

describe("U07 — an authenticated brand REJECTION anchors the decision, so resubmit needs a new cut", () => {
  it("refuses a resubmit of the identical cut", async () => {
    seedHeldPost("post-reject");

    const res = await handleApprovalDecision("post-reject", null, "REJECTED", "brand-1", "Acme", undefined, {
      reason: "Reshoot the hook",
    });

    expect(res.success).toBe(true);
    const row = store.posts.get("post-reject");
    expect(row.status).toBe("REJECTED");
    expect(row.reviewDecidedVideoId).toBe(APPROVED_CUT);

    // The creator presses "Resubmit for review" without touching the video —
    // the PATCH sends `{ resubmitForReview: true }` only, so the effective video
    // is the row's own unchanged one.
    expect(
      resubmitGateFor({
        videoId: row.videoId,
        reviewDecidedVideoId: row.reviewDecidedVideoId,
      }),
    ).toEqual({ allowed: false, reason: RESUBMIT_NEEDS_NEW_VIDEO_MESSAGE });
  });

  it("still allows the resubmit once the cut genuinely changed", async () => {
    seedHeldPost("post-reject-2");

    await handleApprovalDecision("post-reject-2", null, "REJECTED", "brand-1", "Acme");

    const row = store.posts.get("post-reject-2");
    expect(
      resubmitGateFor({ videoId: SWAPPED_CUT, reviewDecidedVideoId: row.reviewDecidedVideoId }),
    ).toEqual({ allowed: true });
  });
});
