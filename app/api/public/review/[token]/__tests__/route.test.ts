/**
 * The four ANONYMOUS endpoints end-to-end: GET, approve, DENY, feedback.
 *
 * Focus is the public contract and its guards:
 *  - a valid token returns exactly the intended fields (exact equality again,
 *    at the WIRE boundary this time — the pure-mapper test covers the shape,
 *    this covers the response the world actually receives)
 *  - bad / revoked / expired / not-enabled tokens
 *  - approve works, is idempotent, and refuses ineligible states
 *  - feedback is recorded
 *  - the RATE LIMIT engages on both writes and the read
 *  - the token is never logged
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  checkRateLimit: vi.fn(),
  getClientIp: vi.fn(() => "203.0.113.9"),
  resolveReviewLink: vi.fn(),
  applyReviewLinkDecision: vi.fn(),
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: mocks.checkRateLimit,
  getClientIp: mocks.getClientIp,
}));
vi.mock("@/lib/review-link/resolve", () => ({
  resolveReviewLink: mocks.resolveReviewLink,
}));
vi.mock("@/lib/review-link/actions", () => ({
  applyReviewLinkDecision: mocks.applyReviewLinkDecision,
}));
vi.mock("@/lib/storage", () => ({
  getPublicUrl: (p: string) => `https://media.rippleugc.com/${p}`,
}));

import { GET } from "@/app/api/public/review/[token]/route";
import { POST as APPROVE } from "@/app/api/public/review/[token]/approve/route";
import { POST as FEEDBACK } from "@/app/api/public/review/[token]/feedback/route";
import { POST as DENY } from "@/app/api/public/review/[token]/deny/route";
import { NextRequest } from "next/server";

const TOKEN = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6";

function okRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    status: "PENDING_APPROVAL",
    description: "A caption",
    videoId: "vid-1",
    rejectionReason: null,
    reviewFeedback: null,
    reviewDecidedVia: null,
    reviewLinkExpiresAt: new Date("2026-08-01T00:00:00.000Z"),
    reviewLinkRevokedAt: null,
    autoFeedbackOverride: null,
    user: { name: "Ava Chen", reviewLinksDisabled: false },
    campaign: {
      name: "Summer Glow",
      brandId: "brand-1",
    },
    video: { storagePath: "v.webm", thumbnailPath: null },
    ...overrides,
  };
}

const params = (token = TOKEN) => ({ params: Promise.resolve({ token }) });

function getReq(token = TOKEN) {
  return new NextRequest(`http://localhost/api/public/review/${token}`);
}
function postReq(token = TOKEN, body: unknown = {}) {
  return new NextRequest(
    `http://localhost/api/public/review/${token}/approve`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.checkRateLimit.mockResolvedValue({
    allowed: true,
    remaining: 9,
    retryAfterSec: 0,
  });
});

describe("GET — the public payload", () => {
  it("returns EXACTLY the intended fields on the wire", async () => {
    mocks.resolveReviewLink.mockResolvedValue({ kind: "OK", row: okRow() });

    const res = await GET(getReq(), params());
    expect(res.status).toBe(200);

    // Exact equality at the wire boundary — a field added anywhere in the
    // chain (select, mapper, route) fails here.
    expect(await res.json()).toEqual({
      state: "OK",
      review: {
        status: "PENDING",
        availableActions: ["APPROVE", "DENY", "FEEDBACK"],
        campaignName: "Summer Glow",
        caption: "A caption",
        creatorName: "Ava Chen",
        videoUrl: "https://media.rippleugc.com/v.webm",
        thumbnailUrl: null,
        submittedFeedback: null,
        expiresAt: "2026-08-01T00:00:00.000Z",
        // Added 2026-08-23. `okRow()` carries none of the source columns, so
        // these are the honest EMPTY shapes — which is the case that matters:
        // the page must render a post with no tags, no targets and no
        // reference without inventing any of them.
        hashtags: [],
        platforms: [],
        scheduledAt: null,
        reference: null,
        // Added 2026-08-15. A BOOLEAN — "will Approve debit the creator" —
        // never an amount or a plan. `premiumRail` on the row is read only to
        // derive it and is never serialized. See PublicReviewView#approveSpendsCredits.
        approveSpendsCredits: false,
      },
    });
  });

  it("is never cached", async () => {
    mocks.resolveReviewLink.mockResolvedValue({ kind: "OK", row: okRow() });
    const res = await GET(getReq(), params());
    // A cached payload would show "still pending" after an approval, and a
    // cached 404 would keep a freshly-minted link dead.
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("sets an HttpOnly soft-bind cookie", async () => {
    mocks.resolveReviewLink.mockResolvedValue({ kind: "OK", row: okRow() });
    const res = await GET(getReq(), params());
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/rugc_review_visitor=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=lax/i);
  });

  it("404s an unknown/invalid token with a generic body", async () => {
    mocks.resolveReviewLink.mockResolvedValue({ kind: "NOT_FOUND" });
    const res = await GET(getReq("z".repeat(32)), params("z".repeat(32)));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Not found" });
  });

  it.each(["EXPIRED", "REVOKED", "NOT_ENABLED"])(
    "reports %s with the reason and NO post data",
    async (state) => {
      mocks.resolveReviewLink.mockResolvedValue({ kind: "UNAVAILABLE", state });

      const res = await GET(getReq(), params());
      const body = await res.json();

      expect(body).toEqual({ state });
      // A dead link must leak nothing about the video it used to show.
      expect(body).not.toHaveProperty("review");
      expect(JSON.stringify(body)).not.toContain("Summer Glow");
    },
  );
});

describe("rate limiting — the anonymous surface is bounded", () => {
  it("429s the READ when the limit trips", async () => {
    mocks.checkRateLimit.mockResolvedValue({
      allowed: false,
      remaining: 0,
      retryAfterSec: 42,
    });

    const res = await GET(getReq(), params());

    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("42");
    // The limit must engage BEFORE any lookup happens.
    expect(mocks.resolveReviewLink).not.toHaveBeenCalled();
  });

  it("429s APPROVE before resolving the token or touching any state", async () => {
    mocks.checkRateLimit.mockResolvedValue({
      allowed: false,
      remaining: 0,
      retryAfterSec: 30,
    });

    const res = await APPROVE(postReq(), params());

    expect(res.status).toBe(429);
    expect(mocks.resolveReviewLink).not.toHaveBeenCalled();
    expect(mocks.applyReviewLinkDecision).not.toHaveBeenCalled();
  });

  it("429s DENY before touching any state", async () => {
    mocks.checkRateLimit.mockResolvedValue({
      allowed: false,
      remaining: 0,
      retryAfterSec: 30,
    });

    const res = await DENY(postReq(), params());

    expect(res.status).toBe(429);
    expect(mocks.resolveReviewLink).not.toHaveBeenCalled();
    expect(mocks.applyReviewLinkDecision).not.toHaveBeenCalled();
  });

  it("gives DENY its own bucket so it cannot lock a reviewer out of APPROVE", async () => {
    mocks.resolveReviewLink.mockResolvedValue({ kind: "OK", row: okRow() });
    mocks.applyReviewLinkDecision.mockResolvedValue({
      ok: true, applied: true, status: "DENIED",
    });

    await DENY(postReq(), params());

    expect(mocks.checkRateLimit).toHaveBeenCalledWith(
      "review:deny:203.0.113.9",
      { maxRequests: 10, windowSec: 60 },
    );
  });

  it("429s FEEDBACK before touching any state", async () => {
    mocks.checkRateLimit.mockResolvedValue({
      allowed: false,
      remaining: 0,
      retryAfterSec: 30,
    });

    const res = await FEEDBACK(postReq(TOKEN, { feedback: "x" }), params());

    expect(res.status).toBe(429);
    expect(mocks.applyReviewLinkDecision).not.toHaveBeenCalled();
  });

  it("keys the limit on the client IP, not a forgeable header", async () => {
    mocks.resolveReviewLink.mockResolvedValue({ kind: "OK", row: okRow() });
    mocks.applyReviewLinkDecision.mockResolvedValue({
      ok: true, applied: true, status: "APPROVED",
    });

    await APPROVE(postReq(), params());

    expect(mocks.getClientIp).toHaveBeenCalled();
    expect(mocks.checkRateLimit).toHaveBeenCalledWith(
      "review:approve:203.0.113.9",
      { maxRequests: 10, windowSec: 60 },
    );
  });

  it("uses a TIGHTER limit for writes than for reads", async () => {
    mocks.resolveReviewLink.mockResolvedValue({ kind: "OK", row: okRow() });
    await GET(getReq(), params());
    const readOpts = mocks.checkRateLimit.mock.calls[0][1];

    mocks.checkRateLimit.mockClear();
    mocks.applyReviewLinkDecision.mockResolvedValue({
      ok: true, applied: true, status: "APPROVED",
    });
    await APPROVE(postReq(), params());
    const writeOpts = mocks.checkRateLimit.mock.calls[0][1];

    expect(writeOpts.maxRequests).toBeLessThan(readOpts.maxRequests);
  });
});

describe("APPROVE", () => {
  beforeEach(() => {
    mocks.resolveReviewLink.mockResolvedValue({ kind: "OK", row: okRow() });
  });

  it("approves and reports the resulting status", async () => {
    mocks.applyReviewLinkDecision.mockResolvedValue({
      ok: true, applied: true, status: "APPROVED",
    });

    const res = await APPROVE(postReq(), params());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true, status: "APPROVED", applied: true,
    });
    // Resolved from the TOKEN — the post id is never client-supplied.
    expect(mocks.applyReviewLinkDecision).toHaveBeenCalledWith(
      "post-1", "brand-1", "APPROVED", null,
      // 5th arg added 2026-07-30: the token is forwarded so the authoritative
      // stamp can re-enforce revocation/expiry/rotation in its WHERE clause.
      TOKEN,
    );
  });

  it("reports an idempotent replay as success", async () => {
    mocks.applyReviewLinkDecision.mockResolvedValue({
      ok: true, applied: false, status: "APPROVED",
    });

    const res = await APPROVE(postReq(), params());

    expect(res.status).toBe(200);
    expect((await res.json()).applied).toBe(false);
  });

  it("passes through a clean 409 for an ineligible state", async () => {
    mocks.applyReviewLinkDecision.mockResolvedValue({
      ok: false, status: 409, error: "This video is no longer awaiting review.",
    });

    const res = await APPROVE(postReq(), params());

    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/no longer awaiting review/);
  });

  it("403s a revoked link — the write path enforces revocation too", async () => {
    // The guard cannot exist on the read path but go missing on the write path:
    // both use the same resolver.
    mocks.resolveReviewLink.mockResolvedValue({
      kind: "UNAVAILABLE", state: "REVOKED",
    });

    const res = await APPROVE(postReq(), params());

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ state: "REVOKED" });
    expect(mocks.applyReviewLinkDecision).not.toHaveBeenCalled();
  });

  it.each(["EXPIRED", "NOT_ENABLED"])("403s a %s link", async (state) => {
    mocks.resolveReviewLink.mockResolvedValue({ kind: "UNAVAILABLE", state });
    const res = await APPROVE(postReq(), params());
    expect(res.status).toBe(403);
    expect(mocks.applyReviewLinkDecision).not.toHaveBeenCalled();
  });

  it("404s an unknown token", async () => {
    mocks.resolveReviewLink.mockResolvedValue({ kind: "NOT_FOUND" });
    const res = await APPROVE(postReq(), params());
    expect(res.status).toBe(404);
  });
});

/**
 * DENY — the owner's second verb. Same outcome as FEEDBACK
 * (`handleApprovalDecision(REJECTED)`), reached without forcing the reviewer to
 * compose a paragraph first.
 */
