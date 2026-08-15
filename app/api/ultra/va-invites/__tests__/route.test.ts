import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { hashInviteToken } from "@/lib/va/invite-token";
import {
  activeTrialPlanFields,
  ENTITLED_PLAN_FIELDS,
  ENTITLED_PRO_PLAN_FIELDS,
} from "@/lib/va/__tests__/fixtures/managed-fulfilment";

const mockRequireSession = vi.hoisted(() => vi.fn());
const mockEnqueue = vi.hoisted(() =>
  vi.fn(
    async (
      _input: { messageKey: string; to: string; subject: string; html: string },
      _tx?: unknown,
    ) => ({
      outboxId: "o1",
      deduped: false,
    }),
  ),
);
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
  // The serializable pending-cap runs count+create inside a $transaction; the
  // passthrough hands the callback the same method mocks so the existing
  // per-method assertions (count where, create data) still hold.
  $transaction: vi.fn(),
}));
const mockAcceptUrl = vi.hoisted(() => vi.fn((t: string) => `https://app.test/va-invite/${t}`));
const mockCheckRateLimit = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => ({ allowed: true, remaining: 9, retryAfterSec: 0 })),
);

vi.mock("@/lib/session", () => ({ requireSession: () => mockRequireSession() }));
vi.mock("@/lib/email/outbox", () => ({ enqueueEmail: mockEnqueue }));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => mockCheckRateLimit(...a),
}));
vi.mock("@/lib/email/va-invite", () => ({
  // html carries the acceptUrl verbatim so tests can recover the raw token.
  buildVaInviteEmail: (i: { acceptUrl: string }) => ({ subject: "s", html: i.acceptUrl }),
  vaInviteMessageKey: (id: string) => `va-invite:${id}`,
  vaInviteAcceptUrl: (t: string) => mockAcceptUrl(t),
}));

import { POST, GET, DELETE } from "../route";

function postReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/ultra/va-invites", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function deleteReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/ultra/va-invites", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({
    userId: "creator-1",
    session: { user: { role: "CREATOR" } },
    error: null,
  });
  // ENTITLEMENT, not the deleted ULTRA tier (spec Q17: "I just want to
  // implement it in Pro and Max"). A paying MAX creator may invite a VA.
  mockPrisma.user.findUnique.mockResolvedValue({
    plan: "MAX",
    trialEndsAt: null,
    stripeSubscriptionId: "sub_live",
    trialDecisionMade: true,
    name: "Creator",
    email: "c@test.com",
  });
  mockPrisma.vaAssignment.findUnique.mockResolvedValue(null);
  mockPrisma.vaInvite.findFirst.mockResolvedValue(null); // no same-email dupe
  mockPrisma.vaInvite.count.mockResolvedValue(0); // under the pending cap
  mockCheckRateLimit.mockResolvedValue({ allowed: true, remaining: 9, retryAfterSec: 0 });
  mockPrisma.$transaction.mockImplementation(
    async (cb: (tx: typeof mockPrisma) => unknown) => cb(mockPrisma),
  );
});

