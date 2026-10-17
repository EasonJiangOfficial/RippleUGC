/**
 * Route tests: POST /api/posts/[id]/approve and /reject — the brand-only,
 * IDOR-safe decision endpoints.
 *
 * Covers test-matrix INT-13 (IDOR: a brand can only decide posts on ITS OWN
 * campaigns) plus the approve/reject happy paths, the 409 on a non-pending
 * post, and the reject-reason persistence. Authorization is by
 * post→campaign→brandId compared to the caller's server-resolved brandId —
 * never a client-supplied id.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const session = vi.hoisted(() => ({
  userId: "brand-1",
  brandId: "brand-1",
  teamRole: "OWNER" as const,
  error: null as null | { status: number },
}));

const decisionResult = vi.hoisted(() => ({ value: { success: true } as any }));
const decisionSpy = vi.hoisted(() => vi.fn(async (..._a: any[]) => decisionResult.value));
const notifySpy = vi.hoisted(() => vi.fn((..._a: any[]) => {}));
// How the mocked createNotification behaves: it settles after `ms` and either
// resolves or rejects. `settled` counts inserts that FINISHED, which is the
// thing a fire-and-forget caller cannot guarantee before it responds.
const notifyMode = vi.hoisted(() => ({ ms: 0, fail: false, settled: 0 }));
const rejReasonUpdate = vi.hoisted(() => vi.fn((..._a: any[]) => {}));

const store = vi.hoisted(() => ({ posts: new Map<string, any>() }));
const actorUser = vi.hoisted(() => ({
  value: { name: "Brand", email: "b@x.com" } as { name: string | null; email: string | null },
}));

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: vi.fn(async () => {
    if (session.error) {
      return {
        userId: null,
        brandId: null,
        teamRole: null,
        error: { ...session.error, json: true },
      };
    }
    return {
      userId: session.userId,
      brandId: session.brandId,
      teamRole: session.teamRole,
      error: null,
    };
  }),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: {
      findUnique: vi.fn(async ({ where }: any) =>
        store.posts.get(where.id) ?? null,
      ),
      update: vi.fn(async ({ data }: any) => {
        rejReasonUpdate(data);
        return {};
      }),
    },
    user: {
      findUnique: vi.fn(async () => actorUser.value),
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
    return new Promise((resolve, reject) =>
      setTimeout(() => {
        notifyMode.settled += 1;
        if (notifyMode.fail) reject(new Error("db down"));
        else resolve({ ok: true });
      }, notifyMode.ms),
    );
  },
}));

import { POST as approve } from "@/app/api/posts/[id]/approve/route";
import { POST as reject } from "@/app/api/posts/[id]/reject/route";

function heldPost(id: string, brandId: string | null) {
  return {
    id,
    userId: "creator-1",
    status: "PENDING_APPROVAL",
    campaign: { name: "Camp", brandId },
  };
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (body?: unknown) =>
  new NextRequest("http://localhost/api/posts/x/reject", {
    method: "POST",
    body: body ? JSON.stringify(body) : undefined,
  });

beforeEach(() => {
  store.posts.clear();
  session.userId = "brand-1";
  session.brandId = "brand-1";
  session.error = null;
  decisionResult.value = { success: true };
  decisionSpy.mockClear();
  notifySpy.mockClear();
  rejReasonUpdate.mockClear();
  notifyMode.ms = 0;
  notifyMode.fail = false;
  notifyMode.settled = 0;
  actorUser.value = { name: "Brand", email: "b@x.com" };
});

describe("approve — happy path", () => {
  it("approves a held post on the caller's brand and notifies the creator", async () => {
    store.posts.set("p1", heldPost("p1", "brand-1"));
    const res = await approve(req(), ctx("p1"));
    expect(res.status).toBe(200);
    // platform is null (ON-SITE) so handleApprovalDecision stamps EVERY pending
    // ApprovalRecord regardless of platform — a SLACK-only campaign's record is
    // never stranded at PENDING. Hardcoding DISCORD here was the bug.
    expect(decisionSpy).toHaveBeenCalledWith(
      "p1",
      null,
      "APPROVED",
      "brand-1",
      expect.any(String),
    );
    expect(notifySpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: "BRAND_APPROVED", userId: "creator-1" }),
    );
  });
});

describe("approve/reject — INT-13 IDOR guard", () => {
  it("approve: another brand's post ⇒ 404, decision NOT applied", async () => {
    store.posts.set("p2", heldPost("p2", "OTHER-brand"));
    const res = await approve(req(), ctx("p2"));
    expect(res.status).toBe(404);
    expect(decisionSpy).not.toHaveBeenCalled();
  });

  it("reject: another brand's post ⇒ 404, decision NOT applied", async () => {
    store.posts.set("p3", heldPost("p3", "OTHER-brand"));
    const res = await reject(req({ reason: "no" }), ctx("p3"));
    expect(res.status).toBe(404);
    expect(decisionSpy).not.toHaveBeenCalled();
  });

  it("approve: post with a null campaign brandId ⇒ 404 (own campaign can't be approved)", async () => {
    store.posts.set("p4", heldPost("p4", null));
    const res = await approve(req(), ctx("p4"));
    expect(res.status).toBe(404);
    expect(decisionSpy).not.toHaveBeenCalled();
  });
});

describe("approve/reject — actor label never leaks the actor's email", () => {
  it("approve: a nameless actor decides as 'Brand', never the actor's email", async () => {
    actorUser.value = { name: null, email: "b@x.com" };
    store.posts.set("p1b", heldPost("p1b", "brand-1"));
    const res = await approve(req(), ctx("p1b"));
    expect(res.status).toBe(200);
    expect(decisionSpy).toHaveBeenCalledWith(
      "p1b",
      null,
      "APPROVED",
      "brand-1",
      "Brand",
    );
    const actorArg = decisionSpy.mock.calls[0][4];
    expect(actorArg).not.toContain("b@x.com");
  });

  it("reject: a nameless actor decides as 'Brand', never the actor's email", async () => {
    actorUser.value = { name: null, email: "b@x.com" };
    store.posts.set("p3b", heldPost("p3b", "brand-1"));
    const res = await reject(req({ reason: "no" }), ctx("p3b"));
    expect(res.status).toBe(200);
    expect(decisionSpy).toHaveBeenCalledWith(
      "p3b",
      null,
      "REJECTED",
      "brand-1",
      "Brand",
      undefined,
      { reason: "no" },
    );
    const actorArg = decisionSpy.mock.calls[0][4];
    expect(actorArg).not.toContain("b@x.com");
  });
});

describe("approve/reject — auth + state", () => {
  it("unauthenticated (requireBrandSession error) ⇒ propagates the error response", async () => {
    session.error = { status: 403 };
    store.posts.set("p5", heldPost("p5", "brand-1"));
    const res = await approve(req(), ctx("p5"));
    // The mocked error object is returned directly.
    expect((res as any).status).toBe(403);
    expect(decisionSpy).not.toHaveBeenCalled();
  });

  it("a missing post ⇒ 404", async () => {
    const res = await approve(req(), ctx("nope"));
    expect(res.status).toBe(404);
  });

  it("a non-pending post ⇒ 409, decision NOT applied", async () => {
    store.posts.set("p6", {
      ...heldPost("p6", "brand-1"),
      status: "PUBLISHED",
    });
    const res = await approve(req(), ctx("p6"));
    expect(res.status).toBe(409);
    expect(decisionSpy).not.toHaveBeenCalled();
  });

  it("conflict from the atomic claim ⇒ 409", async () => {
    store.posts.set("p7", heldPost("p7", "brand-1"));
    decisionResult.value = { success: false, error: "Post is already SCHEDULED" };
    const res = await approve(req(), ctx("p7"));
    expect(res.status).toBe(409);
  });
});

describe("reject — reason persistence", () => {
  it("threads the trimmed reason through the dispatcher (single persistence + email path)", async () => {
    store.posts.set("p8", heldPost("p8", "brand-1"));
    const res = await reject(req({ reason: "  off-brand  " }), ctx("p8"));
    expect(res.status).toBe(200);
    // The reason rides INSIDE handleApprovalDecision's atomic claim now — the
    // route never writes rejectionReason itself (no winner/loser race).
    expect(decisionSpy).toHaveBeenCalledWith(
      "p8",
      null,
      "REJECTED",
      "brand-1",
      expect.any(String),
      undefined,
      { reason: "off-brand" },
    );
    expect(rejReasonUpdate).not.toHaveBeenCalled();
    expect(notifySpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: "BRAND_REJECTED" }),
    );
  });

  it("EDGE-13: empty reason ⇒ allowed, dispatcher receives reason: null", async () => {
    store.posts.set("p9", heldPost("p9", "brand-1"));
    const res = await reject(req({ reason: "   " }), ctx("p9"));
    expect(res.status).toBe(200);
    expect(decisionSpy).toHaveBeenCalledWith(
      "p9",
      null,
      "REJECTED",
      "brand-1",
      expect.any(String),
      undefined,
      { reason: null },
    );
    expect(rejReasonUpdate).not.toHaveBeenCalled();
  });
});

// The creator's inbox row must exist by the time the brand's request returns.
// It used to be fire-and-forget: a serverless function can be frozen at the
// response, and under machine load the insert landed after the caller (and
// the Swello lifecycle QA test) had already read the inbox and found nothing.
describe("approve/reject — the creator notification is awaited, but never fatal", () => {
  it("approve: the notification insert has FINISHED before the response returns", async () => {
    notifyMode.ms = 25;
    store.posts.set("n1", heldPost("n1", "brand-1"));
    const res = await approve(req(), ctx("n1"));
    expect(res.status).toBe(200);
    expect(notifyMode.settled).toBe(1);
  });

  it("reject: the notification insert has FINISHED before the response returns", async () => {
    notifyMode.ms = 25;
    store.posts.set("n2", heldPost("n2", "brand-1"));
    const res = await reject(req({ reason: "no" }), ctx("n2"));
    expect(res.status).toBe(200);
    expect(notifyMode.settled).toBe(1);
  });

  it("approve: a notification that REJECTS cannot turn an applied decision into an error", async () => {
    notifyMode.fail = true;
    store.posts.set("n3", heldPost("n3", "brand-1"));
    const res = await approve(req(), ctx("n3"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
    expect(notifyMode.settled).toBe(1);
  });

  it("reject: a notification that REJECTS cannot turn an applied decision into an error", async () => {
    notifyMode.fail = true;
    store.posts.set("n4", heldPost("n4", "brand-1"));
    const res = await reject(req({ reason: "no" }), ctx("n4"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
    expect(notifyMode.settled).toBe(1);
  });

  it("a losing approve (409) sends NO notification", async () => {
    store.posts.set("n5", heldPost("n5", "brand-1"));
    decisionResult.value = { success: false, error: "Post is already SCHEDULED" };
    const res = await approve(req(), ctx("n5"));
    expect(res.status).toBe(409);
    expect(notifySpy).not.toHaveBeenCalled();
  });
});
