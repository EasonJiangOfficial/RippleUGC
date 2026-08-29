/**
 * Tests for lib/team/provision.ts — coaching-account provisioning.
 *
 * Pins the owner's behavioral contract:
 *  - NEW email → account auto-provisioned: bcrypt-hashed random password
 *    (never stored/returned in plaintext), emailVerified, onboarding skipped,
 *    isCoachingAccount=true, NO plan/trial fields touched; membership row
 *    created; credentials email sent.
 *  - EXISTING account → password/plan/role untouched; membership added
 *    alongside; light notification email (no credentials).
 *  - Idempotent re-invite → no duplicate row, no password churn, no email.
 *  - Email failure → membership/account NOT rolled back, but surfaced via
 *    emailDelivered=false.
 *  - The result NEVER contains the plaintext password.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import bcrypt from "bcryptjs";
import { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  prisma: {
    // `user.update` backs the H9 creator-access preservation
    // (preserveCreatorAccess in lib/team/seat-conflict.ts). Unmocked reads
    // return undefined → no CREATOR row → no write, so the MANAGER paths are
    // unchanged.
    user: { findUnique: vi.fn(), update: vi.fn() },
    brandTeamMember: {
      findUnique: vi.fn(),
      // findFirst backs the cross-org confined-seat guard
      // (lib/team/seat-conflict.ts). Default (unmocked) → undefined → no
      // cross-org seat, so the pre-existing MANAGER paths are unchanged.
      findFirst: vi.fn(),
      create: vi.fn(),
    },
    $transaction: vi.fn(),
  },
  // tx mirror handed to the $transaction callback
  tx: {
    user: { create: vi.fn() },
    brandTeamMember: { create: vi.fn() },
  },
  sendTeamCredentialsEmail: vi.fn(),
  sendTeamAddedEmail: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/email/team-credentials", () => ({
  sendTeamCredentialsEmail: mocks.sendTeamCredentialsEmail,
  sendTeamAddedEmail: mocks.sendTeamAddedEmail,
}));

import {
  inviteTeamMember,
  generateTeamPassword,
  attachTeamMemberTx,
} from "@/lib/team/provision";

const ORG_ID = "brand-1";
const INVITER_ID = "owner-user";

function baseParams(overrides: Record<string, unknown> = {}) {
  return {
    orgId: ORG_ID,
    orgName: "Acme",
    orgKind: "BRAND" as const,
    inviterUserId: INVITER_ID,
    email: "coach@example.com",
    ...overrides,
  };
}

/** Wire the happy-path mocks for the NEW-account (provisioning) branch. */
function wireNewAccountPath() {
  mocks.prisma.user.findUnique.mockResolvedValue(null);
  mocks.tx.user.create.mockResolvedValue({
    id: "u-new",
    name: "coach",
    email: "coach@example.com",
    image: null,
  });
  mocks.tx.brandTeamMember.create.mockResolvedValue({
    id: "m-new",
    userId: "u-new",
    role: "MANAGER",
  });
  mocks.prisma.$transaction.mockImplementation(
    async (fn: (tx: unknown) => Promise<unknown>) => fn(mocks.tx),
  );
  mocks.sendTeamCredentialsEmail.mockResolvedValue(undefined);
}

