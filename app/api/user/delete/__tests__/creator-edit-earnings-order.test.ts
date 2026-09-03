/**
 * RUGC-B-P1-03 — a CREATOR with a delivered edit lost their subscription AND
 * kept their account.
 *
 * `EditRequest.creator` is `onDelete: Cascade`; `EditorEarning.request` is the
 * only `onDelete: Restrict` among an EditRequest's children. So deleting a
 * creator who has ever had an edit delivered makes Postgres refuse the cascade
 * with a foreign-key violation (Prisma P2003).
 *
 * `assertUserDeletable` only guarded the EDITOR side (`EditorEarning.editorUserId`),
 * so that creator sailed through the pre-check, `cancelStripeSubscription` ran
 * (IRREVERSIBLE), and only THEN did the delete blow up — unmapped, so it escaped
 * as a 500. The user was left with no subscription and an account they could not
 * delete.
 *
 * This test drives the REAL `lib/user-delete` guard through the REAL route,
 * against a prisma fake in which every `editorEarning.count` READS ITS OWN
 * `where`: a mock that answered one number for every shape could not tell the
 * editor-role query from the creator-role one and would pass for the wrong
 * reason. Only Stripe, the session and the impersonation guard are stubbed.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

const requireSessionMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: (...a: unknown[]) => requireSessionMock(...a),
}));

const guardMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: (...a: unknown[]) => guardMock(...a),
}));

const cancelStripeSubscriptionMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/plan", () => ({
  cancelStripeSubscription: (...a: unknown[]) => cancelStripeSubscriptionMock(...a),
}));

vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn() }));

/** The world, as counts. */
const db = vi.hoisted(() => ({
  /** EditorEarnings whose EDITOR is the user being deleted. */
  asEditor: 0,
  /** EditorEarnings hanging off EditRequests this user CREATED. */
  onOwnRequests: 0,
}));

const userDeleteMock = vi.hoisted(() => vi.fn());
const earningWheres = vi.hoisted(() => [] as Record<string, unknown>[]);

vi.mock("@/lib/prisma", () => {
  const editorEarningCount = (args: {
    where: Record<string, unknown>;
  }): Promise<number> => {
    const where = args.where;
    earningWheres.push(where);
    if ("editorUserId" in where) return Promise.resolve(db.asEditor);
    if ("request" in where) return Promise.resolve(db.onOwnRequests);
    throw new Error(
      `unexpected editorEarning.count where: ${JSON.stringify(where)}`,
    );
  };
  const client = {
    $queryRaw: async () => [],
    $executeRaw: async () => 0,
    payoutTransfer: { count: async () => 0 },
    payCycleFunding: { count: async () => 0 },
    escrowAccount: { findUnique: async () => null },
    escrowReservation: { count: async () => 0 },
    editorEarning: { count: editorEarningCount },
    editorWithdrawalRequest: { count: async () => 0 },
    user: {
      findUnique: async () => ({
        id: "creator-1",
        email: "c@example.com",
        name: "C",
        brandName: null,
      }),
      delete: (...a: unknown[]) => userDeleteMock(...a),
    },
    connectedPayoutAccount: { findUnique: async () => null },
    payment: { updateMany: async () => ({ count: 0 }) },
    payCycle: { deleteMany: async () => ({ count: 0 }) },
    communityOpportunityApplication: { findMany: async () => [] },
  };
  return {
    prisma: {
      ...client,
      $transaction: async (fn: (tx: unknown) => unknown) => fn(client),
    },
  };
});

import { DELETE } from "@/app/api/user/delete/route";

function delReq(): NextRequest {
  return new NextRequest("http://localhost/api/user/delete", {
    method: "DELETE",
    body: JSON.stringify({ confirm: "DELETE" }),
    headers: { "Content-Type": "application/json" },
  });
}

/** Exactly what Postgres raises when the EditorEarning RESTRICT is violated. */
function restrictViolation(): Error {
  return new Prisma.PrismaClientKnownRequestError(
    'Foreign key constraint violated on the constraint: "EditorEarning_editRequestId_fkey"',
    {
      code: "P2003",
      clientVersion: "0.0.0",
      meta: { field_name: "EditorEarning_editRequestId_fkey (index)" },
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  earningWheres.length = 0;
  db.asEditor = 0;
  db.onOwnRequests = 0;
  requireSessionMock.mockResolvedValue({ userId: "creator-1", error: null });
  guardMock.mockResolvedValue(null);
  cancelStripeSubscriptionMock.mockResolvedValue(undefined);
  userDeleteMock.mockResolvedValue({ id: "creator-1" });
});

describe("RUGC-B-P1-03 — a creator with a delivered edit", () => {
  it("REFUSES with 409 and never cancels Stripe", async () => {
    db.onOwnRequests = 1; // an editor was paid for a job this creator raised

    const res = await DELETE(delReq());

    expect(res.status).toBe(409);
    // The whole point: nothing irreversible happens on a refusal.
    expect(cancelStripeSubscriptionMock).not.toHaveBeenCalled();
    expect(userDeleteMock).not.toHaveBeenCalled();
  });

  it("scopes the creator-side count through the user's own EditRequests", async () => {
    await DELETE(delReq());

    const creatorWhere = earningWheres.find((w) => "request" in w);
    expect(creatorWhere).toBeDefined();
    expect(creatorWhere).toMatchObject({
      request: { creatorUserId: "creator-1" },
    });
  });

  it("still deletes cleanly when the creator has no editor accruals", async () => {
    const res = await DELETE(delReq());

    expect(res.status).toBe(200);
    expect(cancelStripeSubscriptionMock).toHaveBeenCalledWith("creator-1");
  });

  it("maps a P2003 that slips past the guard to 409, never a 500", async () => {
    // Belt-and-braces: any FUTURE Restrict added under the User cascade must not
    // be able to repeat the irreversible-then-fail sequence as an unmapped 500.
    userDeleteMock.mockImplementation(() => {
      throw restrictViolation();
    });

    const res = await DELETE(delReq());

    expect(res.status).toBe(409);
  });
});