describe("POST /api/ultra/va-invites", () => {
  it("rejects a creator whose EFFECTIVE plan is below Pro", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      // A LAPSED trial: the column still reads MAX (registration never
      // auto-downgrades) but `effectivePlan` resolves FREE. This is the case a
      // RAW-column gate would wrongly admit — 135 of production's 140 MAX rows
      // are trial-created.
      plan: "MAX",
      trialEndsAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
      name: "Creator",
      email: "c@test.com",
    });
    const res = await POST(postReq({ email: "va@test.com" }));
    expect(res.status).toBe(403);
    expect(mockPrisma.vaInvite.create).not.toHaveBeenCalled();
  });

  it("rejects BRAND sessions", async () => {
    mockRequireSession.mockResolvedValueOnce({
      userId: "brand-1",
      session: { user: { role: "BRAND" } },
      error: null,
    });
    const res = await POST(postReq({ email: "va@test.com" }));
    expect(res.status).toBe(403);
  });

  it("rejects self-invite", async () => {
    const res = await POST(postReq({ email: "c@test.com" }));
    expect(res.status).toBe(400);
    expect(mockPrisma.vaInvite.create).not.toHaveBeenCalled();
  });

  it("409s when a VA is already assigned", async () => {
    mockPrisma.vaAssignment.findUnique.mockResolvedValue({ id: "assign-1" });
    const res = await POST(postReq({ email: "va@test.com" }));
    expect(res.status).toBe(409);
    expect(mockPrisma.vaInvite.create).not.toHaveBeenCalled();
  });

  it("creates invite and enqueues email", async () => {
    mockPrisma.vaAssignment.findUnique.mockResolvedValue(null);
    mockPrisma.vaInvite.create.mockResolvedValue({
      id: "inv1",
      vaEmail: "va@test.com",
      expiresAt: new Date("2026-07-15"),
    });
    const res = await POST(postReq({ email: "va@test.com" }));
    expect(res.status).toBe(200);
    expect(mockEnqueue.mock.calls[0]?.[0]?.messageKey).toBe("va-invite:inv1");
    const body = await res.json();
    // The response never leaks the token in ANY form.
    expect(JSON.stringify(body)).not.toContain("token");
  });

  it("stores ONLY the SHA-256 digest — never the raw emailed token", async () => {
    mockPrisma.vaAssignment.findUnique.mockResolvedValue(null);
    mockPrisma.vaInvite.create.mockResolvedValue({
      id: "inv1",
      vaEmail: "va@test.com",
      expiresAt: new Date("2026-07-15"),
    });
    const res = await POST(postReq({ email: "va@test.com" }));
    expect(res.status).toBe(200);

    const createData = mockPrisma.vaInvite.create.mock.calls[0][0].data;
    // Both columns carry the same 64-hex digest.
    expect(createData.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(createData.token).toBe(createData.tokenHash);

    // The EMAIL got the raw preimage of exactly that digest.
    const rawToken = mockAcceptUrl.mock.calls[0][0];
    expect(rawToken).toMatch(/^[A-Za-z0-9_-]{32}$/); // base64url, not hex
    expect(rawToken).not.toBe(createData.token);
    expect(hashInviteToken(rawToken)).toBe(createData.tokenHash);
    expect(mockEnqueue.mock.calls[0]?.[0]?.html).toContain(rawToken);
  });

  it("(VA-2 c) 429s when the per-creator rate limit is tripped — no invite row, no email", async () => {
    mockCheckRateLimit.mockResolvedValue({ allowed: false, remaining: 0, retryAfterSec: 120 });
    const res = await POST(postReq({ email: "va@test.com" }));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("120");
    expect(mockPrisma.vaInvite.create).not.toHaveBeenCalled();
    expect(mockPrisma.vaInvite.update).not.toHaveBeenCalled();
    expect(mockEnqueue).not.toHaveBeenCalled();
    // Keyed per creator.
    expect(mockCheckRateLimit).toHaveBeenCalledWith(
      "va-invite:creator-1",
      expect.objectContaining({ maxRequests: expect.any(Number), windowSec: expect.any(Number) }),
    );
  });

  it("(VA-2 c) requests the limiter FAIL-CLOSED (denies on Redis outage)", async () => {
    // The re-send path bypasses the pending cap (it rotates, never inserts), so
    // the limiter is the ONLY backstop against token-rotating email spam — it must
    // fail closed. Assert the route asks the limiter to deny when Redis is down.
    mockPrisma.vaInvite.create.mockResolvedValue({
      id: "inv1",
      vaEmail: "va@test.com",
      expiresAt: new Date("2026-07-15"),
    });
    await POST(postReq({ email: "va@test.com" }));
    expect(mockCheckRateLimit).toHaveBeenCalledWith(
      "va-invite:creator-1",
      expect.objectContaining({ failClosed: true }),
    );
  });

  it("(VA-2 a) 409s the 6th pending invite (cap 5) — no new row, no email", async () => {
    mockPrisma.vaInvite.count.mockResolvedValue(5); // already at the cap
    const res = await POST(postReq({ email: "brand-new@test.com" }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/pending VA invites/i);
    expect(mockPrisma.vaInvite.create).not.toHaveBeenCalled();
    expect(mockEnqueue).not.toHaveBeenCalled();
    // The cap counts only unexpired, unaccepted invites for THIS creator.
    expect(mockPrisma.vaInvite.count).toHaveBeenCalledWith({
      where: { creatorUserId: "creator-1", acceptedAt: null, expiresAt: { gt: expect.any(Date) } },
    });
  });

  it("(VA-2 a) under the cap a fresh email still mints normally", async () => {
    mockPrisma.vaInvite.count.mockResolvedValue(4); // one slot left
    mockPrisma.vaInvite.create.mockResolvedValue({
      id: "inv1",
      vaEmail: "va@test.com",
      expiresAt: new Date("2026-07-15"),
    });
    const res = await POST(postReq({ email: "va@test.com" }));
    expect(res.status).toBe(200);
    expect(mockPrisma.vaInvite.create).toHaveBeenCalledTimes(1);
    // The cap read + insert run inside ONE serializable tx (no count-then-create
    // race window) — a plain sequential count+create would leave the gap open.
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    const opts = mockPrisma.$transaction.mock.calls[0][1];
    expect(opts?.isolationLevel).toBe("Serializable");
  });

  it("(VA-2 a) cap holds under a concurrent insert — serialization conflict → 409, no email", async () => {
    mockPrisma.vaInvite.count.mockResolvedValue(4); // under the cap at read time
    // A racing send committed the 5th row first; our serializable insert loses
    // the race and aborts with a 40001 (Prisma P2034). The route must NOT admit
    // an over-cap row nor send an email — it maps the conflict to a retryable 409.
    mockPrisma.vaInvite.create.mockRejectedValue({ code: "P2034" });
    const res = await POST(postReq({ email: "brand-new@test.com" }));
    expect(res.status).toBe(409);
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it("(VA-2 b) a same-email pending invite is RE-SENT (rotated token, refreshed expiry) — NO new row", async () => {
    mockPrisma.vaInvite.findFirst.mockResolvedValue({ id: "inv-existing" });
    mockPrisma.vaInvite.update.mockResolvedValue({
      id: "inv-existing",
      vaEmail: "va@test.com",
      expiresAt: new Date("2026-07-20"),
    });
    const res = await POST(postReq({ email: "va@test.com" }));
    expect(res.status).toBe(200);

    // No NEW invite row; the existing one is rotated instead.
    expect(mockPrisma.vaInvite.create).not.toHaveBeenCalled();
    expect(mockPrisma.vaInvite.count).not.toHaveBeenCalled(); // cap is not consulted on a re-send
    const upd = mockPrisma.vaInvite.update.mock.calls[0][0];
    expect(upd.where).toEqual({ id: "inv-existing" });
    // Token rotated (both columns), expiry refreshed — the raw token is
    // unrecoverable from the stored hash, so a working link needs a fresh one.
    expect(upd.data.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(upd.data.token).toBe(upd.data.tokenHash);
    expect(upd.data.expiresAt).toBeInstanceOf(Date);

    // The re-send actually goes out under a DISTINCT messageKey (the outbox
    // dedupes on messageKey — the original send's key would be swallowed).
    expect(mockEnqueue).toHaveBeenCalledTimes(1);
    const emailKey = mockEnqueue.mock.calls[0][0].messageKey;
    expect(emailKey).toContain("va-invite:inv-existing");
    expect(emailKey).not.toBe("va-invite:inv-existing");
    // The response shape is the same 200 { invite } as a fresh mint.
    const body = await res.json();
    expect(body.invite.id).toBe("inv-existing");
  });

  it("(G3) re-send: a THROWING outbox insert ROLLS BACK the token rotation — old link stays valid, no rotated-but-unsent invite", async () => {
    mockPrisma.vaInvite.findFirst.mockResolvedValue({ id: "inv-existing" });

    // Model tx atomicity: the rotation is STAGED inside the callback and only
    // COMMITTED if the whole callback (rotation + enqueue) resolves. A thrown
    // enqueue leaves the committed hash untouched — the real DB would roll back.
    let committedTokenHash = "ORIGINAL_HASH_do_not_rotate";
    let stagedTokenHash: string | undefined;
    const txUpdate = vi.fn(
      async ({ data }: { data: { tokenHash: string } }) => {
        stagedTokenHash = data.tokenHash;
        return {
          id: "inv-existing",
          vaEmail: "va@test.com",
          expiresAt: new Date("2026-07-20"),
        };
      },
    );
    mockPrisma.$transaction.mockImplementation(
      async (cb: (tx: typeof mockPrisma) => unknown) => {
        const tx = {
          ...mockPrisma,
          vaInvite: { ...mockPrisma.vaInvite, update: txUpdate },
        };
        const result = await cb(tx); // rejects if enqueue throws → no commit
        committedTokenHash = stagedTokenHash ?? committedTokenHash;
        return result;
      },
    );

    // The outbox insert fails mid-transaction (e.g. a DB error).
    mockEnqueue.mockRejectedValueOnce(new Error("EmailOutbox insert failed"));

    // The handler surfaces the failure (framework → 5xx). Critically, the token
    // rotation is NOT committed, so the recipient's original link still resolves.
    await expect(POST(postReq({ email: "va@test.com" }))).rejects.toThrow(
      /EmailOutbox insert failed/,
    );
    expect(committedTokenHash).toBe("ORIGINAL_HASH_do_not_rotate");
    // It DID attempt a fresh rotation inside the tx (proving the enqueue rode the
    // SAME tx), but the commit was gated on the enqueue, which threw.
    expect(stagedTokenHash).toMatch(/^[0-9a-f]{64}$/);
    // enqueue was invoked with the tx client as its 2nd argument (atomic path).
    expect(mockEnqueue.mock.calls[0]?.[1]).toBeDefined();
  });

  it("(VA-2 b) dedupe is scoped to unexpired + unaccepted invites for THIS address", async () => {
    mockPrisma.vaInvite.findFirst.mockResolvedValue(null);
    mockPrisma.vaInvite.count.mockResolvedValue(0);
    mockPrisma.vaInvite.create.mockResolvedValue({
      id: "inv1",
      vaEmail: "va@test.com",
      expiresAt: new Date("2026-07-15"),
    });
    await POST(postReq({ email: "va@test.com" }));
    const findFirstWhere = mockPrisma.vaInvite.findFirst.mock.calls[0][0].where;
    expect(findFirstWhere).toEqual({
      creatorUserId: "creator-1",
      vaEmail: "va@test.com",
      acceptedAt: null,
      expiresAt: { gt: expect.any(Date) },
    });
  });
});

describe("ENTITLEMENT — trial vs paid (site: requireUltraCreator)", () => {
  it("a user on an ACTIVE TRIAL is refused a VA (a trial would give away real human labour)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      ...activeTrialPlanFields(),
      name: "Trial Creator",
      email: "trial@test.com",
    });
    const res = await POST(postReq({ email: "va@test.com" }));
    expect(res.status).toBe(403);
    expect(mockPrisma.vaInvite.create).not.toHaveBeenCalled();
  });

  it("a genuinely paid MAX user is still admitted (control)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      ...ENTITLED_PLAN_FIELDS,
      name: "Creator",
      email: "c@test.com",
    });
    mockPrisma.vaInvite.create.mockResolvedValue({
      id: "inv1",
      vaEmail: "va@test.com",
      expiresAt: new Date("2026-07-15"),
    });
    const res = await POST(postReq({ email: "va@test.com" }));
    expect(res.status).toBe(200);
  });

  it("a genuinely paid PRO user is still admitted (control)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      ...ENTITLED_PRO_PLAN_FIELDS,
      name: "Creator",
      email: "c@test.com",
    });
    mockPrisma.vaInvite.create.mockResolvedValue({
      id: "inv1",
      vaEmail: "va@test.com",
      expiresAt: new Date("2026-07-15"),
    });
    const res = await POST(postReq({ email: "va@test.com" }));
    expect(res.status).toBe(200);
  });
});