describe("DENY", () => {
  beforeEach(() => {
    mocks.resolveReviewLink.mockResolvedValue({ kind: "OK", row: okRow() });
    mocks.applyReviewLinkDecision.mockResolvedValue({
      ok: true, applied: true, status: "DENIED",
    });
  });

  it("denies with NO reason and reports DENIED", async () => {
    const res = await DENY(postReq(), params());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true, status: "DENIED", applied: true,
    });
    // REJECTED through the SAME shared decision path as every other surface —
    // never a fork of the rules — with a null reason, and with the post id
    // resolved from the TOKEN rather than from client input.
    expect(mocks.applyReviewLinkDecision).toHaveBeenCalledWith(
      "post-1", "brand-1", "REJECTED", null,
      TOKEN,
    );
  });

  it("accepts an empty body entirely (the page sends none)", async () => {
    const bodyless = new NextRequest(
      `http://localhost/api/public/review/${TOKEN}/deny`,
      { method: "POST" },
    );
    const res = await DENY(bodyless, params());
    expect(res.status).toBe(200);
    expect(mocks.applyReviewLinkDecision).toHaveBeenCalledWith(
      "post-1", "brand-1", "REJECTED", null,
      TOKEN,
    );
  });

  it("normalizes a whitespace-only reason to null, not to blank notes", async () => {
    await DENY(postReq(TOKEN, { reason: "   \n " }), params());
    expect(mocks.applyReviewLinkDecision).toHaveBeenCalledWith(
      "post-1", "brand-1", "REJECTED", null,
      TOKEN,
    );
  });

  it("carries an optional reason when one IS sent", async () => {
    await DENY(postReq(TOKEN, { reason: "off-brief" }), params());
    expect(mocks.applyReviewLinkDecision).toHaveBeenCalledWith(
      "post-1", "brand-1", "REJECTED", "off-brief",
      TOKEN,
    );
  });

  it("400s a reason beyond the shared max length — payloads stay bounded", async () => {
    const res = await DENY(postReq(TOKEN, { reason: "x".repeat(1001) }), params());
    expect(res.status).toBe(400);
    expect(mocks.applyReviewLinkDecision).not.toHaveBeenCalled();
  });

  it("reports an idempotent replay as success — no double-decision", async () => {
    mocks.applyReviewLinkDecision.mockResolvedValue({
      ok: true, applied: false, status: "DENIED",
    });
    const res = await DENY(postReq(), params());
    expect(res.status).toBe(200);
    expect((await res.json()).applied).toBe(false);
  });

  it("passes through a clean 409 for a post no longer awaiting review", async () => {
    mocks.applyReviewLinkDecision.mockResolvedValue({
      ok: false, status: 409, error: "This video is no longer awaiting review.",
    });
    const res = await DENY(postReq(), params());
    expect(res.status).toBe(409);
  });

  it.each(["REVOKED", "EXPIRED", "NOT_ENABLED"])(
    "403s a %s link — the write path enforces every read-path guard",
    async (state) => {
      mocks.resolveReviewLink.mockResolvedValue({ kind: "UNAVAILABLE", state });
      const res = await DENY(postReq(), params());
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ state });
      expect(mocks.applyReviewLinkDecision).not.toHaveBeenCalled();
    },
  );

  it("404s an unknown token", async () => {
    mocks.resolveReviewLink.mockResolvedValue({ kind: "NOT_FOUND" });
    const res = await DENY(postReq(), params());
    expect(res.status).toBe(404);
    expect(mocks.applyReviewLinkDecision).not.toHaveBeenCalled();
  });
});

