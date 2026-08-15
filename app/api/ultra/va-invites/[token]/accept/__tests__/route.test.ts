import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { createHash } from "crypto";
import {
  activeTrialPlanFields,
  ENTITLED_PRO_PLAN_FIELDS,
} from "@/lib/va/__tests__/fixtures/managed-fulfilment";

const mockRequireSession = vi.hoisted(() => vi.fn());
const mockTx = vi.hoisted(() => ({
  vaInvite: { findUnique: vi.fn(), updateMany: vi.fn() },
  vaAssignment: { findUnique: vi.fn(), count: vi.fn(), create: vi.fn() },
  vaProfile: { findUnique: vi.fn() },
  user: { findUnique: vi.fn() },
  brandTeamMember: { findFirst: vi.fn() },
}));
const mockPrisma = vi.hoisted(() => ({
  $transaction: vi.fn(async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx)),
}));
// Split helper: the /va seat is now attached INSIDE the tx; the added-email is
// the only post-commit best-effort side effect.
type AttachResult =
  | { status: "added" | "already-member"; memberId: string }
  | { status: "role-conflict"; memberId: string; existingRole: string };
const mockAttach = vi.hoisted(() =>
  vi.fn(
    async (_tx: unknown, _params: unknown): Promise<AttachResult> => ({
      status: "added",
      memberId: "m1",
    }),
  ),
);
const mockNotifyAdded = vi.hoisted(() => vi.fn(async (_input: unknown) => true));

vi.mock("@/lib/session", () => ({ requireSession: () => mockRequireSession() }));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/team/provision", () => ({
  attachTeamMemberTx: (...a: unknown[]) => mockAttach(...(a as [unknown, unknown])),
  notifyTeamMemberAdded: (input: unknown) => mockNotifyAdded(input),
}));
vi.mock("@prisma/client", () => ({ Prisma: { TransactionIsolationLevel: { Serializable: "Serializable" } } }));

import { POST } from "../route";

const RAW_TOKEN = "rawEmailedToken_abc123";
const RAW_TOKEN_HASH = createHash("sha256")
  .update(RAW_TOKEN, "utf8")
  .digest("hex");

const invite = {
  id: "inv1",
  token: RAW_TOKEN_HASH,
  tokenHash: RAW_TOKEN_HASH,
  vaEmail: "va@test.com",
  creatorUserId: "creator-1",
  expiresAt: new Date(Date.now() + 86400000),
  acceptedAt: null,
  creator: {
    id: "creator-1",
    // ENTITLEMENT (spec Q17): a paying MAX creator, resolved via effectivePlan.
    plan: "MAX",
    trialEndsAt: null,
    stripeSubscriptionId: "sub_live",
    trialDecisionMade: true,
    brandId: "brand-1",
    name: "Creator",
  },
};

