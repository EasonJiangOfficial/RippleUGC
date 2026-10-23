/**
 * Route tests: POST /api/posts/[id]/self-approve — the CREATOR's release of a
 * post they held themselves with the Auto Poster's "Require approval" toggle.
 *
 * The whole point of this file is the REFUSALS. A release endpoint that
 * authenticates with a plain creator session sits one bug away from being a
 * way past a brand's approval gate, so every refusal below asserts BOTH the
 * status code AND that `handleApprovalDecision` was never called — a 403 that
 * still ran the decision would be a released post with a tidy error message.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const session = vi.hoisted(() => ({
  userId: "creator-1" as string | null,
  error: null as null | { status: number },
}));

const decisionResult = vi.hoisted(() => ({ value: { success: true } as any }));
const decisionSpy = vi.hoisted(() =>
  vi.fn(async (..._a: any[]) => decisionResult.value),
);
const notifySpy = vi.hoisted(() => vi.fn((..._a: any[]) => {}));
const store = vi.hoisted(() => ({ posts: new Map<string, any>() }));

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => {
    if (session.error) {
      return { userId: null, error: { ...session.error, json: true } };
    }
    return { userId: session.userId, error: null };
  }),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: {
      findUnique: vi.fn(async ({ where }: any) => store.posts.get(where.id) ?? null),
    },
    user: {
      findUnique: vi.fn(async () => ({ name: "Creator One" })),
    },
  },
}));

vi.mock("@/lib/messaging", () => ({
  handleApprovalDecision: (...a: unknown[]) => decisionSpy(...a),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true }),
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: (...a: unknown[]) => {
    notifySpy(...a);
    return Promise.resolve({ ok: true });
  },
}));

import { POST as selfApprove } from "@/app/api/posts/[id]/self-approve/route";

interface PostOpts {
  userId?: string;
  status?: string;
  creatorRequireApproval?: boolean | null;
  campaign?: {
    name: string;
    brandId: string | null;
    requireApproval: boolean;
    approvalMode: string;
  } | null;
}

function makePost(id: string, o: PostOpts = {}) {
  return {
    id,
    userId: o.userId ?? "creator-1",
    status: o.status ?? "PENDING_APPROVAL",
    creatorRequireApproval:
      o.creatorRequireApproval === undefined ? true : o.creatorRequireApproval,
    campaign:
      o.campaign === undefined
        ? {
            name: "My Own Campaign",
            brandId: null,
            requireApproval: false,
            approvalMode: "NONE",
          }
        : o.campaign,
  };
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = () =>
  new NextRequest("http://localhost/api/posts/p1/self-approve", {
    method: "POST",
  });

beforeEach(() => {
  store.posts.clear();
  session.userId = "creator-1";
  session.error = null;
  decisionResult.value = { success: true };
  decisionSpy.mockClear();
  notifySpy.mockClear();
});

describe("self-approve — happy path (own campaign, self-held)", () => {
  it("releases the post through handleApprovalDecision and returns 200", async () => {
    store.posts.set("p1", makePost("p1"));

    const res = await selfApprove(req(), ctx("p1"));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true });

    expect(decisionSpy).toHaveBeenCalledTimes(1);
    // (postId, platform, decision, decidedBy, decidedByName)
    expect(decisionSpy.mock.calls[0]!.slice(0, 5)).toEqual([
      "p1",
      null,
      "APPROVED",
      "creator-1",
      "Creator One",
    ]);
  });

  it("releases a self-held post with NO campaign at all", async () => {
    store.posts.set("p1", makePost("p1", { campaign: null }));
    const res = await selfApprove(req(), ctx("p1"));
    expect(res.status).toBe(200);
    expect(decisionSpy).toHaveBeenCalledTimes(1);
  });

  it("does NOT notify the creator — they are the actor", async () => {
    store.posts.set("p1", makePost("p1"));
    await selfApprove(req(), ctx("p1"));
    expect(notifySpy).not.toHaveBeenCalled();
  });
});

describe("self-approve — IDOR", () => {
  it("another user's post ⇒ 404 and NO decision", async () => {
    store.posts.set("p1", makePost("p1", { userId: "creator-2" }));

    const res = await selfApprove(req(), ctx("p1"));
    expect(res.status).toBe(404);
    expect(decisionSpy).not.toHaveBeenCalled();
  });

  it("missing post ⇒ 404 and NO decision", async () => {
    const res = await selfApprove(req(), ctx("nope"));
    expect(res.status).toBe(404);
    expect(decisionSpy).not.toHaveBeenCalled();
  });
});

describe("self-approve — only SELF-HELD rows", () => {
  it("PENDING_APPROVAL but creatorRequireApproval null (a BRAND-held post) ⇒ 404, NO decision", async () => {
    store.posts.set(
      "p1",
      makePost("p1", {
        creatorRequireApproval: null,
        campaign: {
          name: "Brand Program",
          brandId: "brand-1",
          requireApproval: true,
          approvalMode: "ON_SITE",
        },
      }),
    );

    const res = await selfApprove(req(), ctx("p1"));
    expect(res.status).toBe(404);
    expect(decisionSpy).not.toHaveBeenCalled();
  });

  it("creatorRequireApproval false ⇒ 404, NO decision", async () => {
    store.posts.set("p1", makePost("p1", { creatorRequireApproval: false }));
    const res = await selfApprove(req(), ctx("p1"));
    expect(res.status).toBe(404);
    expect(decisionSpy).not.toHaveBeenCalled();
  });
});

describe("self-approve — state guard", () => {
  it("an already-SCHEDULED post ⇒ 409, NO decision", async () => {
    store.posts.set("p1", makePost("p1", { status: "SCHEDULED" }));
    const res = await selfApprove(req(), ctx("p1"));
    expect(res.status).toBe(409);
    expect(decisionSpy).not.toHaveBeenCalled();
  });

  it("a PUBLISHED post ⇒ 409, NO decision", async () => {
    store.posts.set("p1", makePost("p1", { status: "PUBLISHED" }));
    const res = await selfApprove(req(), ctx("p1"));
    expect(res.status).toBe(409);
    expect(decisionSpy).not.toHaveBeenCalled();
  });
});

describe("self-approve — F2: a live BRAND gate can never be bypassed", () => {
  it("campaign gained a brand WITH approval on ⇒ 403 and the post is NOT released", async () => {
    // The only way to reach this row shape: the post was self-held on an own
    // campaign, then the campaign was linked to a brand that gates approval.
    store.posts.set(
      "p1",
      makePost("p1", {
        creatorRequireApproval: true,
        campaign: {
          name: "Now A Brand Program",
          brandId: "brand-1",
          requireApproval: true,
          approvalMode: "ON_SITE",
        },
      }),
    );

    const res = await selfApprove(req(), ctx("p1"));
    expect(res.status).toBe(403);
    expect(decisionSpy).not.toHaveBeenCalled();
  });

  it("the 403 does NOT depend on brand.orgType being loaded — it reads raw columns", async () => {
    // `isBrandSponsoredCampaign` would return FALSE here (no orgType), which is
    // the right answer for a HOLD and the wrong one for a RELEASE. Raw columns
    // mean a forgotten select cannot widen this refusal.
    store.posts.set(
      "p1",
      makePost("p1", {
        campaign: {
          name: "Brand, orgType not selected",
          brandId: "brand-1",
          requireApproval: true,
          approvalMode: "DISCORD",
        },
      }),
    );

    const res = await selfApprove(req(), ctx("p1"));
    expect(res.status).toBe(403);
    expect(decisionSpy).not.toHaveBeenCalled();
  });

  it("a brand campaign with approval OFF is NOT refused — nothing is gating it", async () => {
    // This is the disjointness proof from the route docblock: the refusal set
    // and the hold set never overlap, so a self-held post is always releasable.
    store.posts.set(
      "p1",
      makePost("p1", {
        campaign: {
          name: "Brand, approval off",
          brandId: "brand-1",
          requireApproval: false,
          approvalMode: "NONE",
        },
      }),
    );

    const res = await selfApprove(req(), ctx("p1"));
    expect(res.status).toBe(200);
    expect(decisionSpy).toHaveBeenCalledTimes(1);
  });
});

describe("self-approve — decision failures surface honestly", () => {
  it("a lost compare-and-set ⇒ 409", async () => {
    store.posts.set("p1", makePost("p1"));
    decisionResult.value = {
      success: false,
      error: "Post is already SCHEDULED",
    };
    const res = await selfApprove(req(), ctx("p1"));
    expect(res.status).toBe(409);
  });

  it("any other decision failure ⇒ 400", async () => {
    store.posts.set("p1", makePost("p1"));
    decisionResult.value = { success: false, error: "Enqueue exploded" };
    const res = await selfApprove(req(), ctx("p1"));
    expect(res.status).toBe(400);
  });
});

// B8 + spec §2.4: the boosted outcome reaches the slideout, and the approval
// deadline refusal is a 409 the UI can name.
describe("self-approve — the boosted outcome (B8)", () => {
  it("returns held:false and the Swello outcome for a Boosted post at Swello", async () => {
    store.posts.set("p1", makePost("p1"));
    decisionResult.value = { success: true, swello: "AT_SWELLO" };
    const res = await selfApprove(req(), ctx("p1"));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true, held: false, swello: "AT_SWELLO" });
  });
  it("answers 409 BOOSTED_APPROVAL_TOO_LATE after the approval deadline", async () => {
    store.posts.set("p1", makePost("p1"));
    decisionResult.value = { success: false, error: "Approval came after the deadline, so this post was taken off the schedule. Pick a new time.", code: "BOOSTED_APPROVAL_TOO_LATE" };
    const res = await selfApprove(req(), ctx("p1"));
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toEqual({ error: "Approval came after the deadline, so this post was taken off the schedule. Pick a new time.", code: "BOOSTED_APPROVAL_TOO_LATE" });
  });
  it("answers 400 BOOSTED_MIN_LEAD_TIME with the earliest time (B1)", async () => {
    store.posts.set("p1", makePost("p1"));
    decisionResult.value = { success: false, error: "too soon", code: "BOOSTED_MIN_LEAD_TIME", earliestAt: "2099-01-01T03:00:00.000Z" };
    const res = await selfApprove(req(), ctx("p1"));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ code: "BOOSTED_MIN_LEAD_TIME", earliestAt: "2099-01-01T03:00:00.000Z" });
  });
});