describe("GET /api/ultra/va-invites", () => {
  it("lists pending invites without token fields", async () => {
    mockPrisma.vaInvite.findMany.mockResolvedValue([
      { id: "inv1", vaEmail: "va@test.com", expiresAt: new Date("2026-07-15"), createdAt: new Date("2026-07-08") },
    ]);
    mockPrisma.vaAssignment.findUnique.mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.invites).toHaveLength(1);
    expect(body.assignedVa).toBeNull();
    expect(JSON.stringify(body)).not.toContain("token");
    // Select never asks the DB for token columns.
    const select = mockPrisma.vaInvite.findMany.mock.calls[0][0].select;
    expect(select.token).toBeUndefined();
    expect(select.tokenHash).toBeUndefined();
  });

  it("rejects a creator whose EFFECTIVE plan is below Pro", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      // A LAPSED trial: the column still reads MAX (registration never
      // auto-downgrades) but `effectivePlan` resolves FREE. This is the case a
      // RAW-column gate would wrongly admit — 135 of production's 140 MAX rows
      // are trial-created.
      plan: "MAX",
      trialEndsAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
      name: "Creator",
      email: "c@test.com",
    });
    const res = await GET();
    expect(res.status).toBe(403);
  });
});

describe("DELETE /api/ultra/va-invites (revoke)", () => {
  it("revokes a pending invite scoped to the caller", async () => {
    mockPrisma.vaInvite.deleteMany.mockResolvedValue({ count: 1 });
    const res = await DELETE(deleteReq({ inviteId: "inv1" }));
    expect(res.status).toBe(200);
    expect(mockPrisma.vaInvite.deleteMany).toHaveBeenCalledWith({
      where: { id: "inv1", creatorUserId: "creator-1", acceptedAt: null },
    });
  });

  it("404s when the invite belongs to someone else or is already accepted", async () => {
    mockPrisma.vaInvite.deleteMany.mockResolvedValue({ count: 0 });
    const res = await DELETE(deleteReq({ inviteId: "someone-elses" }));
    expect(res.status).toBe(404);
  });

  it("400s on a missing inviteId", async () => {
    const res = await DELETE(deleteReq({}));
    expect(res.status).toBe(400);
    expect(mockPrisma.vaInvite.deleteMany).not.toHaveBeenCalled();
  });

  it("rejects a creator whose EFFECTIVE plan is below Pro", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      // A LAPSED trial: the column still reads MAX (registration never
      // auto-downgrades) but `effectivePlan` resolves FREE. This is the case a
      // RAW-column gate would wrongly admit — 135 of production's 140 MAX rows
      // are trial-created.
      plan: "MAX",
      trialEndsAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
      name: "Creator",
      email: "c@test.com",
    });
    const res = await DELETE(deleteReq({ inviteId: "inv1" }));
    expect(res.status).toBe(403);
    expect(mockPrisma.vaInvite.deleteMany).not.toHaveBeenCalled();
  });
});
