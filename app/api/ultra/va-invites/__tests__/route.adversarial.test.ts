/**
 * ADVERSARIAL TESTS — Ultra Inc 9, AREA invite (independent test-author pass).
 *
 * POST/GET/DELETE /api/ultra/va-invites — the creator-facing collection root
 * relocated off the /api/va/* middleware blanket.
 *
 * Focus: the DB must NEVER store a raw invite token for NEW invites. The only
 * place the raw token may appear is the invite email; both persisted columns
 * (legacy `token` + new `tokenHash`) must carry the SHA-256 hex digest of the
 * exact raw token embedded in that email. Plus realistic negatives: unentitled
 * 403, BRAND 403, self-invite 400, existing-VA 409 — each asserting the
 * ABSENCE of writes/emails — and revoke tenant-scoping.
 *
 * Uses the REAL lib/va/invite-token and REAL lib/email/va-invite (pure string
 * builders) so the raw-token-in-email ↔ digest-at-rest relationship is
 * exercised end to end, not via a mock echoing itself.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { createHash } from "crypto";

const mockRequireSession = vi.hoisted(() => vi.fn());
const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  vaInvite: {
    create: vi.fn(),
    findMany: vi.fn(),
    findFirst: vi.fn(),
    count: vi.fn(),
    update: vi.fn(),
    deleteMany: vi.fn(),
  },
  vaAssignment: { findUnique: vi.fn() },
  // Serializable pending-cap runs count+create in a $transaction; passthrough so
  // the callback sees the same method mocks (the raw-token assertions still hold).
  $transaction: vi.fn(),
}));
const mockEnqueueEmail = vi.hoisted(() =>
  vi.fn(async (_input: unknown) => ({ deduped: false })),
);
const mockCheckRateLimit = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => ({ allowed: true, remaining: 9, retryAfterSec: 0 })),
);

vi.mock("@/lib/session", () => ({ requireSession: () => mockRequireSession() }));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: (input: unknown) => mockEnqueueEmail(input),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => mockCheckRateLimit(...a),
}));

import { GET, POST, DELETE } from "../route";

// ENTITLEMENT (spec Q17): a paying MAX creator, resolved via effectivePlan.
const CREATOR = {
  plan: "MAX",
  trialEndsAt: null,
  stripeSubscriptionId: "sub_live",
  trialDecisionMade: true,
  name: "Cleo Creator",
  email: "creator@own.com",
};

function sha256Hex(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

function postReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/ultra/va-invites", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

function deleteReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/ultra/va-invites", {
    method: "DELETE",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({
    userId: "creator-1",
    session: { user: { role: "CREATOR", email: "creator@own.com" } },
    error: null,
  });
  mockPrisma.user.findUnique.mockResolvedValue(CREATOR);
  mockPrisma.vaAssignment.findUnique.mockResolvedValue(null);
  mockPrisma.vaInvite.findMany.mockResolvedValue([]);
  mockPrisma.vaInvite.findFirst.mockResolvedValue(null); // no same-email dupe
  mockPrisma.vaInvite.count.mockResolvedValue(0); // under the pending cap
  mockCheckRateLimit.mockResolvedValue({ allowed: true, remaining: 9, retryAfterSec: 0 });
  mockPrisma.vaInvite.create.mockImplementation(
    async (args: { data: { vaEmail: string; expiresAt: Date } }) => ({
      id: "inv-new",
      vaEmail: args.data.vaEmail,
      expiresAt: args.data.expiresAt,
    }),
  );
  mockPrisma.vaInvite.deleteMany.mockResolvedValue({ count: 1 });
  mockPrisma.$transaction.mockImplementation(
    async (cb: (tx: typeof mockPrisma) => unknown) => cb(mockPrisma),
  );
});

describe("POST /api/ultra/va-invites — no raw token at rest", () => {
  it("persists ONLY the SHA-256 digest of the raw token that the email carries", async () => {
    const res = await POST(postReq({ email: "va@test.com" }));
    expect(res.status).toBe(200);

    expect(mockPrisma.vaInvite.create).toHaveBeenCalledTimes(1);
    const data = mockPrisma.vaInvite.create.mock.calls[0][0].data as {
      token: string;
      tokenHash: string;
      vaEmail: string;
      creatorUserId: string;
    };

    // Both persisted columns carry the same 64-char lowercase-hex digest.
    expect(data.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(data.token).toBe(data.tokenHash);
    expect(data.creatorUserId).toBe("creator-1");
    expect(data.vaEmail).toBe("va@test.com");

    // The email must contain the raw preimage of EXACTLY that digest.
    expect(mockEnqueueEmail).toHaveBeenCalledTimes(1);
    const email = mockEnqueueEmail.mock.calls[0][0] as {
      to: string;
      html: string;
      messageKey: string;
    };
    expect(email.to).toBe("va@test.com");
    expect(email.messageKey).toBe("va-invite:inv-new");
    const m = email.html.match(/\/va-invite\/([A-Za-z0-9_%-]+)/);
    expect(m).not.toBeNull();
    const rawToken = decodeURIComponent(m![1]);
    expect(sha256Hex(rawToken)).toBe(data.tokenHash);

    // The raw token itself never reaches the DB payload, and the digest is
    // not what was emailed (i.e. token !== its own hash).
    expect(rawToken).not.toBe(data.tokenHash);
    expect(JSON.stringify(mockPrisma.vaInvite.create.mock.calls[0][0])).not.toContain(
      rawToken,
    );
    // And the digest is never leaked into the email link.
    expect(email.html).not.toContain(data.tokenHash);
  });

  it("mints a DIFFERENT token per invite (no static/predictable token)", async () => {
    await POST(postReq({ email: "va1@test.com" }));
    await POST(postReq({ email: "va2@test.com" }));
    const first = mockPrisma.vaInvite.create.mock.calls[0][0].data.tokenHash;
    const second = mockPrisma.vaInvite.create.mock.calls[1][0].data.tokenHash;
    expect(first).not.toBe(second);
  });

  it("403s a creator whose EFFECTIVE plan is below Pro and writes/emails NOTHING", async () => {
    // Column still reads MAX; the trial lapsed undecided so `effectivePlan`
    // resolves FREE. A raw-column gate would wrongly admit this creator.
    mockPrisma.user.findUnique.mockResolvedValue({
      ...CREATOR,
      trialEndsAt: new Date(Date.now() - 86_400_000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    const res = await POST(postReq({ email: "va@test.com" }));
    expect(res.status).toBe(403);
    expect(mockPrisma.vaInvite.create).not.toHaveBeenCalled();
    expect(mockEnqueueEmail).not.toHaveBeenCalled();
  });

  it("403s a BRAND session before any invite write", async () => {
    mockRequireSession.mockResolvedValueOnce({
      userId: "brand-1",
      session: { user: { role: "BRAND", email: "brand@test.com" } },
      error: null,
    });
    const res = await POST(postReq({ email: "va@test.com" }));
    expect(res.status).toBe(403);
    expect(mockPrisma.vaInvite.create).not.toHaveBeenCalled();
    expect(mockEnqueueEmail).not.toHaveBeenCalled();
  });

  it("400s a self-invite (case-insensitive) without writing", async () => {
    const res = await POST(postReq({ email: "Creator@Own.com" }));
    expect(res.status).toBe(400);
    expect(mockPrisma.vaInvite.create).not.toHaveBeenCalled();
    expect(mockEnqueueEmail).not.toHaveBeenCalled();
  });

  it("409s when a VA is already assigned, without creating a second invite", async () => {
    mockPrisma.vaAssignment.findUnique.mockResolvedValue({ id: "as-1" });
    const res = await POST(postReq({ email: "va@test.com" }));
    expect(res.status).toBe(409);
    expect(mockPrisma.vaInvite.create).not.toHaveBeenCalled();
    expect(mockEnqueueEmail).not.toHaveBeenCalled();
  });

  it("400s a malformed email and invalid JSON", async () => {
    expect((await POST(postReq({ email: "not-an-email" }))).status).toBe(400);
    const badJson = new NextRequest("http://localhost/api/ultra/va-invites", {
      method: "POST",
      body: "{nope",
      headers: { "content-type": "application/json" },
    });
    expect((await POST(badJson)).status).toBe(400);
    expect(mockPrisma.vaInvite.create).not.toHaveBeenCalled();
  });

  it("passes through the 401 for an unauthenticated caller (no user lookups)", async () => {
    const { NextResponse } = await import("next/server");
    mockRequireSession.mockResolvedValueOnce({
      userId: null,
      session: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await POST(postReq({ email: "va@test.com" }));
    expect(res.status).toBe(401);
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
  });
});

describe("GET /api/ultra/va-invites — list never exposes token material", () => {
  it("selects only non-secret columns and scopes to the caller's pending invites", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const args = mockPrisma.vaInvite.findMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
      select: Record<string, unknown>;
    };
    expect(args.where.creatorUserId).toBe("creator-1");
    expect(args.where.acceptedAt).toBeNull();
    expect(args.select).toEqual({
      id: true,
      vaEmail: true,
      expiresAt: true,
      createdAt: true,
    });
    expect(args.select.token).toBeUndefined();
    expect(args.select.tokenHash).toBeUndefined();
  });

  it("only lists PENDING, UNEXPIRED invites (expiresAt gt now)", async () => {
    await GET();
    const where = mockPrisma.vaInvite.findMany.mock.calls[0][0].where as {
      expiresAt: { gt: Date };
    };
    expect(where.expiresAt.gt).toBeInstanceOf(Date);
    expect(where.expiresAt.gt.getTime()).toBeLessThanOrEqual(Date.now());
    expect(where.expiresAt.gt.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });
});

describe("DELETE /api/ultra/va-invites — revoke is tenant-scoped", () => {
  it("deletes ONLY {id, creatorUserId: caller, acceptedAt: null}", async () => {
    const res = await DELETE(deleteReq({ inviteId: "inv-1" }));
    expect(res.status).toBe(200);
    expect(mockPrisma.vaInvite.deleteMany).toHaveBeenCalledWith({
      where: { id: "inv-1", creatorUserId: "creator-1", acceptedAt: null },
    });
  });

  it("404s a cross-tenant / already-accepted revoke (count 0) — no unscoped fallback", async () => {
    mockPrisma.vaInvite.deleteMany.mockResolvedValue({ count: 0 });
    const res = await DELETE(deleteReq({ inviteId: "someone-elses-invite" }));
    expect(res.status).toBe(404);
    expect(mockPrisma.vaInvite.deleteMany).toHaveBeenCalledTimes(1);
  });

  it("400s a missing inviteId without touching the DB", async () => {
    const res = await DELETE(deleteReq({}));
    expect(res.status).toBe(400);
    expect(mockPrisma.vaInvite.deleteMany).not.toHaveBeenCalled();
  });
});
