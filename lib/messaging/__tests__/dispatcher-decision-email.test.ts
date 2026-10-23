/**
 * handleApprovalDecision — reject-reason persistence + creator decision email.
 *
 * Proves the new DecisionOptions behavior end-to-end against the in-memory
 * prisma (same compare-and-set store as the channel-binding suite):
 *   - REJECTED persists the normalized reason INSIDE the atomic claim
 *     (ScheduledPost.rejectionReason); a losing concurrent rejecter can never
 *     overwrite the winner's reason.
 *   - APPROVED clears a stale reason from a previous reject → re-queue cycle.
 *   - The creator decision email is enqueued EXACTLY once per transition
 *     (duplicate decisions — double click / replayed webhook — send nothing),
 *     with the right subject, the quoted reason (HTML-escaped), the
 *     "No reason provided" fallback, the post deep link, and the
 *     "automatically …" wording for timeout auto-decisions.
 *   - An email-enqueue failure NEVER fails the decision.
 *
 * The REAL lib/email/approval-decision template module runs (so subject/html
 * are genuine); only the outbox boundary (enqueueEmail) is mocked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const store = vi.hoisted(() => ({
  posts: new Map<string, any>(),
  targets: [] as any[],
  approvalRecords: [] as any[],
  seq: 0,
}));

const queueAdd = vi.hoisted(() => vi.fn(async (..._a: any[]) => {}));
const publishEvent = vi.hoisted(() => vi.fn((..._a: any[]) => {}));
const enqueueEmail = vi.hoisted(() =>
  vi.fn(async (_input: any) => ({ outboxId: "ob-1", deduped: false })),
);

vi.mock("@/lib/prisma", () => {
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
      findUnique: vi.fn(async () => null),
      findFirst: vi.fn(async () => null),
    },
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
vi.mock("@/lib/redis-pubsub", () => ({
  publishPostEvent: (...a: unknown[]) => publishEvent(...a),
}));
vi.mock("@/lib/encrypt", () => ({ decrypt: (s: string) => s }));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: async () => "https://signed.example/v.mp4",
}));
vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: (input: unknown) => enqueueEmail(input),
  normaliseEmail: (e: string) => e.trim().toLowerCase(),
}));

import { handleApprovalDecision } from "@/lib/messaging";

function seedHeldPost(
  id: string,
  extra: Partial<Record<string, unknown>> = {},
) {
  store.posts.set(id, {
    publishTransport: null,
    id,
    userId: "creator-1",
    status: "PENDING_APPROVAL",
    videoId: "finished-video",
    scheduledAt: new Date(Date.now() + 60_000),
    campaignId: "camp-1",
    publishJobId: null,
    rejectionReason: null,
    description: "First line caption\nsecond line",
    user: { email: "creator@example.com" },
    campaign: { name: "Summer Launch" },
    targets: [
      { connectedAccount: { platform: "TIKTOK" } },
      { connectedAccount: { platform: "INSTAGRAM" } },
      { connectedAccount: { platform: "TIKTOK" } },
    ],
    ...extra,
  });
  store.targets.push({
    id: `${id}-t1`,
    scheduledPostId: id,
    status: "PENDING_APPROVAL",
  });
}

beforeEach(() => {
  store.posts.clear();
  store.targets.length = 0;
  store.approvalRecords.length = 0;
  store.seq = 0;
  queueAdd.mockClear();
  publishEvent.mockClear();
  enqueueEmail.mockReset();
  enqueueEmail.mockResolvedValue({ outboxId: "ob-1", deduped: false });
  process.env.NEXTAUTH_URL = "https://app.rippleugc.test";
});

describe("unfinished footage cannot be approved through any decision caller", () => {
  it.each([
    { videoId: null },
    // Out at an editor = the named job's claim clock (2026-10-13).
    { creativePhase: "EDITING", editClaimDueAt: new Date("2099-01-01T00:00:00Z") },
    { videoId: "raw", editedVideoId: "finished" },
    { plannedEditRequests: [{ status: "AVAILABLE" }] },
    { creativePhase: "FILMING", plannedEditRequests: [{ status: "CLAIMED" }] },
  ])("keeps approval pending and enqueues nothing for %j", async (unfinished) => {
    seedHeldPost("not-ready", unfinished);
    const result = await handleApprovalDecision("not-ready", null, "APPROVED", "creator-1", "Creator");
    expect(result).toEqual({ success: false, error: "The final video must be delivered and attached before this post can be approved." });
    expect(store.posts.get("not-ready").status).toBe("PENDING_APPROVAL");
    expect(queueAdd).not.toHaveBeenCalled();
    expect(enqueueEmail).not.toHaveBeenCalled();
  });
});

describe("REJECTED — reason persistence (atomic claim)", () => {
  it("persists the trimmed reason on ScheduledPost.rejectionReason", async () => {
    seedHeldPost("post-r1");
    const res = await handleApprovalDecision(
      "post-r1",
      null,
      "REJECTED",
      "brand-1",
      "Acme",
      undefined,
      { reason: "  Too dark — please re-shoot  " },
    );
    expect(res.success).toBe(true);
    expect(store.posts.get("post-r1").status).toBe("REJECTED");
    expect(store.posts.get("post-r1").rejectionReason).toBe(
      "Too dark — please re-shoot",
    );
  });

  it("reasonless reject stores null (and clears any stale reason)", async () => {
    seedHeldPost("post-r2", { rejectionReason: "stale from last cycle" });
    const res = await handleApprovalDecision(
      "post-r2",
      null,
      "REJECTED",
      "brand-1",
      "Acme",
    );
    expect(res.success).toBe(true);
    expect(store.posts.get("post-r2").rejectionReason).toBeNull();
  });

  it("clamps an oversized reason to 1000 chars", async () => {
    seedHeldPost("post-r3");
    await handleApprovalDecision(
      "post-r3",
      null,
      "REJECTED",
      "brand-1",
      "Acme",
      undefined,
      { reason: "y".repeat(5000) },
    );
    expect(store.posts.get("post-r3").rejectionReason).toHaveLength(1000);
  });

  it("a LOSING concurrent rejecter never overwrites the winner's reason", async () => {
    seedHeldPost("post-r4");
    const first = await handleApprovalDecision(
      "post-r4",
      null,
      "REJECTED",
      "brand-1",
      "Acme",
      undefined,
      { reason: "winner reason" },
    );
    const second = await handleApprovalDecision(
      "post-r4",
      null,
      "REJECTED",
      "brand-2",
      "Mallory",
      undefined,
      { reason: "loser reason" },
    );
    expect(first.success).toBe(true);
    expect(second.success).toBe(false);
    expect(store.posts.get("post-r4").rejectionReason).toBe("winner reason");
  });

  it("ignores a reason passed on an APPROVE (no reason stored, none emailed)", async () => {
    seedHeldPost("post-r5");
    const res = await handleApprovalDecision(
      "post-r5",
      null,
      "APPROVED",
      "brand-1",
      "Acme",
      undefined,
      { reason: "should be ignored" },
    );
    expect(res.success).toBe(true);
    expect(store.posts.get("post-r5").rejectionReason).toBeNull();
    const html = enqueueEmail.mock.calls[0][0].html as string;
    expect(html).not.toContain("should be ignored");
  });
});

describe("APPROVED — stale-reason cleanup", () => {
  it("clears rejectionReason left over from a previous reject → re-queue cycle", async () => {
    seedHeldPost("post-a1", { rejectionReason: "old feedback" });
    const res = await handleApprovalDecision(
      "post-a1",
      null,
      "APPROVED",
      "brand-1",
      "Acme",
    );
    expect(res.success).toBe(true);
    expect(store.posts.get("post-a1").status).toBe("SCHEDULED");
    expect(store.posts.get("post-a1").rejectionReason).toBeNull();
  });
});

describe("decision email — exactly once, correct content", () => {
  it("APPROVED → one email with the approved subject + deep link + platforms", async () => {
    seedHeldPost("post-e1");
    await handleApprovalDecision("post-e1", null, "APPROVED", "b", "Acme Brand");

    expect(enqueueEmail).toHaveBeenCalledTimes(1);
    const input = enqueueEmail.mock.calls[0][0];
    expect(input.to).toBe("creator@example.com");
    expect(input.subject).toBe("Your post was approved ✅");
    expect(input.messageKey).toMatch(/^approval-decision:post-e1:APPROVED:\d+$/);
    expect(input.html).toContain("https://app.rippleugc.test/posts/post-e1");
    expect(input.html).toContain("Acme Brand");
    expect(input.html).toContain("Summer Launch");
    expect(input.html).toContain("First line caption");
    // Distinct platforms, prettified.
    expect(input.html).toContain("TikTok, Instagram");
    expect(input.html).toContain("publish as scheduled");
  });

  it("REJECTED → one email quoting the (escaped) reason + the post deep link", async () => {
    seedHeldPost("post-e2");
    await handleApprovalDecision(
      "post-e2",
      null,
      "REJECTED",
      "b",
      "Acme Brand",
      undefined,
      { reason: 'Needs <script>alert("x")</script> & "fixes"' },
    );

    expect(enqueueEmail).toHaveBeenCalledTimes(1);
    const input = enqueueEmail.mock.calls[0][0];
    expect(input.subject).toBe("Your post needs changes");
    expect(input.messageKey).toMatch(/^approval-decision:post-e2:REJECTED:\d+$/);
    expect(input.html).toContain("https://app.rippleugc.test/posts/post-e2");
    // This fixture's campaign carries no brandId, so the post is NOT
    // brand-sponsored: the reason block heading is the neutral "Ripple team
    // feedback" (the VA/Ripple reviewed it), never "Brand feedback". Asserting
    // the negative locks the hasBrand gate — a reverted gate would render the
    // brand heading here and fail this test.
    expect(input.html).toContain("Ripple team feedback");
    expect(input.html).not.toContain("Brand feedback");
    // Reason present but HTML-escaped — never raw <script>.
    expect(input.html).not.toContain("<script>");
    expect(input.html).toContain("Needs &lt;script&gt;");
    expect(input.html).toContain("&amp; &quot;fixes&quot;");
    expect(input.html).not.toContain("No reason provided");
  });

  it("REJECTED without a reason → 'No reason provided'", async () => {
    seedHeldPost("post-e3");
    await handleApprovalDecision("post-e3", null, "REJECTED", "b", "Acme");
    const input = enqueueEmail.mock.calls[0][0];
    expect(input.html).toContain("No reason provided");
  });

  it("duplicate decision attempts (double click / replayed webhook) send NOTHING twice", async () => {
    seedHeldPost("post-e4");
    const first = await handleApprovalDecision("post-e4", null, "APPROVED", "b", "Acme");
    const second = await handleApprovalDecision("post-e4", null, "APPROVED", "b", "Acme");
    const third = await handleApprovalDecision("post-e4", null, "REJECTED", "b", "Acme");
    expect(first.success).toBe(true);
    expect(second.success).toBe(false);
    expect(third.success).toBe(false);
    expect(enqueueEmail).toHaveBeenCalledTimes(1);
    expect(queueAdd).toHaveBeenCalledTimes(1);
  });

  it("timeout auto-decision (automatic: true) uses the 'automatically …' wording", async () => {
    seedHeldPost("post-e5");
    await handleApprovalDecision(
      "post-e5",
      null,
      "REJECTED",
      "system",
      "RippleUGC",
      undefined,
      { automatic: true },
    );
    const rejected = enqueueEmail.mock.calls[0][0];
    expect(rejected.html).toContain("automatically rejected after the review window");

    seedHeldPost("post-e6");
    await handleApprovalDecision(
      "post-e6",
      null,
      "APPROVED",
      "system",
      "RippleUGC",
      undefined,
      { automatic: true },
    );
    const approved = enqueueEmail.mock.calls[1][0];
    expect(approved.html).toContain("automatically approved after the review window");
  });

  it("an email-enqueue failure does NOT fail the decision", async () => {
    seedHeldPost("post-e7");
    enqueueEmail.mockRejectedValueOnce(new Error("outbox table on fire"));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await handleApprovalDecision(
      "post-e7",
      null,
      "REJECTED",
      "b",
      "Acme",
      undefined,
      { reason: "still applies" },
    );
    expect(res.success).toBe(true);
    expect(store.posts.get("post-e7").status).toBe("REJECTED");
    expect(store.posts.get("post-e7").rejectionReason).toBe("still applies");
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it("a post with no creator email skips the send without failing the decision", async () => {
    seedHeldPost("post-e8", { user: null });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await handleApprovalDecision("post-e8", null, "APPROVED", "b", "Acme");
    expect(res.success).toBe(true);
    expect(enqueueEmail).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});