/** Wire the happy-path mocks for the EXISTING-account branch. */
function wireExistingAccountPath() {
  mocks.prisma.user.findUnique.mockResolvedValue({
    id: "u-existing",
    name: "Casey Creator",
    email: "coach@example.com",
    image: "pic.png",
  });
  mocks.prisma.brandTeamMember.findUnique.mockResolvedValue(null);
  mocks.prisma.brandTeamMember.create.mockResolvedValue({
    id: "m-existing",
    userId: "u-existing",
    role: "MANAGER",
    user: { name: "Casey Creator", email: "coach@example.com", image: "pic.png" },
  });
  mocks.sendTeamAddedEmail.mockResolvedValue(undefined);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("generateTeamPassword", () => {
  it("defaults to 20 chars and never goes below the 16-char floor", () => {
    expect(generateTeamPassword()).toHaveLength(20);
    expect(generateTeamPassword(16)).toHaveLength(16);
    expect(() => generateTeamPassword(8)).toThrow(/at least 16/);
  });

  it("only emits charset characters (alphanumeric + symbols, no ambiguous glyphs)", () => {
    const allowed = /^[A-HJ-NP-Za-km-z2-9!@#$%^&*\-_=+?]+$/;
    for (let i = 0; i < 20; i++) {
      expect(generateTeamPassword()).toMatch(allowed);
    }
  });

  it("produces distinct passwords across calls (randomness smoke test)", () => {
    const a = generateTeamPassword();
    const b = generateTeamPassword();
    expect(a).not.toBe(b);
  });
});

describe("inviteTeamMember — new account (coaching provisioning)", () => {

  it("defaults creator-alert emails off for EDITOR invites", async () => {
    wireNewAccountPath();
    mocks.tx.brandTeamMember.create.mockResolvedValue({
      id: "m-new",
      userId: "u-new",
      role: "EDITOR",
    });

    await inviteTeamMember(baseParams({ role: "EDITOR" }));

    expect(mocks.tx.brandTeamMember.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          role: "EDITOR",
          emailOnCreatorAlerts: false,
        }),
      }),
    );
  });

  it("creates the user + membership and emails credentials", async () => {
    wireNewAccountPath();

    const result = await inviteTeamMember(baseParams());

    expect(result.status).toBe("added");
    if (result.status !== "added") return;
    expect(result.accountCreated).toBe(true);
    expect(result.emailKind).toBe("credentials");
    expect(result.emailDelivered).toBe(true);
    expect(result.member).toMatchObject({
      id: "m-new",
      userId: "u-new",
      email: "coach@example.com",
      role: "MANAGER",
    });

    // Membership row created inside the transaction, linked to the org.
    expect(mocks.tx.brandTeamMember.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          brandId: ORG_ID,
          userId: "u-new",
          role: "MANAGER",
          emailOnCreatorAlerts: true,
        },
      }),
    );
  });

  it("provisions with emailVerified + onboardingCompleted + isCoachingAccount and NO plan/trial fields", async () => {
    wireNewAccountPath();

    await inviteTeamMember(baseParams());

    const data = mocks.tx.user.create.mock.calls[0]![0].data;
    expect(data.emailVerified).toBe(true);
    expect(data.onboardingCompleted).toBe(true);
    expect(data.isCoachingAccount).toBe(true);
    // A coaching account is an org-side role, NOT a creator subscription:
    // the FREE default + null trialEndsAt means no plan tier is consumed and
    // the trial gate can never fire.
    expect(data).not.toHaveProperty("plan");
    expect(data).not.toHaveProperty("trialEndsAt");
    expect(data).not.toHaveProperty("role");
  });

  it("stores a bcrypt hash — never the plaintext — and emails the matching password", async () => {
    wireNewAccountPath();

    await inviteTeamMember(baseParams());

    const data = mocks.tx.user.create.mock.calls[0]![0].data;
    const emailArgs = mocks.sendTeamCredentialsEmail.mock.calls[0]![0];
    const password: string = emailArgs.password;

    expect(password.length).toBeGreaterThanOrEqual(16);
    expect(data.passwordHash).toBeTypeOf("string");
    expect(data.passwordHash).not.toBe(password);
    expect(data.passwordHash.startsWith("$2")).toBe(true); // bcrypt prefix
    // The stored hash verifies against the emailed password (same helper the
    // register route + login use).
    expect(bcrypt.compareSync(password, data.passwordHash)).toBe(true);
  });

  it("sends credentials addressed to the invitee with the org naming", async () => {
    wireNewAccountPath();

    await inviteTeamMember(baseParams({ orgKind: "COMMUNITY" as const }));

    expect(mocks.sendTeamCredentialsEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "coach@example.com",
        orgId: ORG_ID,
        orgName: "Acme",
        orgKind: "COMMUNITY",
      }),
    );
    expect(mocks.sendTeamAddedEmail).not.toHaveBeenCalled();
  });

  it("derives the display name from the email local-part when none is given", async () => {
    wireNewAccountPath();

    await inviteTeamMember(baseParams({ email: "jane.doe-smith@example.com" }));

    const data = mocks.tx.user.create.mock.calls[0]![0].data;
    expect(data.name).toBe("jane doe smith");
  });

  it("prefers an explicit invite name over the local-part", async () => {
    wireNewAccountPath();

    await inviteTeamMember(baseParams({ name: "  Coach Jane " }));

    const data = mocks.tx.user.create.mock.calls[0]![0].data;
    expect(data.name).toBe("Coach Jane");
  });

  it("NEVER leaks the password into the returned result", async () => {
    wireNewAccountPath();

    const result = await inviteTeamMember(baseParams());

    const password: string =
      mocks.sendTeamCredentialsEmail.mock.calls[0]![0].password;
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(password);
    expect(serialized.toLowerCase()).not.toContain("password");
  });

  it("surfaces a credentials-email failure WITHOUT rolling back the account/membership", async () => {
    wireNewAccountPath();
    mocks.sendTeamCredentialsEmail.mockRejectedValue(
      new Error("provider chain exhausted"),
    );

    const result = await inviteTeamMember(baseParams());

    expect(result.status).toBe("added");
    if (result.status !== "added") return;
    expect(result.emailDelivered).toBe(false);
    expect(result.emailKind).toBe("credentials");
    // Account + membership creation already committed — no rollback.
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mocks.tx.user.create).toHaveBeenCalledTimes(1);
    expect(mocks.tx.brandTeamMember.create).toHaveBeenCalledTimes(1);
  });

  it("maps a unique-constraint race during provisioning to a conflict", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue(null);
    mocks.prisma.$transaction.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("unique", {
        code: "P2002",
        clientVersion: "test",
      }),
    );

    const result = await inviteTeamMember(baseParams());
    expect(result).toEqual({ status: "conflict" });
    expect(mocks.sendTeamCredentialsEmail).not.toHaveBeenCalled();
  });
});

