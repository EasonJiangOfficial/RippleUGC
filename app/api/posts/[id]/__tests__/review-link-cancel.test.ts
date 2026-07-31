/**
 * Route tests: POST /api/posts/[id]/review-link/cancel — the CREATOR's undo for
 * an approval that arrived through the anonymous public review link.
 *
 * This route is the second half of the R1 mitigation. The creator now gets a
 * notification the instant a link-holder approves a post on a campaign with no
 * brand, and that notification says "open the post to cancel". Before this
 * route the only cancel endpoint required a brand session and 404'd on
 * `brandId == null`, so the instruction would have been false.
 *
 * The refusals are the substance: ownership is the ONLY thing that admits a
 * caller, and the shared `cancelLinkApproval` core (which refuses anything not
 * stamped `reviewDecidedVia = PUBLIC_LINK`) is reached only after that check.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const session = vi.hoisted(() => ({
  userId: "creator-1" as string | null,
  error: null as null | { status: number },
}));
const cancelSpy = vi.hoisted(() =>
  vi.fn(async (_id: string) => ({ ok: true, outcome: "CANCELLED" as const })),
);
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
  },
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true }),
}));
vi.mock("@/lib/review-link/cancel", () => ({
  cancelLinkApproval: (id: string) => cancelSpy(id),
}));

import { POST as cancel } from "@/app/api/posts/[id]/review-link/cancel/route";

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = () =>
  new NextRequest("http://localhost/api/posts/p1/review-link/cancel", {
    method: "POST",
  });

beforeEach(() => {
  store.posts.clear();
  session.userId = "creator-1";
  session.error = null;
  cancelSpy.mockClear();
  cancelSpy.mockResolvedValue({ ok: true, outcome: "CANCELLED" as const });
});

describe("creator review-link cancel — the owner can undo", () => {
  it("pulls a link-approved post back and reports the outcome", async () => {
    store.posts.set("p1", { id: "p1", userId: "creator-1" });

    const res = await cancel(req(), ctx("p1"));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      ok: true,
      outcome: "CANCELLED",
    });
    expect(cancelSpy).toHaveBeenCalledWith("p1");
  });

  it("works on a post with NO brand — the case the brand route 404s on", async () => {
    // The whole reason this route exists. There is deliberately no campaign or
    // brand lookup here at all: ownership is the authorization.
    store.posts.set("p1", { id: "p1", userId: "creator-1" });
    const res = await cancel(req(), ctx("p1"));
    expect(res.status).toBe(200);
    expect(cancelSpy).toHaveBeenCalledTimes(1);
  });

  it("surfaces TOO_LATE honestly rather than as a generic failure", async () => {
    store.posts.set("p1", { id: "p1", userId: "creator-1" });
    cancelSpy.mockResolvedValue({ ok: false, outcome: "TOO_LATE" as never });

    const res = await cancel(req(), ctx("p1"));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      ok: false,
      outcome: "TOO_LATE",
    });
  });
});

describe("creator review-link cancel — IDOR", () => {
  it("another user's post ⇒ 404 and the cancel core is never reached", async () => {
    store.posts.set("p1", { id: "p1", userId: "creator-2" });

    const res = await cancel(req(), ctx("p1"));
    expect(res.status).toBe(404);
    expect(cancelSpy).not.toHaveBeenCalled();
  });

  it("missing post ⇒ 404 and the cancel core is never reached", async () => {
    const res = await cancel(req(), ctx("nope"));
    expect(res.status).toBe(404);
    expect(cancelSpy).not.toHaveBeenCalled();
  });

  it("no session ⇒ the session error is returned and nothing runs", async () => {
    session.error = { status: 401 };
    const res = await cancel(req(), ctx("p1"));
    expect(res.status).toBe(401);
    expect(cancelSpy).not.toHaveBeenCalled();
  });
});