function accept(token = RAW_TOKEN) {
  return POST(new NextRequest("http://localhost", { method: "POST" }), {
    params: Promise.resolve({ token }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({
    userId: "va-1",
    session: { user: { role: "CREATOR", email: "va@test.com" } },
    error: null,
  });
  // The mock DB resolves ONLY the stored hash — mirrors the unique tokenHash
  // index. A route querying with the raw token would find nothing.
  mockTx.vaInvite.findUnique.mockImplementation(
    async (args: { where: { tokenHash?: string; token?: string } }) =>
      args.where.tokenHash === RAW_TOKEN_HASH ? invite : null,
  );
  mockTx.vaAssignment.findUnique.mockResolvedValue(null);
  mockTx.vaAssignment.count.mockResolvedValue(0);
  // Default: no profile row → resolveVaMaxCreators(null) === default cap (3).
  mockTx.vaProfile.findUnique.mockResolvedValue(null);
  mockTx.brandTeamMember.findFirst.mockResolvedValue(null);
  mockTx.vaInvite.updateMany.mockResolvedValue({ count: 1 });
  mockTx.user.findUnique.mockResolvedValue({ brandName: "Acme", name: "Acme", orgType: "BRAND" });
  mockAttach.mockResolvedValue({ status: "added", memberId: "m1" });
  mockNotifyAdded.mockResolvedValue(true);
});

describe("POST /api/ultra/va-invites/[token]/accept", () => {
  it("a creator on an ACTIVE TRIAL is refused a VA at accept-time (a trial would give away real human labour)", async () => {
    mockTx.vaInvite.findUnique.mockImplementation(
      async (args: { where: { tokenHash?: string; token?: string } }) =>
        args.where.tokenHash === RAW_TOKEN_HASH
          ? { ...invite, creator: { ...invite.creator, ...activeTrialPlanFields() } }
          : null,
    );
    const res = await accept();
    expect(res.status).toBe(410);
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
  });

  it("a genuinely paid PRO creator's invite is still accepted (control)", async () => {
    mockTx.vaInvite.findUnique.mockImplementation(
      async (args: { where: { tokenHash?: string; token?: string } }) =>
        args.where.tokenHash === RAW_TOKEN_HASH
          ? { ...invite, creator: { ...invite.creator, ...ENTITLED_PRO_PLAN_FIELDS } }
          : null,
    );
    const res = await accept();
    expect(res.status).toBe(200);
    expect(mockTx.vaAssignment.create).toHaveBeenCalledWith({
      data: { vaUserId: "va-1", creatorUserId: "creator-1" },
    });
  });

  it("looks up by SHA-256 of the URL token, never by the raw value", async () => {
    const res = await accept();
    expect(res.status).toBe(200);
    const where = mockTx.vaInvite.findUnique.mock.calls[0][0].where;
    expect(where).toEqual({ tokenHash: RAW_TOKEN_HASH });
    expect(where.token).toBeUndefined();
  });

  it("accepts an OUTSTANDING pre-migration emailed link (backfilled hash)", async () => {
    const res = await accept(RAW_TOKEN);
    expect(res.status).toBe(200);
    expect(mockTx.vaAssignment.create).toHaveBeenCalledWith({
      data: { vaUserId: "va-1", creatorUserId: "creator-1" },
    });
  });

  it("404s the STORED hash itself (a DB leak is not replayable)", async () => {
    const res = await accept(RAW_TOKEN_HASH);
    expect(res.status).toBe(404);
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
  });

  it("rejects wrong email with 403 and consumes nothing", async () => {
    mockRequireSession.mockResolvedValueOnce({
      userId: "va-1",
      session: { user: { role: "CREATOR", email: "other@test.com" } },
      error: null,
    });
    const res = await accept();
    expect(res.status).toBe(403);
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
  });

  it("creates assignment AND provisions the /va seat IN THE SAME TX, then emails", async () => {
    const res = await accept();
    expect(res.status).toBe(200);
    expect(mockTx.vaAssignment.create).toHaveBeenCalledWith({
      data: { vaUserId: "va-1", creatorUserId: "creator-1" },
    });
    // Seat attach runs inside the tx — asserted by being handed the tx client.
    expect(mockAttach).toHaveBeenCalledTimes(1);
    expect(mockAttach).toHaveBeenCalledWith(mockTx, {
      orgId: "brand-1",
      userId: "va-1",
      role: "VA",
    });
    expect(mockTx.vaInvite.updateMany).toHaveBeenCalledTimes(1);
    // Post-commit best-effort notification (a new seat was created).
    expect(mockNotifyAdded).toHaveBeenCalledTimes(1);
    expect(mockNotifyAdded).toHaveBeenCalledWith({
      to: "va@test.com",
      orgId: "brand-1",
      orgName: "Acme",
      orgKind: "BRAND",
    });
  });

  it("CONSUMES the invite but does NOT re-email on a same-VA success path where the seat already exists", async () => {
    // Same VA already holds the creator (admin pre-assigned before the invite
    // was accepted); the seat is already present.
    mockTx.vaAssignment.findUnique.mockResolvedValueOnce({ vaUserId: "va-1" });
    mockAttach.mockResolvedValueOnce({ status: "already-member", memberId: "m1" });
    const res = await accept();
    expect(res.status).toBe(200);
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
    // The invite MUST be consumed on this success path: otherwise it stays
    // acceptedAt:null — listed, revocable, and token-valid until expiry.
    expect(mockTx.vaInvite.updateMany).toHaveBeenCalledTimes(1);
    expect(mockTx.vaInvite.updateMany).toHaveBeenCalledWith({
      where: { id: "inv1", acceptedAt: null },
      data: { acceptedAt: expect.any(Date) },
    });
    // Self-heal still ensures the seat, but no duplicate email (seat existed).
    expect(mockAttach).toHaveBeenCalledWith(mockTx, {
      orgId: "brand-1",
      userId: "va-1",
      role: "VA",
    });
    expect(mockNotifyAdded).not.toHaveBeenCalled();
  });

  it("same-VA success path 409s when the acceptedAt claim is LOST to a concurrent accept (count 0)", async () => {
    // Admin pre-assigned this VA; a concurrent accept consumed the invite
    // between our read and the guarded claim. count 0 → 409, tx rolls back.
    mockTx.vaAssignment.findUnique.mockResolvedValueOnce({ vaUserId: "va-1" });
    mockTx.vaInvite.updateMany.mockResolvedValueOnce({ count: 0 });
    const res = await accept();
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/already accepted/i);
    // No post-commit email on a lost claim.
    expect(mockNotifyAdded).not.toHaveBeenCalled();
  });

  it("409s BEFORE consuming when the creator has no brand org (invite stays retryable)", async () => {
    mockTx.vaInvite.findUnique.mockResolvedValue({
      ...invite,
      creator: { ...invite.creator, brandId: null },
    });
    const res = await accept();
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toContain("no brand organization");
    // NOTHING was consumed, created, or provisioned.
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
    expect(mockAttach).not.toHaveBeenCalled();
  });

  it("409s + consumes nothing when the assigned org VANISHED in-tx", async () => {
    mockTx.user.findUnique.mockResolvedValueOnce(null);
    const res = await accept();
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/no longer available/i);
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
    expect(mockAttach).not.toHaveBeenCalled();
  });

  it("team-seat P2002 insert race → retryable 409 and the invite is NOT consumed (rolls back)", async () => {
    mockAttach.mockRejectedValueOnce(
      Object.assign(new Error("unique constraint"), { code: "P2002" }),
    );
    const res = await accept();
    // A unique-constraint RACE inside the tx maps to a retryable 409.
    expect(res.status).toBe(409);
    // The invite claim runs AFTER the attach, so it never fired — the invite
    // stays unconsumed and the whole tx rolls back (VaAssignment discarded).
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
    expect(mockNotifyAdded).not.toHaveBeenCalled();
  });

  it("NON-retryable failure (real DB outage) → 500, not a lying 'try again' 409; nothing consumed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockAttach.mockRejectedValueOnce(new Error("connection refused"));
    const res = await accept();
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toMatch(/something went wrong/i);
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
    expect(mockNotifyAdded).not.toHaveBeenCalled();
  });

  it("P2034 serialization conflict from the tx → retryable 409", async () => {
    mockPrisma.$transaction.mockRejectedValueOnce(
      Object.assign(new Error("could not serialize access"), { code: "P2034" }),
    );
    const res = await accept();
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/try again/i);
    expect(mockNotifyAdded).not.toHaveBeenCalled();
  });

  it("MANAGER-seat member accepting a VA invite → fail-closed 409, invite NOT consumed, no email", async () => {
    // The invited account already staffs the org as MANAGER: the schema
    // allows one seat per (org, user), requireVa needs role "VA", and the
    // role must never be silently rewritten — so the accept fails closed
    // BEFORE the invite claim and the link stays retryable.
    mockAttach.mockResolvedValueOnce({
      status: "role-conflict",
      memberId: "m1",
      existingRole: "MANAGER",
    });
    const res = await accept();
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toContain("MANAGER");
    expect(body.error).toMatch(/different staff role/i);
    // The claim runs after the attach — the thrown AcceptError aborts the tx,
    // so the invite was never consumed and the VaAssignment rolls back.
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
    expect(mockNotifyAdded).not.toHaveBeenCalled();
  });

  it("idempotent re-accept self-heal ALSO fails closed on a different-role seat (409, no email)", async () => {
    mockTx.vaAssignment.findUnique.mockResolvedValueOnce({ vaUserId: "va-1" });
    mockAttach.mockResolvedValueOnce({
      status: "role-conflict",
      memberId: "m1",
      existingRole: "EDITOR",
    });
    const res = await accept();
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toContain("EDITOR");
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
    expect(mockNotifyAdded).not.toHaveBeenCalled();
  });

  it("410s an expired invite without consuming it", async () => {
    mockTx.vaInvite.findUnique.mockResolvedValue({
      ...invite,
      expiresAt: new Date(Date.now() - 1000),
    });
    const res = await accept();
    expect(res.status).toBe(410);
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
  });

  it("410s an already-accepted invite", async () => {
    mockTx.vaInvite.findUnique.mockResolvedValue({
      ...invite,
      acceptedAt: new Date(),
    });
    const res = await accept();
    expect(res.status).toBe(410);
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
  });

  it("410s when the creator's entitlement lapsed", async () => {
    mockTx.vaInvite.findUnique.mockResolvedValue({
      ...invite,
      creator: {
        ...invite.creator,
        // Column still MAX; the trial lapsed undecided so `effectivePlan`
        // resolves FREE. A raw-column gate would let this VA land anyway.
        trialEndsAt: new Date(Date.now() - 86_400_000),
        stripeSubscriptionId: null,
        trialDecisionMade: false,
      },
    });
    const res = await accept();
    expect(res.status).toBe(410);
  });

  it("403s BRAND sessions", async () => {
    mockRequireSession.mockResolvedValueOnce({
      userId: "brand-1",
      session: { user: { role: "BRAND", email: "va@test.com" } },
      error: null,
    });
    const res = await accept();
    expect(res.status).toBe(403);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("409s at the VA creator cap without creating an assignment", async () => {
    mockTx.vaAssignment.count.mockResolvedValue(3);
    const res = await accept();
    expect(res.status).toBe(409);
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
    expect(mockAttach).not.toHaveBeenCalled();
  });

  it("honors a RAISED per-VA cap: a VA with maxCreators=5 holding 4 can still accept (not the constant 3)", async () => {
    // Under the old hard-coded cap of 3 this would 409 at count 4 — the raised
    // per-VA maxCreators must let it through and consume the invite.
    mockTx.vaProfile.findUnique.mockResolvedValue({ maxCreators: 5 });
    mockTx.vaAssignment.count.mockResolvedValue(4);
    const res = await accept();
    expect(res.status).toBe(200);
    expect(mockTx.vaAssignment.create).toHaveBeenCalledWith({
      data: { vaUserId: "va-1", creatorUserId: "creator-1" },
    });
    expect(mockTx.vaInvite.updateMany).toHaveBeenCalledTimes(1);
    // The cap check read the VA's OWN profile inside the tx.
    expect(mockTx.vaProfile.findUnique).toHaveBeenCalledWith({
      where: { vaUserId: "va-1" },
      select: { maxCreators: true },
    });
  });

  it("enforces a LOWERED per-VA cap: a VA at maxCreators=2 holding 2 is 409'd and the invite is NOT consumed", async () => {
    mockTx.vaProfile.findUnique.mockResolvedValue({ maxCreators: 2 });
    mockTx.vaAssignment.count.mockResolvedValue(2);
    const res = await accept();
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("A VA can manage at most 2 creators");
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
    // 409-before-consume: the invite stays retryable.
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
    expect(mockAttach).not.toHaveBeenCalled();
  });

  it("(S5) 409s BEFORE any write when the invitee already holds a VA seat in a DIFFERENT org", async () => {
    // A single shared cross-org probe (role in VA/EDITOR/HEAD_EDITOR, brandId !=
    // this org) finds the org-B VA seat. requireVa would resolve only the OLDEST
    // VA org, making org-B work invisible AND burning the single VA slot — so
    // fail closed before create/attach/claim.
    mockTx.brandTeamMember.findFirst.mockImplementation(
      async (args: { where: { role?: { in?: string[] } } }) =>
        args.where.role?.in?.includes("VA") ? { role: "VA" } : null,
    );
    const res = await accept();
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/already a VA on another Ripple team/i);
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
    expect(mockAttach).not.toHaveBeenCalled();
    // Routed through the shared findCrossOrgConfinedSeat predicate: the confined
    // role set, scoped to EXCLUDE this creator's org (the same-org exclusion is
    // load-bearing — an in-org seat must NOT trip this guard).
    expect(mockTx.brandTeamMember.findFirst).toHaveBeenCalledWith({
      where: {
        userId: "va-1",
        role: { in: ["VA", "EDITOR", "HEAD_EDITOR"] },
        brandId: { not: "brand-1" },
        // The 2026-08-11 platform-org carve-out (lib/team/seat-conflict.ts).
        // ⛔ "VA" IS ABSENT FROM THE EXEMPT ROLES, WHICH IS WHY THIS ROUTE'S
        // GUARD STILL BITES: an Ultra VA seated in the Ripple platform org is
        // still a cross-org conflict, because /va resolves the oldest seat with
        // no platform preference. Only EDITOR pool seats are exempt.
        NOT: {
          AND: [
            { brand: { isPlatformOrg: true } },
            { role: { in: ["EDITOR", "HEAD_EDITOR"] } },
          ],
        },
      },
      select: { role: true },
    });
  });

  it("(S5) an in-org VA seat does NOT trip the cross-org guard (a re-accept for the SAME org still works)", async () => {
    // The cross-org probe (brandId != orgId) finds nothing; a seat in THIS org is
    // legitimate and handled by attachTeamMemberTx, not this guard.
    mockTx.brandTeamMember.findFirst.mockResolvedValue(null);
    const res = await accept();
    expect(res.status).toBe(200);
    expect(mockTx.vaAssignment.create).toHaveBeenCalled();
  });

  it("(VA-1) 409s BEFORE any write when the acceptor is a MANAGED creator (self-lockout guard)", async () => {
    // The org lookup (by the creator's brandId) returns the org shape; the
    // acceptor lookup (by the session userId) returns a ROSTER row → 409.
    //
    // ⚠️ Spec Q17: MEMBERSHIP, not plan. The hazard is that `sessionIsVa()`
    // would hard-confine a staff-fulfilled creator's own account to /va. That
    // is specific to a creator who is THEMSELVES being fulfilled — deliberately
    // NOT widened to PRO/MAX, which would forbid every paying creator from ever
    // acting as someone else's VA.
    mockTx.user.findUnique.mockImplementation(
      async (args: { where: { id: string } }) =>
        args.where.id === "va-1"
          ? { managedByVa: { id: "va-assignment-1" } }
          : { brandName: "Acme", name: "Acme", orgType: "BRAND" },
    );
    const res = await accept();
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/managed creator/i);
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
    expect(mockAttach).not.toHaveBeenCalled();
  });

  it("(VA-1) an UNROSTERED acceptor — even a paying MAX one — passes the guard and completes", async () => {
    mockTx.user.findUnique.mockImplementation(
      async (args: { where: { id: string } }) =>
        args.where.id === "va-1"
          ? { plan: "MAX", managedByVa: null }
          : { brandName: "Acme", name: "Acme", orgType: "BRAND" },
    );
    const res = await accept();
    expect(res.status).toBe(200);
    expect(mockTx.vaAssignment.create).toHaveBeenCalled();
  });
});
