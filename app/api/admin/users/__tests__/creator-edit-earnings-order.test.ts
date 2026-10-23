/**
 * RUGC-B-P1-03 — a creator's account delete, and the two ways it used to go
 * wrong.
 *
 * ═══ THE DEFECT ════════════════════════════════════════════════════════════
 * `EditRequest.creator` was `onDelete: Cascade` while `EditorEarning.request`
 * is `onDelete: Restrict`, so deleting a creator whose edit had ever been
 * claimed tried to cascade into a row Postgres refuses to remove: the whole
 * DELETE failed with a P2003. The route had ALREADY called
 * `cancelStripeSubscription` (irreversible) by then, and the P2003 was unmapped,
 * so it escaped as a 500. The creator lost their subscription and kept an
 * account they could not delete.
 *
 * ═══ THE RULE (owner, 2026-09-03) ══════════════════════════════════════════
 * *"creators should be able to delete their account if they have no outstanding
 * jobs pending, they can have editing jobs completed, fix the relations"*.
 *
 *   · OUTSTANDING (AVAILABLE / CLAIMED) → 409, raised BEFORE Stripe is touched.
 *   · COMPLETED ONLY (DELIVERED / CANCELLED) → the delete succeeds. The request
 *     row DETACHES (`creatorUserId → null`) and the EditorEarning under it is
 *     never touched, so the editor still gets paid.
 *
 * ═══ WHERE THE RULE LIVES NOW (owner, 2026-09-03, later the same day) ══════
 * *"Just get rid of the account deletion feature in its entirety. Creators
 * shouldn't be able to delete their accounts by themselves."* — so the creator
 * self-delete route is GONE (see `__tests__/no-creator-self-delete.guard.test.ts`).
 * The guard and the detach are in `lib/user-delete`, and the surviving caller
 * is the ADMIN delete (`DELETE /api/admin/users?id=`), which runs the same
 * order: guard → Stripe → delete. So this file drives that route: an admin
 * deleting a creator with an outstanding job must still be refused BEFORE
 * Stripe is touched, and a creator with only finished jobs must still detach
 * them rather than cascade into the editor's earning.
 *
 * The test drives the REAL `lib/user-delete` guard through the REAL admin route
 * against a prisma fake that reads its own `where` on every call, so a query
 * scoped to the editor role cannot be mistaken for one scoped to the creator
 * role, and an unscoped count cannot pass for a status-scoped one. Only Stripe
 * and the admin session are stubbed.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
  callerAdminGrants: async () => null,
}));

const cancelStripeSubscriptionMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/plan", () => ({
  cancelStripeSubscription: (...a: unknown[]) => cancelStripeSubscriptionMock(...a),
}));

vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn() }));

/**
 * The creator's editing jobs, as rows. `editRequest.count` FILTERS THEM by the
 * `where` it is handed rather than returning a fixed number, so
 * "only completed jobs" and "one pending job" are genuinely different worlds
 * and the guard's status predicate is under test rather than assumed.
 */
const db = vi.hoisted(() => ({
  editRequests: [] as { id: string; creatorUserId: string; status: string }[],
  /** EditorEarnings whose EDITOR is the user being deleted (the other guard). */
  earningsAsEditor: 0,
  /** In-flight PayoutTransfers for the user (the regression guard). */
  inFlightTransfers: 0,
}));

const userDeleteMock = vi.hoisted(() => vi.fn());
const earningWheres = vi.hoisted(() => [] as Record<string, unknown>[]);
const editRequestWheres = vi.hoisted(() => [] as Record<string, unknown>[]);