describe("inviteTeamMember — existing account (coaching alongside)", () => {
  it("adds the membership without touching the account and sends the notification email", async () => {
    wireExistingAccountPath();

    const result = await inviteTeamMember(baseParams());

    expect(result.status).toBe("added");
    if (result.status !== "added") return;
    expect(result.accountCreated).toBe(false);
    expect(result.emailKind).toBe("notification");
    expect(result.emailDelivered).toBe(true);
    expect(result.member).toMatchObject({
      id: "m-existing",
      userId: "u-existing",
      email: "coach@example.com",
    });

    // The existing account is NEVER modified: no user create, no transaction
    // (which is the only path that writes a passwordHash), no credentials.
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
    expect(mocks.tx.user.create).not.toHaveBeenCalled();
    expect(mocks.sendTeamCredentialsEmail).not.toHaveBeenCalled();
    expect(mocks.sendTeamAddedEmail).toHaveBeenCalledWith({
      to: "coach@example.com",
      orgId: ORG_ID,
      orgName: "Acme",
      orgKind: "BRAND",
    });
  });

  it("surfaces a notification-email failure without undoing the membership", async () => {
    wireExistingAccountPath();
    mocks.sendTeamAddedEmail.mockRejectedValue(new Error("smtp down"));

    const result = await inviteTeamMember(baseParams());

    expect(result.status).toBe("added");
    if (result.status !== "added") return;
    expect(result.emailDelivered).toBe(false);
    expect(mocks.prisma.brandTeamMember.create).toHaveBeenCalledTimes(1);
  });

  it("is idempotent on re-invite: existing membership → already-member, no writes, no emails", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: "u-existing",
      name: "Casey",
      email: "coach@example.com",
      image: null,
    });
    mocks.prisma.brandTeamMember.findUnique.mockResolvedValue({ id: "m-1" });

    const result = await inviteTeamMember(baseParams());

    expect(result).toEqual({ status: "already-member", memberId: "m-1" });
    expect(mocks.prisma.brandTeamMember.create).not.toHaveBeenCalled();
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
    expect(mocks.sendTeamCredentialsEmail).not.toHaveBeenCalled();
    expect(mocks.sendTeamAddedEmail).not.toHaveBeenCalled();
  });

  it("rejects self-invites", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: INVITER_ID,
      name: null,
      email: "owner@example.com",
      image: null,
    });

    const result = await inviteTeamMember(baseParams());
    expect(result).toEqual({ status: "invalid", reason: "self" });
  });

  it("rejects inviting the org account itself", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: ORG_ID,
      name: null,
      email: "org@example.com",
      image: null,
    });

    const result = await inviteTeamMember(baseParams());
    expect(result).toEqual({ status: "invalid", reason: "org-owner" });
  });

  it("maps a concurrent duplicate-membership race to a conflict", async () => {
    wireExistingAccountPath();
    mocks.prisma.brandTeamMember.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("unique", {
        code: "P2002",
        clientVersion: "test",
      }),
    );

    const result = await inviteTeamMember(baseParams());
    expect(result).toEqual({ status: "conflict" });
    expect(mocks.sendTeamAddedEmail).not.toHaveBeenCalled();
  });
});

