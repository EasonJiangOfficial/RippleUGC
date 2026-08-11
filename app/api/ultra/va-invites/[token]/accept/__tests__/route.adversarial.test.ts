/**
 * ADVERSARIAL TESTS — Ultra Inc 9, AREA invite (independent test-author pass).
 *
 * POST /api/ultra/va-invites/[token]/accept.
 *
 * Required-case coverage, asserted against exact writes:
 *  - creator with NO brandId → 409 AND the invite is NOT consumed, then the
 *    SAME link succeeds once the admin assigns a brand (retryability proven
 *    with a stateful mock, not just "409 returned");
 *  - assigned org VANISHED in-tx → 409, invite unconsumed, no VaAssignment;
 *  - /va-seat insert FAILURE inside the tx → 409, invite unconsumed, no
 *    post-commit email (atomic rollback — the fix for the stranded-VA bug);
 *  - happy path creates the VaAssignment, the /va seat (in-tx), AND consumes
 *    the invite — all three atomically;
 *  - hashed lookup: the raw URL token resolves via SHA-256; the stored digest
 *    itself 404s; OUTSTANDING pre-migration invite still accepts;
 *  - wrong-email 403 / expired 410 / consumed 410 / unentitled 410 / cap 409 /
 *    taken 409 — every one asserting NO VaAssignment.create, NO acceptedAt
 *    claim, NO seat provisioning;
 *  - lost updateMany race → 409, Serializable isolation, exact seat payload.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { createHash } from "crypto";

const mockRequireSession = vi.hoisted(() => vi.fn());
const mockTx = vi.hoisted(() => ({
  vaInvite: { findUnique: vi.fn(), updateMany: vi.fn() },
  vaAssignment: { findUnique: vi.fn(), count: vi.fn(), create: vi.fn() },
  vaProfile: { findUnique: vi.fn() },
  user: { findUnique: vi.fn() },
  brandTeamMember: { findFirst: vi.fn() },
}));
const mockTransaction = vi.hoisted(() => vi.fn());
const mockPrisma = vi.hoisted(() => ({
  $transaction: mockTransaction,
}));
// Split provisioning: the /va seat is attached INSIDE the tx; the added-email
// is the only post-commit best-effort side effect.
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
vi.mock("@prisma/client", () => ({
  Prisma: { TransactionIsolationLevel: { Serializable: "Serializable" } },
}));

import { POST } from "../route";
import { hashInviteToken } from "@/lib/va/invite-token";

// Simulates a PRE-MIGRATION invite: the raw token was emailed in June, the
// migration backfilled tokenHash = encode(sha256(convert_to(token,'UTF8')),'hex').
// We compute the same digest here INDEPENDENTLY of lib/va/invite-token so a
// formula drift in hashInviteToken (e.g. base64 digest, uppercase hex, extra
// salt) breaks the parity test below instead of silently passing.
const LEGACY_RAW_TOKEN = "junes-emailed-raw-token_XYZ";
const BACKFILLED_HASH = createHash("sha256")
  .update(Buffer.from(LEGACY_RAW_TOKEN, "utf8"))
  .digest("hex");

function makeInvite(overrides: Record<string, unknown> = {}) {
  return {
    id: "inv-1",
    token: BACKFILLED_HASH,
    tokenHash: BACKFILLED_HASH,
    vaEmail: "va@test.com",
    creatorUserId: "creator-1",
    expiresAt: new Date(Date.now() + 86_400_000),
    acceptedAt: null as Date | null,
    creator: {
      id: "creator-1",
      // ENTITLEMENT (spec Q17): a paying MAX creator, resolved via effectivePlan.
      plan: "MAX",
      trialEndsAt: null,
      stripeSubscriptionId: "sub_live",
      trialDecisionMade: true,
      brandId: "brand-1" as string | null,
      name: "Cleo Creator",
    },
    ...overrides,
  };
}

function accept(token = LEGACY_RAW_TOKEN) {
  return POST(new NextRequest("http://localhost", { method: "POST" }), {
    params: Promise.resolve({ token }),
  });
}

/** Point the hash-honouring mock DB at a given invite row. */
function armDb(invite: ReturnType<typeof makeInvite>) {
  mockTx.vaInvite.findUnique.mockImplementation(
    async (args: { where: { tokenHash?: string } }) =>
      args.where.tokenHash === invite.tokenHash ? invite : null,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({
    userId: "va-1",
    session: { user: { role: "CREATOR", email: "va@test.com" } },
    error: null,
  });
  mockTransaction.mockImplementation(
    async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx),
  );
  armDb(makeInvite());
  mockTx.vaAssignment.findUnique.mockResolvedValue(null);
  mockTx.vaAssignment.count.mockResolvedValue(0);
  mockTx.vaProfile.findUnique.mockResolvedValue(null);
  mockTx.brandTeamMember.findFirst.mockResolvedValue(null);
  mockTx.vaInvite.updateMany.mockResolvedValue({ count: 1 });
  mockTx.user.findUnique.mockResolvedValue({
    brandName: "Acme Brand",
    name: "Acme",
    orgType: "BRAND",
  });
  mockAttach.mockResolvedValue({ status: "added", memberId: "m1" });
  mockNotifyAdded.mockResolvedValue(true);
});