describe("FEEDBACK", () => {
  beforeEach(() => {
    mocks.resolveReviewLink.mockResolvedValue({ kind: "OK", row: okRow() });
    mocks.applyReviewLinkDecision.mockResolvedValue({
      ok: true, applied: true, status: "CHANGES_REQUESTED",
    });
  });

  it("records the feedback", async () => {
    const res = await FEEDBACK(
      postReq(TOKEN, { feedback: "Please cut the intro." }),
      params(),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true, status: "CHANGES_REQUESTED", applied: true,
    });
    expect(mocks.applyReviewLinkDecision).toHaveBeenCalledWith(
      "post-1", "brand-1", "REJECTED", "Please cut the intro.",
      TOKEN,
    );
  });

  it("400s empty or whitespace-only feedback", async () => {
    for (const feedback of ["", "   ", "\n\t"]) {
      const res = await FEEDBACK(postReq(TOKEN, { feedback }), params());
      expect(res.status).toBe(400);
    }
    expect(mocks.applyReviewLinkDecision).not.toHaveBeenCalled();
  });

  it("400s a missing body field", async () => {
    const res = await FEEDBACK(postReq(TOKEN, {}), params());
    expect(res.status).toBe(400);
  });

  it("400s feedback beyond the shared max length", async () => {
    const res = await FEEDBACK(
      postReq(TOKEN, { feedback: "x".repeat(1001) }),
      params(),
    );
    expect(res.status).toBe(400);
  });

  it("403s a revoked link", async () => {
    mocks.resolveReviewLink.mockResolvedValue({
      kind: "UNAVAILABLE", state: "REVOKED",
    });
    const res = await FEEDBACK(postReq(TOKEN, { feedback: "hi" }), params());
    expect(res.status).toBe(403);
    expect(mocks.applyReviewLinkDecision).not.toHaveBeenCalled();
  });
});