describe("inviteTeamMember — cross-org confined-seat guard (X1)", () => {
  /** Existing account with NO seat in THIS org (so the guard is reached). */
  function wireExistingNoLocalSeat(userId = "u-dual") {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: userId,
      name: "Dual Staff",
      email: "coach@example.com",
      image: null,
    });
    mocks.prisma.brandTeamMember.findUnique.mockResolvedValue(null);
    mocks.prisma.brandTeamMember.create.mockResolvedValue({
      id: "m-created",
      userId,
      role: "VA",
      user: { name: "Dual Staff", email: "coach@example.com", image: null },
    });
    mocks.sendTeamAddedEmail.mockResolvedValue(undefined);
  }

  it("refuses a VA invite when the account is ALREADY a VA in ANOTHER org (no row, no email)", async () => {
    // ── Self-mutation sentinel #1: remove the X1 guard and this MUST fail. ──
    wireExistingNoLocalSeat();
    // The account's existing confined seat lives in a DIFFERENT org.
    mocks.prisma.brandTeamMember.findFirst.mockResolvedValue({ role: "VA" });

    const result = await inviteTeamMember(baseParams({ role: "VA" }));

    expect(result).toEqual({ status: "cross-org-staff" });
    // The guard queried OTHER orgs only (brandId: { not: this org }).
    expect(mocks.prisma.brandTeamMember.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: "u-dual",
          role: { in: ["VA", "EDITOR", "HEAD_EDITOR"] },
          brandId: { not: ORG_ID },
        }),
      }),
    );
    // NO org-B seat is created and NO "you've been added" email is sent.
    expect(mocks.prisma.brandTeamMember.create).not.toHaveBeenCalled();
    expect(mocks.sendTeamAddedEmail).not.toHaveBeenCalled();
  });

  it.each(["EDITOR", "HEAD_EDITOR"] as const)(
    "refuses an %s invite when the account holds that editor seat in another org (editors resolve oldest-seat too)",
    async (role) => {
      wireExistingNoLocalSeat("u-editor");
      mocks.prisma.brandTeamMember.findFirst.mockResolvedValue({ role });

      const result = await inviteTeamMember(baseParams({ role }));

      expect(result).toEqual({ status: "cross-org-staff" });
      expect(mocks.prisma.brandTeamMember.create).not.toHaveBeenCalled();
    },
  );

  it("refuses cross-ROLE too: a VA in org A invited as EDITOR in org B is a conflict", async () => {
    wireExistingNoLocalSeat("u-va");
    // The other-org seat is a VA; this invite is for an EDITOR seat. Both are
    // confined workspaces that resolve one oldest seat, so mixing them across
    // orgs is the same burned-slot trap (middleware would pin them to /editor).
    mocks.prisma.brandTeamMember.findFirst.mockResolvedValue({ role: "VA" });

    const result = await inviteTeamMember(baseParams({ role: "EDITOR" }));

    expect(result).toEqual({ status: "cross-org-staff" });
    expect(mocks.prisma.brandTeamMember.create).not.toHaveBeenCalled();
  });

  it("ALLOWS a MANAGER invite even when the account is a VA in another org (managers are not confined)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: "u-va",
      name: "Casey",
      email: "coach@example.com",
      image: null,
    });
    mocks.prisma.brandTeamMember.findUnique.mockResolvedValue(null);
    mocks.prisma.brandTeamMember.create.mockResolvedValue({
      id: "m-mgr",
      userId: "u-va",
      role: "MANAGER",
      user: { name: "Casey", email: "coach@example.com", image: null },
    });
    mocks.sendTeamAddedEmail.mockResolvedValue(undefined);
    // A cross-org VA seat exists — but a MANAGER invite must not even LOOK.
    mocks.prisma.brandTeamMember.findFirst.mockResolvedValue({ role: "VA" });

    const result = await inviteTeamMember(baseParams({ role: "MANAGER" }));

    expect(result.status).toBe("added");
    // MANAGER is not a confined role → the guard is skipped entirely.
    expect(mocks.prisma.brandTeamMember.findFirst).not.toHaveBeenCalled();
    expect(mocks.prisma.brandTeamMember.create).toHaveBeenCalledTimes(1);
  });

  it("ALLOWS a brand-new email invited as VA (no prior seat anywhere)", async () => {
    wireNewAccountPath();
    mocks.tx.brandTeamMember.create.mockResolvedValue({
      id: "m-new",
      userId: "u-new",
      role: "VA",
    });

    const result = await inviteTeamMember(baseParams({ role: "VA" }));

    expect(result.status).toBe("added");
    // New-account provisioning never touches the cross-org guard (there is no
    // pre-existing account to conflict with).
    expect(mocks.prisma.brandTeamMember.findFirst).not.toHaveBeenCalled();
  });

  it("idempotent same-org re-invite of a VA → already-member, guard never reached", async () => {
    // U is already a VA in THIS org. Re-inviting to the SAME org short-circuits
    // at already-member BEFORE the guard, so no 409 and the guard's scope is
    // never even queried. (The guard's brandId:{not} scoping itself is proven
    // in seat-conflict.test.ts + the changeTeamRole same-org re-assert test.)
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: "u-va",
      name: "Casey",
      email: "coach@example.com",
      image: null,
    });
    mocks.prisma.brandTeamMember.findUnique.mockResolvedValue({ id: "m-1" });

    const result = await inviteTeamMember(baseParams({ role: "VA" }));

    expect(result).toEqual({ status: "already-member", memberId: "m-1" });
    expect(mocks.prisma.brandTeamMember.findFirst).not.toHaveBeenCalled();
    expect(mocks.prisma.brandTeamMember.create).not.toHaveBeenCalled();
  });
});