describe("accept — SHA-256 known-vector parity (migration backfill contract)", () => {
  it("hashInviteToken matches the FIPS-180 test vector (abc)", () => {
    expect(hashInviteToken("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("hashInviteToken equals an independent sha256-hex over UTF-8 bytes", () => {
    expect(hashInviteToken(LEGACY_RAW_TOKEN)).toBe(BACKFILLED_HASH);
  });
});

describe("accept — hashed lookup", () => {
  it("an OUTSTANDING pre-migration emailed link still accepts end-to-end (all three rows)", async () => {
    const res = await accept(LEGACY_RAW_TOKEN);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      success: true,
      redirectTo: "/va",
      creatorName: "Cleo Creator",
    });
    expect(mockTx.vaInvite.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tokenHash: BACKFILLED_HASH } }),
    );
    expect(mockTx.vaAssignment.create).toHaveBeenCalledWith({
      data: { vaUserId: "va-1", creatorUserId: "creator-1" },
    });
    expect(mockAttach).toHaveBeenCalledWith(mockTx, {
      orgId: "brand-1",
      userId: "va-1",
      role: "VA",
    });
    expect(mockTx.vaInvite.updateMany).toHaveBeenCalledWith({
      where: { id: "inv-1", acceptedAt: null },
      data: { acceptedAt: expect.any(Date) },
    });
  });

  it("404s the STORED digest pasted into the URL (DB leak not replayable)", async () => {
    const res = await accept(BACKFILLED_HASH);
    expect(res.status).toBe(404);
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
    expect(mockAttach).not.toHaveBeenCalled();
  });

  it("404s garbage tokens cleanly and only ever queries by digest", async () => {
    const res = await accept("../../etc/passwd");
    expect(res.status).toBe(404);
    for (const call of mockTx.vaInvite.findUnique.mock.calls) {
      const where = (call[0] as { where: Record<string, string> }).where;
      expect(Object.keys(where)).toEqual(["tokenHash"]);
      expect(where.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});

describe("accept — atomic org-attach + seat provisioning (the lockout fix)", () => {
  it("409s when the creator has no brandId, consumes NOTHING, and the SAME link succeeds after the admin assigns a brand", async () => {
    // Stateful mock: brand starts unassigned.
    const state = { brandId: null as string | null, acceptedAt: null as Date | null };
    mockTx.vaInvite.findUnique.mockImplementation(
      async (args: { where: { tokenHash?: string } }) =>
        args.where.tokenHash === BACKFILLED_HASH
          ? makeInvite({
              acceptedAt: state.acceptedAt,
              creator: {
                id: "creator-1",
                plan: "MAX",
                trialEndsAt: null,
                stripeSubscriptionId: "sub_live",
                trialDecisionMade: true,
                brandId: state.brandId,
                name: "Cleo Creator",
              },
            })
          : null,
    );
    mockTx.vaInvite.updateMany.mockImplementation(async () => {
      state.acceptedAt = new Date();
      return { count: 1 };
    });

    // Attempt 1: no brand yet → 409, invite untouched, no seat.
    const first = await accept(LEGACY_RAW_TOKEN);
    expect(first.status).toBe(409);
    expect((await first.json()).error).toMatch(/brand organization/i);
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
    expect(mockAttach).not.toHaveBeenCalled();
    expect(state.acceptedAt).toBeNull();

    // Admin assigns the org...
    state.brandId = "brand-1";

    // Attempt 2: the SAME emailed link now completes fully.
    const second = await accept(LEGACY_RAW_TOKEN);
    expect(second.status).toBe(200);
    expect(mockTx.vaAssignment.create).toHaveBeenCalledTimes(1);
    expect(mockAttach).toHaveBeenCalledTimes(1);
    expect(mockTx.vaInvite.updateMany).toHaveBeenCalledTimes(1);
    expect(mockNotifyAdded).toHaveBeenCalledTimes(1);
    expect(state.acceptedAt).not.toBeNull();
  });

  it("checks brandId BEFORE any assignment reads/writes (ordering pin)", async () => {
    armDb(
      makeInvite({
        creator: {
          id: "creator-1",
          plan: "MAX",
          trialEndsAt: null,
          stripeSubscriptionId: "sub_live",
          trialDecisionMade: true,
          brandId: null,
          name: "C",
        },
      }),
    );
    const res = await accept();
    expect(res.status).toBe(409);
    expect(mockTx.user.findUnique).not.toHaveBeenCalled();
    expect(mockTx.vaAssignment.findUnique).not.toHaveBeenCalled();
    expect(mockTx.vaAssignment.count).not.toHaveBeenCalled();
  });

  it("409s + consumes NOTHING when the assigned org VANISHED in-tx", async () => {
    mockTx.user.findUnique.mockResolvedValueOnce(null);
    const res = await accept();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/no longer available/i);
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
    expect(mockAttach).not.toHaveBeenCalled();
    expect(mockNotifyAdded).not.toHaveBeenCalled();
  });

  it("seat insert RACE (P2002) in-tx → retryable 409, invite UNCONSUMED, no post-commit email (rollback)", async () => {
    mockAttach.mockRejectedValueOnce(
      Object.assign(new Error("BrandTeamMember insert failed"), {
        code: "P2002",
      }),
    );
    const res = await accept();
    // A unique-constraint race maps to the retryable 409.
    expect(res.status).toBe(409);
    // The invite claim is AFTER the attach, so it never ran — invite unconsumed.
    // In a real DB the VaAssignment.create is rolled back with the tx.
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
    expect(mockNotifyAdded).not.toHaveBeenCalled();
  });

  it("seat insert failure that is NOT contention (DB outage) → 500, invite UNCONSUMED, no email", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockAttach.mockRejectedValueOnce(new Error("connection refused"));
    const res = await accept();
    // Round-3 LOW (c): only P2002/P2034 are retryable 409s — a real outage
    // must surface as 500, not a lying "try again".
    expect(res.status).toBe(500);
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
    expect(mockNotifyAdded).not.toHaveBeenCalled();
  });

  it("MANAGER-seat invitee → fail-closed 409 BEFORE the claim; invite stays retryable (round-3 MED-LOW)", async () => {
    mockAttach.mockResolvedValueOnce({
      status: "role-conflict",
      memberId: "m1",
      existingRole: "MANAGER",
    });
    const res = await accept();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/different staff role \(MANAGER\)/i);
    // Fail-closed BEFORE consumption: acceptedAt claim never ran, no email.
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
    expect(mockNotifyAdded).not.toHaveBeenCalled();
  });

  it("CROSS-ORG editor seat → fail-closed 409 BEFORE any assignment/claim; slot NOT burned, invite retryable", async () => {
    // The invitee already holds an EDITOR seat in a DIFFERENT Ultra org. That
    // seat is invisible to attachTeamMemberTx's same-org role-conflict check,
    // so without the precheck the accept would mint a dual editor+VA identity
    // and permanently lock the VA out of /va with a burned slot. Fail closed.
    mockTx.brandTeamMember.findFirst.mockResolvedValueOnce({ role: "EDITOR" });
    const res = await accept();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/editor on another Ripple team/i);
    // Nothing consumed: the check runs BEFORE create + attach + claim.
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
    expect(mockAttach).not.toHaveBeenCalled();
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
    expect(mockNotifyAdded).not.toHaveBeenCalled();
    // Routed through the shared findCrossOrgConfinedSeat predicate: the confined
    // role set (VA + editors), scoped `brandId != this org` — never a blanket
    // membership scan, and the same-org exclusion is load-bearing.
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

  it("HEAD_EDITOR cross-org seat is equally fail-closed", async () => {
    mockTx.brandTeamMember.findFirst.mockResolvedValueOnce({ role: "HEAD_EDITOR" });
    const res = await accept();
    expect(res.status).toBe(409);
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
  });

  it("a pure creator with NO editor seat still accepts (precheck is a no-op)", async () => {
    // Negative control: the precheck must not block a legitimate first-time VA.
    mockTx.brandTeamMember.findFirst.mockResolvedValueOnce(null);
    const res = await accept();
    expect(res.status).toBe(200);
    expect(mockTx.vaAssignment.create).toHaveBeenCalledTimes(1);
    expect(mockTx.vaInvite.updateMany).toHaveBeenCalledTimes(1);
  });

  it("self-heals a missing seat on a same-VA success path and CONSUMES the invite WITHOUT re-emailing", async () => {
    mockTx.vaAssignment.findUnique.mockResolvedValue({ vaUserId: "va-1" });
    // Seat already existed → attach reports already-member.
    mockAttach.mockResolvedValueOnce({ status: "already-member", memberId: "m1" });
    const res = await accept();
    expect(res.status).toBe(200);
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
    // The invite IS consumed on this success path (guarded acceptedAt claim).
    expect(mockTx.vaInvite.updateMany).toHaveBeenCalledWith({
      where: { id: "inv-1", acceptedAt: null },
      data: { acceptedAt: expect.any(Date) },
    });
    expect(mockAttach).toHaveBeenCalledWith(mockTx, {
      orgId: "brand-1",
      userId: "va-1",
      role: "VA",
    });
    expect(mockNotifyAdded).not.toHaveBeenCalled();
  });

  it("admin pre-assigned the SAME VA before acceptance → accept consumes the invite so it stops being listed/revocable", async () => {
    // The finding: an admin created the VaAssignment out-of-band while the
    // invite was still PENDING. The accept previously returned success from
    // this branch BEFORE the claim, leaving acceptedAt:null — so the invite
    // stayed listed (GET), revocable (DELETE), and token-valid until expiry.
    mockTx.vaAssignment.findUnique.mockResolvedValueOnce({ vaUserId: "va-1" });
    // A NEW /va seat is minted during self-heal (assignment existed, seat did not).
    mockAttach.mockResolvedValueOnce({ status: "added", memberId: "m2" });
    const res = await accept();
    expect(res.status).toBe(200);
    expect((await res.json()).success).toBe(true);
    // No duplicate assignment; the invite is consumed exactly once with the
    // guarded (acceptedAt:null) claim so a redelivered accept 410s.
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
    expect(mockTx.vaInvite.updateMany).toHaveBeenCalledTimes(1);
    expect(mockTx.vaInvite.updateMany).toHaveBeenCalledWith({
      where: { id: "inv-1", acceptedAt: null },
      data: { acceptedAt: expect.any(Date) },
    });
    // A genuinely new seat → the added-email fires once.
    expect(mockNotifyAdded).toHaveBeenCalledTimes(1);
  });

  it("same-VA success path still fails closed 409 BEFORE the claim on a different-role seat (409-before-consume preserved)", async () => {
    // Ordering pin: the role-conflict 409 must precede the new acceptedAt claim,
    // so a MANAGER-seat holder does not get the invite silently consumed.
    mockTx.vaAssignment.findUnique.mockResolvedValueOnce({ vaUserId: "va-1" });
    mockAttach.mockResolvedValueOnce({
      status: "role-conflict",
      memberId: "m1",
      existingRole: "MANAGER",
    });
    const res = await accept();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/different staff role \(MANAGER\)/i);
    // Claim never ran — the invite stays retryable once the seat is resolved.
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
    expect(mockNotifyAdded).not.toHaveBeenCalled();
  });
});

