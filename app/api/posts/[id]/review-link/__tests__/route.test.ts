/**
 * POST /api/posts/[id]/review-link — the creator's re-mint.
 *
 * This endpoint is the answer to a defect the eager-minting change created:
 * every link carries a 7-day TTL that now starts at VIDEO ATTACH rather than at
 * a share, so without a creator-reachable mint the owner's "a link on every
 * Ripple row with a video" ruling held for one week per row and then rendered
 * "Review link expired" forever. What is pinned here is exactly the behaviour
 * that makes the feature permanent while keeping each URL short-lived:
 *
 *   EXPIRED -> a DIFFERENT token, with a fresh window (not a revival of the old
 *              one, so anyone turned away at hour 169 stays turned away);
 *   ACTIVE  -> the SAME token and the SAME expiry, because copying must never
 *              kill a URL a brand is already reviewing;
 *   REVOKED -> refused, because an off-switch a copy button can undo is not an
 *              off-switch;
 *   another creator's post -> 404, never 403.
 *
 * Runs the REAL `syncReviewLinkForPost` and the REAL `buildReviewLinkUrl`
 * against a stateful in-memory prisma (same shape as
 * `lib/review-link/__tests__/backfill.test.ts`), so the assertions are about
 * stored rows and real tokens rather than about a spy's arguments.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => {
  const state = { rows: [] as Record<string, unknown>[] };

  const matches = (
    row: Record<string, unknown>,
    where: Record<string, unknown>,
  ) =>
    Object.entries(where).every(([k, v]) => {
      if (v !== null && typeof v === "object") {
        const op = v as Record<string, unknown>;
        if ("not" in op) return row[k] !== op.not;
        throw new Error(`fake prisma: unsupported operator on ${k}`);
      }
      return row[k] === v;
    });

  const prisma = {
    scheduledPost: {
      findFirst: vi.fn(async (args: { where: Record<string, unknown> }) => {
        const row = state.rows.find((r) => matches(r, args.where)) ?? null;
        return row ? { ...row } : null;
      }),
      findUnique: vi.fn(async (args: { where: { id: string } }) => {
        const row = state.rows.find((r) => r.id === args.where.id) ?? null;
        return row ? { ...row } : null;
      }),
      updateMany: vi.fn(
        async (args: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          const hit = state.rows.filter((r) => matches(r, args.where));
          for (const row of hit) Object.assign(row, args.data);
          return { count: hit.length };
        },
      ),
    },
  };

  return {
    state,
    prisma,
    requireSession: vi.fn(),
    checkRateLimit: vi.fn(),
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: h.prisma }));
vi.mock("@/lib/session", () => ({ requireSession: h.requireSession }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: h.checkRateLimit }));

import { NextRequest, NextResponse } from "next/server";
import { POST } from "@/app/api/posts/[id]/review-link/route";
import { REVIEW_TOKEN_RE } from "@/lib/review-link/constants";

const USER_ID = "user-1";
const POST_ID = "post-1";

const params = (id = POST_ID) => ({ params: Promise.resolve({ id }) });
const req = () =>
  new NextRequest(`http://localhost/api/posts/${POST_ID}/review-link`, {
    method: "POST",
  });

function seed(over: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = {
    id: POST_ID,
    userId: USER_ID,
    videoId: "vid-1",
    autoFeedbackOverride: null,
    reviewPublicId: null,
    reviewLinkVideoId: null,
    reviewLinkCreatedAt: null,
    reviewLinkExpiresAt: null,
    reviewLinkRevokedAt: null,
    user: { reviewLinksDisabled: false },
    // Owner 2026-10-23: a link exists only while approval is on.
    creatorRequireApproval: true,
    ...over,
  };
  h.state.rows.push(row);
  return row;
}

const stored = () => h.state.rows.find((r) => r.id === POST_ID)!;

beforeEach(() => {
  vi.clearAllMocks();
  h.state.rows = [];
  h.requireSession.mockResolvedValue({ userId: USER_ID, error: null });
  h.checkRateLimit.mockResolvedValue({ allowed: true, retryAfterSec: 0 });
});

describe("the expired-link dead end this endpoint exists to close", () => {
  it("re-mints an EXPIRED link and hands back a working URL", async () => {
    const dead = "a".repeat(32);
    seed({
      reviewPublicId: dead,
      reviewLinkVideoId: "vid-1",
      reviewLinkExpiresAt: new Date("2020-01-01T00:00:00.000Z"),
    });

    const res = await POST(req(), params());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.outcome).toBe("ROTATED");
    expect(body.reviewLink.state).toBe("ACTIVE");
    // A NEW token, not the old one extended.
    expect(stored().reviewPublicId).not.toBe(dead);
    expect(stored().reviewPublicId).toMatch(REVIEW_TOKEN_RE);
    expect(body.reviewLink.url).toBe(
      `${process.env.NEXT_PUBLIC_APP_URL ?? process.env.NEXTAUTH_URL ?? "https://app.rippleugc.com"}/review/${stored().reviewPublicId}`,
    );
    // ...with a fresh window, which is the entire point.
    expect(
      new Date(body.reviewLink.expiresAt).getTime(),
    ).toBeGreaterThan(Date.now());
  });

  it("mints for a row the backfill never reached (no token at all)", async () => {
    seed();

    const res = await POST(req(), params());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.outcome).toBe("MINTED");
    expect(stored().reviewPublicId).toMatch(REVIEW_TOKEN_RE);
    // Provenance recorded, so the next attach hook KEEPs this token.
    expect(stored().reviewLinkVideoId).toBe("vid-1");
  });
});

describe("a live link is never rotated out from under a brand", () => {
  it("returns the SAME token and the SAME expiry when the link is ACTIVE", async () => {
    const live = "b".repeat(32);
    const expires = new Date(Date.now() + 3 * 86_400_000);
    seed({
      reviewPublicId: live,
      reviewLinkVideoId: "vid-1",
      reviewLinkExpiresAt: expires,
    });

    const res = await POST(req(), params());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.outcome).toBe("KEPT");
    expect(body.reviewLink.url).toBe(
      `${process.env.NEXT_PUBLIC_APP_URL ?? process.env.NEXTAUTH_URL ?? "https://app.rippleugc.com"}/review/${live}`,
    );
    // Not extended either: a live capability's window does not slide because
    // its owner pressed copy again.
    expect(body.reviewLink.expiresAt).toBe(expires.toISOString());
    expect(stored().reviewPublicId).toBe(live);
    expect(stored().reviewLinkExpiresAt).toBe(expires);
  });
});

describe("what this endpoint refuses", () => {
  it("will not resurrect a REVOKED link", async () => {
    const killed = "c".repeat(32);
    seed({
      reviewPublicId: killed,
      reviewLinkVideoId: "vid-1",
      reviewLinkRevokedAt: new Date("2026-07-20T00:00:00.000Z"),
    });

    const res = await POST(req(), params());
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.outcome).toBe("SKIPPED_REVOKED");
    expect(stored().reviewPublicId).toBe(killed);
    expect(stored().reviewLinkRevokedAt).not.toBeNull();
  });

  it("refuses a row with no video — the owner's criterion is a video on the row", async () => {
    seed({ videoId: null });

    const res = await POST(req(), params());
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.outcome).toBe("SKIPPED_NO_VIDEO");
    expect(stored().reviewPublicId).toBeNull();
  });

  it("honours the account-wide kill switch", async () => {
    seed({ user: { reviewLinksDisabled: true } });

    const res = await POST(req(), params());
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.outcome).toBe("SKIPPED_SWITCHED_OFF");
    expect(stored().reviewPublicId).toBeNull();
  });

  it("honours the per-post kill switch", async () => {
    seed({ autoFeedbackOverride: false });

    const res = await POST(req(), params());

    expect(res.status).toBe(409);
    expect(stored().reviewPublicId).toBeNull();
  });
});

describe("approval owns the link (owner 2026-10-23)", () => {
  it("refuses 409 SKIPPED_APPROVAL_OFF and mints nothing while Require approval is off", async () => {
    seed({ creatorRequireApproval: false });
    const res = await POST(req(), params());
    expect(res.status).toBe(409);
    expect((await res.json()).outcome).toBe("SKIPPED_APPROVAL_OFF");
    expect(stored().reviewPublicId).toBeNull();
  });
});

describe("authorization", () => {
  it("404s on another creator's post, and mints nothing", async () => {
    seed({ userId: "someone-else" });

    const res = await POST(req(), params());

    // 404 not 403: post ids under other accounts stay non-enumerable.
    expect(res.status).toBe(404);
    expect(stored().reviewPublicId).toBeNull();
    // The ownership check is the `where`, so the mint path is never entered.
    expect(h.prisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("404s when the post does not exist", async () => {
    const res = await POST(req(), params("nope"));

    expect(res.status).toBe(404);
  });

  it("propagates the session error unchanged when signed out", async () => {
    h.requireSession.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await POST(req(), params());

    expect(res.status).toBe(401);
    expect(h.prisma.scheduledPost.findFirst).not.toHaveBeenCalled();
  });

  it("rate limits before touching the database", async () => {
    h.checkRateLimit.mockResolvedValue({ allowed: false, retryAfterSec: 30 });
    seed();

    const res = await POST(req(), params());

    expect(res.status).toBe(429);
    expect(h.prisma.scheduledPost.findFirst).not.toHaveBeenCalled();
  });
});