describe("attachTeamMemberTx — in-tx seat attach (round-3 MED-LOW: seat-role guard)", () => {
  // attachTeamMemberTx takes the CALLER'S tx client — build a fresh one per
  // test so assertions are precise. `update` is included ONLY to prove the
  // role-conflict path never silently rewrites an existing seat's role.
  function makeTx() {
    return {
      brandTeamMember: {
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
    };
  }
  type Tx = ReturnType<typeof makeTx>;
  const asTxClient = (tx: Tx) => tx as unknown as Parameters<typeof attachTeamMemberTx>[0];

  it("creates the seat with the requested role when no membership exists", async () => {
    const tx = makeTx();
    tx.brandTeamMember.findUnique.mockResolvedValue(null);
    tx.brandTeamMember.create.mockResolvedValue({ id: "seat-1" });

    const result = await attachTeamMemberTx(asTxClient(tx), {
      orgId: ORG_ID,
      userId: "va-user",
      role: "VA",
    });

    expect(result).toEqual({ status: "added", memberId: "seat-1" });
    expect(tx.brandTeamMember.create).toHaveBeenCalledExactlyOnceWith({
      data: {
        brandId: ORG_ID,
        userId: "va-user",
        role: "VA",
        // Real defaultEmailOnCreatorAlertsForRole: true for non-editor roles.
        emailOnCreatorAlerts: true,
      },
      select: { id: true },
    });
  });

  it("returns already-member for an existing seat with the SAME role (no writes)", async () => {
    const tx = makeTx();
    tx.brandTeamMember.findUnique.mockResolvedValue({
      id: "seat-1",
      role: "VA",
    });

    const result = await attachTeamMemberTx(asTxClient(tx), {
      orgId: ORG_ID,
      userId: "va-user",
      role: "VA",
    });

    expect(result).toEqual({ status: "already-member", memberId: "seat-1" });
    expect(tx.brandTeamMember.create).not.toHaveBeenCalled();
    expect(tx.brandTeamMember.update).not.toHaveBeenCalled();
  });

  it.each(["MANAGER", "EDITOR", "HEAD_EDITOR"])(
    "returns role-conflict for an existing %s seat and NEVER rewrites the role (fail closed)",
    async (existingRole) => {
      const tx = makeTx();
      tx.brandTeamMember.findUnique.mockResolvedValue({
        id: "seat-1",
        role: existingRole,
      });

      const result = await attachTeamMemberTx(asTxClient(tx), {
        orgId: ORG_ID,
        userId: "staff-user",
        role: "VA",
      });

      // requireVa (lib/va/auth.ts) authorizes off a role:"VA" row — a
      // different-role seat must NOT be reported as a usable /va seat, and
      // must NOT be silently downgraded/rewritten.
      expect(result).toEqual({
        status: "role-conflict",
        memberId: "seat-1",
        existingRole,
      });
      expect(tx.brandTeamMember.create).not.toHaveBeenCalled();
      expect(tx.brandTeamMember.update).not.toHaveBeenCalled();
    },
  );

  it("reads the existing seat's ROLE (not just its id) so the guard can actually fire", async () => {
    const tx = makeTx();
    tx.brandTeamMember.findUnique.mockResolvedValue(null);
    tx.brandTeamMember.create.mockResolvedValue({ id: "seat-1" });

    await attachTeamMemberTx(asTxClient(tx), {
      orgId: ORG_ID,
      userId: "va-user",
      role: "VA",
    });

    expect(tx.brandTeamMember.findUnique).toHaveBeenCalledExactlyOnceWith({
      where: { brandId_userId: { brandId: ORG_ID, userId: "va-user" } },
      select: { id: true, role: true },
    });
  });

  it("propagates a P2002 create race so the caller's tx rolls back (single-winner)", async () => {
    const tx = makeTx();
    tx.brandTeamMember.findUnique.mockResolvedValue(null);
    tx.brandTeamMember.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("unique", {
        code: "P2002",
        clientVersion: "test",
      }),
    );

    await expect(
      attachTeamMemberTx(asTxClient(tx), {
        orgId: ORG_ID,
        userId: "va-user",
        role: "VA",
      }),
    ).rejects.toMatchObject({ code: "P2002" });
  });
});