describe("accept — realistic negatives, each proving nothing was consumed", () => {
  function expectNothingConsumed() {
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
    expect(mockTx.vaInvite.updateMany).not.toHaveBeenCalled();
    expect(mockAttach).not.toHaveBeenCalled();
  }

  it("403s a session logged in with a DIFFERENT email", async () => {
    mockRequireSession.mockResolvedValueOnce({
      userId: "attacker-1",
      session: { user: { role: "CREATOR", email: "attacker@evil.com" } },
      error: null,
    });
    const res = await accept();
    expect(res.status).toBe(403);
    expectNothingConsumed();
  });

  it("accepts case-INSENSITIVELY on the invited email (no false 403)", async () => {
    mockRequireSession.mockResolvedValueOnce({
      userId: "va-1",
      session: { user: { role: "CREATOR", email: "VA@Test.COM" } },
      error: null,
    });
    const res = await accept();
    expect(res.status).toBe(200);
  });

  it("410s an invite that expired one second ago", async () => {
    armDb(makeInvite({ expiresAt: new Date(Date.now() - 1000) }));
    const res = await accept();
    expect(res.status).toBe(410);
    expectNothingConsumed();
  });

  it("410s an already-consumed invite (double-submit)", async () => {
    armDb(makeInvite({ acceptedAt: new Date() }));
    const res = await accept();
    expect(res.status).toBe(410);
    expectNothingConsumed();
  });

  it("410s when the creator's ENTITLEMENT lapsed (raw column still says MAX)", async () => {
    armDb(
      makeInvite({
        creator: {
          id: "creator-1",
          // The exact shape a raw-column gate would wrongly admit: stored MAX,
          // lapsed undecided trial, no subscription → effectivePlan FREE.
          plan: "MAX",
          trialEndsAt: new Date(Date.now() - 86_400_000),
          stripeSubscriptionId: null,
          trialDecisionMade: false,
          brandId: "brand-1",
          name: "C",
        },
      }),
    );
    const res = await accept();
    expect(res.status).toBe(410);
    expectNothingConsumed();
  });

  it("409s when ANOTHER VA already holds the creator, without consuming", async () => {
    mockTx.vaAssignment.findUnique.mockResolvedValue({ vaUserId: "other-va" });
    const res = await accept();
    expect(res.status).toBe(409);
    expectNothingConsumed();
  });

  it("SAME VA success path: 200 with no new assignment, but the invite IS consumed", async () => {
    mockTx.vaAssignment.findUnique.mockResolvedValue({ vaUserId: "va-1" });
    const res = await accept();
    expect(res.status).toBe(200);
    expect(mockTx.vaAssignment.create).not.toHaveBeenCalled();
    // Consumes the invite so it can't be re-listed / revoked after acceptance.
    expect(mockTx.vaInvite.updateMany).toHaveBeenCalledTimes(1);
  });

  it("409s at the 3-creator VA cap", async () => {
    mockTx.vaAssignment.count.mockResolvedValue(3);
    const res = await accept();
    expect(res.status).toBe(409);
    expectNothingConsumed();
  });

  it("409s when the acceptedAt claim is LOST to a concurrent accept (count 0)", async () => {
    mockTx.vaInvite.updateMany.mockResolvedValue({ count: 0 });
    const res = await accept();
    expect(res.status).toBe(409);
    // The seat attach ran (before the claim) but rolls back with the tx; the
    // post-commit email must NOT fire on a lost claim.
    expect(mockNotifyAdded).not.toHaveBeenCalled();
  });

  it("403s BRAND sessions before opening a transaction", async () => {
    mockRequireSession.mockResolvedValueOnce({
      userId: "brand-1",
      session: { user: { role: "BRAND", email: "va@test.com" } },
      error: null,
    });
    const res = await accept();
    expect(res.status).toBe(403);
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("passes through 401 for anonymous callers", async () => {
    mockRequireSession.mockResolvedValueOnce({
      userId: null,
      session: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await accept();
    expect(res.status).toBe(401);
    expect(mockTransaction).not.toHaveBeenCalled();
  });
});

describe("accept — transaction + provisioning contract", () => {
  it("runs the claim under SERIALIZABLE isolation", async () => {
    await accept();
    expect(mockTransaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "Serializable",
    });
  });

  it("re-verifies the org in-tx and provisions the seat with the exact payload", async () => {
    const res = await accept();
    expect(res.status).toBe(200);
    expect(mockTx.user.findUnique).toHaveBeenCalledWith({
      where: { id: "brand-1" },
      select: { brandName: true, name: true, orgType: true },
    });
    expect(mockAttach).toHaveBeenCalledWith(mockTx, {
      orgId: "brand-1",
      userId: "va-1",
      role: "VA",
    });
    // Post-commit email carries the resolved org identity.
    expect(mockNotifyAdded).toHaveBeenCalledWith({
      to: "va@test.com",
      orgId: "brand-1",
      orgName: "Acme Brand",
      orgKind: "BRAND",
    });
  });

  it("maps a serialization failure (non-AcceptError) to a retryable 409", async () => {
    mockTransaction.mockRejectedValueOnce(
      Object.assign(new Error("could not serialize access"), { code: "P2034" }),
    );
    const res = await accept();
    expect(res.status).toBe(409);
    expect(mockNotifyAdded).not.toHaveBeenCalled();
  });
});