vi.mock("@/lib/prisma", () => {
  const editRequestCount = (args: { where: Record<string, unknown> }) => {
    const where = args.where;
    editRequestWheres.push(where);
    const status = where.status as { in?: string[] } | undefined;
    return Promise.resolve(
      db.editRequests.filter(
        (r) =>
          r.creatorUserId === where.creatorUserId &&
          (!status?.in || status.in.includes(r.status)),
      ).length,
    );
  };
  const editorEarningCount = (args: { where: Record<string, unknown> }) => {
    earningWheres.push(args.where);
    if ("editorUserId" in args.where) return Promise.resolve(db.earningsAsEditor);
    throw new Error(
      `unexpected editorEarning.count where: ${JSON.stringify(args.where)}`,
    );
  };
  const client = {
    $queryRaw: async () => [],
    $executeRaw: async () => 0,
    payoutTransfer: { count: async () => db.inFlightTransfers },
    payCycleFunding: { count: async () => 0 },
    escrowAccount: { findUnique: async () => null },
    escrowReservation: { count: async () => 0 },
    editorEarning: { count: editorEarningCount },
    editRequest: { count: editRequestCount },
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

import { DELETE } from "@/app/api/admin/users/route";
import { EDIT_REQUEST_STATUS } from "@/lib/editor/requests";

function delReq(): NextRequest {
  return new NextRequest("http://localhost/api/admin/users?id=creator-1", {
    method: "DELETE",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  earningWheres.length = 0;
  editRequestWheres.length = 0;
  db.editRequests = [];
  db.earningsAsEditor = 0;
  db.inFlightTransfers = 0;
  requireAdminMock.mockResolvedValue({ error: null });
  cancelStripeSubscriptionMock.mockResolvedValue(undefined);
  userDeleteMock.mockResolvedValue({ id: "creator-1" });
});

describe("RUGC-B-P1-03 — a creator with an OUTSTANDING editing job", () => {
  it.each([EDIT_REQUEST_STATUS.AVAILABLE, EDIT_REQUEST_STATUS.CLAIMED])(
    "REFUSES with 409 and never cancels Stripe (%s)",
    async (status) => {
      db.editRequests = [{ id: "er-1", creatorUserId: "creator-1", status }];

      const res = await DELETE(delReq());

      expect(res.status).toBe(409);
      // The whole point: nothing irreversible happens on a refusal.
      expect(cancelStripeSubscriptionMock).not.toHaveBeenCalled();
      expect(userDeleteMock).not.toHaveBeenCalled();
    },
  );

  it("tells them the wait is temporary and that finished jobs are fine", async () => {
    db.editRequests = [
      { id: "er-1", creatorUserId: "creator-1", status: EDIT_REQUEST_STATUS.CLAIMED },
    ];

    const res = await DELETE(delReq());
    const body = (await res.json()) as { error: string };

    // A dead end ("contact support") would be wrong: these resolve on their own.
    expect(body.error).toMatch(/in progress/i);
    expect(body.error).toMatch(/finished/i);
  });

  it("scopes the count to this creator AND to the outstanding statuses", async () => {
    await DELETE(delReq());

    const where = editRequestWheres.at(-1) as {
      creatorUserId: string;
      status: { in: string[] };
    };
    expect(where.creatorUserId).toBe("creator-1");
    // ⚠️ An UNSCOPED count would block every creator who ever raised a job,
    // which is the exact lockout the owner ruled against. DELIVERED and
    // CANCELLED must be absent.
    expect([...where.status.in].sort()).toEqual(["AVAILABLE", "CLAIMED"]);
  });
});

describe("RUGC-B-P1-03 — a creator whose editing jobs are all COMPLETED", () => {
  it.each([EDIT_REQUEST_STATUS.DELIVERED, EDIT_REQUEST_STATUS.CANCELLED])(
    "DELETES cleanly, cancelling Stripe only after the guard passed (%s)",
    async (status) => {
      db.editRequests = [{ id: "er-1", creatorUserId: "creator-1", status }];

      const res = await DELETE(delReq());

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
      expect(userDeleteMock).toHaveBeenCalledOnce();

      // Order still holds: guard, THEN the irreversible Stripe call, THEN the
      // delete. A completed history must not cost the creator their refund
      // path by cancelling before a refusal that never comes.
      const stripeAt = cancelStripeSubscriptionMock.mock.invocationCallOrder[0];
      const deleteAt = userDeleteMock.mock.invocationCallOrder[0];
      expect(cancelStripeSubscriptionMock).toHaveBeenCalledWith("creator-1");
      expect(stripeAt).toBeLessThan(deleteAt);
    },
  );

  it("does NOT delete the EditRequest or its EditorEarning — they detach", async () => {
    // The relation change is what makes this possible: `EditRequest.creator` is
    // onDelete: SetNull, so `tx.user.delete` is the ONLY destructive call the
    // transaction makes. Nothing in this file deletes an editRequest or an
    // editorEarning, and if the fix had been "delete the requests first" this
    // assertion is what would have caught it.
    db.editRequests = [
      { id: "er-1", creatorUserId: "creator-1", status: EDIT_REQUEST_STATUS.DELIVERED },
    ];

    const res = await DELETE(delReq());

    expect(res.status).toBe(200);
    // Only ever COUNTED, never deleted or updated: the fake exposes no
    // editRequest.deleteMany/updateMany, so touching one would throw here.
    expect(editRequestWheres.length).toBeGreaterThan(0);
  });
});

describe("RUGC-B-P1-03 — the guards this change did NOT touch still hold", () => {
  it("an EDITOR who is owed money still 409s, Stripe untouched", async () => {
    db.earningsAsEditor = 2;

    const res = await DELETE(delReq());

    expect(res.status).toBe(409);
    expect(cancelStripeSubscriptionMock).not.toHaveBeenCalled();
    expect(userDeleteMock).not.toHaveBeenCalled();
    // Proven to be the EDITOR-scoped query, not the creator-scoped one.
    expect(earningWheres.some((w) => "editorUserId" in w)).toBe(true);
  });

  it("an in-flight payout still 409s, Stripe untouched", async () => {
    db.inFlightTransfers = 1;

    const res = await DELETE(delReq());

    expect(res.status).toBe(409);
    expect(cancelStripeSubscriptionMock).not.toHaveBeenCalled();
  });

  it("maps a P2003 that slips past the guard to 409, never a 500", async () => {
    // Belt-and-braces: any FUTURE Restrict added under the User cascade must not
    // be able to repeat the irreversible-then-fail sequence as an unmapped 500.
    // The mapping lives in `lib/user-delete` (RecordsMustBeKeptError) so every
    // delete route gets it, not only the one this test happens to drive.
    userDeleteMock.mockImplementation(() => {
      throw new Prisma.PrismaClientKnownRequestError(
        'Foreign key constraint violated on the constraint: "SomeFuture_fkey"',
        { code: "P2003", clientVersion: "0.0.0", meta: {} },
      );
    });

    const res = await DELETE(delReq());

    expect(res.status).toBe(409);
  });
});

describe("RUGC-B-P1-03 — the outstanding-status list cannot drift", () => {
  it("every CHECK-allowed status is classified, and only the live pair blocks", async () => {
    // `lib/user-delete.ts` spells the pair out locally rather than importing it
    // (that module is on four delete routes and must stay light). This is what
    // stops the copy drifting, and what forces a decision if a FIFTH status is
    // ever added to the EditRequest_status_known CHECK.
    const all = Object.values(EDIT_REQUEST_STATUS).sort();
    expect(all).toEqual(["AVAILABLE", "CANCELLED", "CLAIMED", "DELIVERED"]);

    const blocked: string[] = [];
    for (const status of all) {
      vi.clearAllMocks();
      cancelStripeSubscriptionMock.mockResolvedValue(undefined);
      userDeleteMock.mockResolvedValue({ id: "creator-1" });
      db.editRequests = [{ id: "er-1", creatorUserId: "creator-1", status }];
      const res = await DELETE(delReq());
      if (res.status === 409) blocked.push(status);
    }

    expect(blocked).toEqual(["AVAILABLE", "CLAIMED"]);
  });
});