describe("the token is never logged", () => {
  it("keeps the token out of console output on every path", async () => {
    // A logged token is a leaked token — logs reach Vercel, error trackers,
    // and support tickets.
    const spies = [
      vi.spyOn(console, "log").mockImplementation(() => {}),
      vi.spyOn(console, "warn").mockImplementation(() => {}),
      vi.spyOn(console, "error").mockImplementation(() => {}),
      vi.spyOn(console, "info").mockImplementation(() => {}),
    ];

    mocks.resolveReviewLink.mockResolvedValue({ kind: "NOT_FOUND" });
    await GET(getReq(), params());
    mocks.resolveReviewLink.mockResolvedValue({
      kind: "UNAVAILABLE", state: "REVOKED",
    });
    await APPROVE(postReq(), params());
    await FEEDBACK(postReq(TOKEN, { feedback: "hi" }), params());

    for (const spy of spies) {
      for (const call of spy.mock.calls) {
        expect(JSON.stringify(call)).not.toContain(TOKEN);
      }
      spy.mockRestore();
    }
  });

  // ── THE 500 PATH ─────────────────────────────────────────────────────────
  // The happy/refusal paths above never throw, so they never reach the shared
  // JSON error boundary. A transient Prisma failure DOES: the boundary logs a
  // `(params {...})` label built from the dynamic route params, and on these
  // three routes that param IS the bearer credential. Every write route here
  // is wrapped, so this is the one code path that could put ~290 steady-state
  // live approve-capable tokens into runtime logs.
  it.each([
    ["approve", APPROVE],
    ["deny", DENY],
    ["feedback", FEEDBACK],
  ])(
    "keeps the token out of the 500 error log when %s throws mid-handler",
    async (_name, route) => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      mocks.resolveReviewLink.mockRejectedValue(
        new Error("Prisma: connection reset by peer"),
      );

      const res = await route(postReq(TOKEN, { feedback: "hi" }), params());

      // The boundary still does its job — a JSON 500, never a bodyless one.
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: "Internal server error" });
      // ...and it does it without writing the credential to the log.
      expect(errorSpy).toHaveBeenCalled();
      for (const call of errorSpy.mock.calls) {
        expect(JSON.stringify(call)).not.toContain(TOKEN);
      }
      errorSpy.mockRestore();
    },
  );
});

/**
 * THE CONTROL. The capability token IS the auth here — 128 bits of CSPRNG,
 * revocable, expiring, rate-limited, and re-enforced inside the authoritative
 * write. Making the undo reachable must not quietly close the anonymous door,
 * so this pins it open.
 */
describe("an unauthenticated approve through a valid capability token still succeeds", () => {
  it("schedules the post with no session of any kind", async () => {
    mocks.resolveReviewLink.mockResolvedValue({ kind: "OK", row: okRow() });
    mocks.applyReviewLinkDecision.mockResolvedValue({
      ok: true,
      applied: true,
      status: "APPROVED",
    });

    const res = await APPROVE(postReq(), params());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      status: "APPROVED",
      applied: true,
    });
    // No cookie, no Authorization header, no session lookup — the token alone.
    expect(mocks.applyReviewLinkDecision).toHaveBeenCalledWith(
      "post-1",
      "brand-1",
      "APPROVED",
      null,
      TOKEN,
    );
  });
});