/**
 * H9 — inviting an EXISTING creator onto a confined staff seat must not lock
 * them out of their own account. middleware.ts pins a VA/editor seat to
 * /va|/editor unless `isCreatorEnabled` is set, and the victim has no
 * self-serve exit (enable-creator 403s them, and nobody can drop their own
 * seat). See preserveCreatorAccess in lib/team/seat-conflict.ts.
 */
describe("inviteTeamMember — H9: a staff seat must not swallow a creator account", () => {
  /** An existing CREATOR (flag off) with no seat in THIS org. */
  function wireExistingCreator(role = "CREATOR", isCreatorEnabled = false) {
    // Call 1 = the invitee lookup; call 2 = preserveCreatorAccess's read.
    mocks.prisma.user.findUnique
      .mockResolvedValueOnce({
        id: "u-creator",
        name: "Casey Creator",
        email: "coach@example.com",
        image: null,
      })
      .mockResolvedValueOnce({ role, isCreatorEnabled });
    mocks.prisma.brandTeamMember.findUnique.mockResolvedValue(null);
    mocks.prisma.brandTeamMember.findFirst.mockResolvedValue(null);
    mocks.prisma.brandTeamMember.create.mockResolvedValue({
      id: "m-created",
      userId: "u-creator",
      role: "EDITOR",
      user: { name: "Casey Creator", email: "coach@example.com", image: null },
    });
    mocks.sendTeamAddedEmail.mockResolvedValue(undefined);
  }

  it.each(["EDITOR", "HEAD_EDITOR", "VA"] as const)(
    "keeps every creator surface reachable when adding them as %s",
    async (role) => {
      // ── Self-mutation sentinel: drop preserveCreatorAccess and this fails. ──
      wireExistingCreator();

      const result = await inviteTeamMember(baseParams({ role }));

      expect(result.status).toBe("added");
      expect(mocks.prisma.user.update).toHaveBeenCalledWith({
        where: { id: "u-creator" },
        data: { isCreatorEnabled: true },
      });
    },
  );

  it("does NOT touch the flag for a MANAGER invite (managers are not confined)", async () => {
    wireExistingCreator();

    const result = await inviteTeamMember(baseParams({ role: "MANAGER" }));

    expect(result.status).toBe("added");
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("does NOT grant creator capability to a BRAND org owner taking an EDITOR seat", async () => {
    wireExistingCreator("BRAND");

    await inviteTeamMember(baseParams({ role: "EDITOR" }));

    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });
});
