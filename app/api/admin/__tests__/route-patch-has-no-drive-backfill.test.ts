/**
 * PATCH /api/admin — THE PLAN WRITE NO LONGER CARRIES A DRIVE-FOLDER BACKFILL.
 *
 * ═══ WHAT THIS FILE USED TO BE, AND WHY IT CHANGED ════════════════════════
 * It was `route-patch-ultra-downgrade.test.ts`, and it pinned a `demotedFromUltra`
 * trigger in this route: an ULTRA → non-ULTRA plan write ran
 * `demoteUltraDriveFolders` in the SAME transaction, so a legacy creator whose
 * `folderId` still pointed at the RAW inbox (both `rawFolderId` and
 * `readyFolderId` null) could not be auto-imported and published unedited the
 * moment the worker's READY-only hold released.
 *
 * The HAZARD is unchanged and still real. What moved is the MOMENT OF RELEASE.
 * Spec Q17 deleted the ULTRA plan, and the worker's hold is no longer keyed on a
 * plan at all — it is keyed on roster MEMBERSHIP (`isVaManagedDriveOwner` in
 * lib/drive/va-working-hours.ts). A plan write therefore releases nothing, and a
 * plan-keyed backfill here would be dead code whose mere presence would imply the
 * hazard was covered on a path where it is not.
 *
 * ═══ WHERE THE COVERAGE WENT (it was moved, not dropped) ══════════════════
 *   - the remediation itself → the roster delete, atomically with it:
 *     DELETE /api/admin/ultra/va-assignments
 *     (app/api/admin/ultra/va-assignments/__tests__/route.test.ts —
 *      "backfills rawFolderId from folderId for the unassigned creator, in the
 *       SAME tx")
 *   - the backfill's own contract (both-null only, inactive rows included, ""
 *     folderId skipped) → lib/drive/__tests__/demote-ultra-folders.test.ts
 *   - the release seam → lib/drive/__tests__/downgrade-autopublish-blocker.test.ts
 *
 * ═══ WHAT THIS FILE PINS NOW ══════════════════════════════════════════════
 *   1. a plan write through PATCH /api/admin touches NO drive-watch folder, on
 *      any transition — including from a residual ULTRA row;
 *   2. it does not open a transaction to do so (the tx existed only to make the
 *      plan write and the backfill atomic);
 *   3. the remediation is still WIRED somewhere — a source pin on the roster
 *      delete, so this coverage cannot evaporate by someone deleting the call
 *      and leaving three files of prose behind.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { resolveDriveImportFolderId } from "@/lib/drive/va-working-hours";

const requireAdminMock = vi.hoisted(() => vi.fn());
const cancelStripeSubscriptionMock = vi.hoisted(() => vi.fn());

const h = vi.hoisted(() => {
  const store: {
    user: { id: string; plan: string; stripeSubscriptionId: string | null };
  } = {
    user: { id: "u-1", plan: "ULTRA", stripeSubscriptionId: "admin-override" },
  };
  const spies = {
    userUpdate: vi.fn(),
    transaction: vi.fn(),
    driveFindMany: vi.fn(),
    driveUpdate: vi.fn(),
  };
  return { store, spies };
});

vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

vi.mock("@/lib/plan", () => ({
  ADMIN_OVERRIDE_SUBSCRIPTION_ID: "admin-override",
  DUAL_ACCOUNT_SUBSCRIPTION_ID: "dual-account-max",
  cancelStripeSubscription: (...args: unknown[]) =>
    cancelStripeSubscriptionMock(...args),
  // D-7: the route's real-subscription guard now covers the PLAN branch too and
  // reads this shared predicate. Real implementation, not a stub.
  isRealStripeSubscriptionId: (id: unknown) =>
    typeof id === "string" && id.startsWith("sub_"),
}));

/**
 * The fake keeps a REAL `driveWatchFolder` delegate — both at top level and
 * inside `$transaction` — so "no folder was touched" is a genuine observation
 * rather than an artefact of an absent mock that would have thrown anyway.
 */
vi.mock("@/lib/prisma", () => {
  const driveWatchFolder = {
    findMany: (...a: unknown[]) => {
      h.spies.driveFindMany(...a);
      return Promise.resolve([]);
    },
    update: (...a: unknown[]) => {
      h.spies.driveUpdate(...a);
      return Promise.resolve({});
    },
  };
  return {
    prisma: {
      user: {
        findUnique: async () => ({
          id: h.store.user.id,
          plan: h.store.user.plan,
          stripeSubscriptionId: h.store.user.stripeSubscriptionId,
        }),
        update: async (args: {
          where: { id: string };
          data: Record<string, unknown>;
        }) => {
          h.spies.userUpdate(args);
          if (typeof args.data.plan === "string") {
            h.store.user.plan = args.data.plan;
          }
          if (
            args.data.stripeSubscriptionId === null ||
            typeof args.data.stripeSubscriptionId === "string"
          ) {
            h.store.user.stripeSubscriptionId =
              args.data.stripeSubscriptionId as string | null;
          }
          return { id: args.where.id };
        },
      },
      driveWatchFolder,
      $transaction: async (cb: (tx: unknown) => Promise<unknown>) => {
        h.spies.transaction();
        return cb({ user: { update: async () => ({}) }, driveWatchFolder });
      },
    },
  };
});

import { PATCH } from "../route";

function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "u-admin", error: null });
  h.store.user = {
    id: "u-1",
    plan: "ULTRA",
    stripeSubscriptionId: "admin-override",
  };
});

describe("PATCH /api/admin — the plan write is JUST a plan write", () => {
  it("residual ULTRA → PRO: writes the plan and reads/writes NO drive folder", async () => {
    const res = await PATCH(patchReq({ userId: "u-1", plan: "PRO" }));
    expect(res.status).toBe(200);
    expect(h.store.user.plan).toBe("PRO");
    expect(h.spies.userUpdate).toHaveBeenCalledTimes(1);
    expect(h.spies.driveFindMany).not.toHaveBeenCalled();
    expect(h.spies.driveUpdate).not.toHaveBeenCalled();
    // …and no transaction was opened: the tx existed ONLY to make the plan write
    // and the (now relocated) backfill atomic.
    expect(h.spies.transaction).not.toHaveBeenCalled();
  });

  it("the trialDays plan path (→ FREE) is likewise folder-free", async () => {
    const res = await PATCH(patchReq({ userId: "u-1", trialDays: 0 }));
    expect(res.status).toBe(200);
    expect(h.store.user.plan).toBe("FREE");
    expect(h.spies.driveFindMany).not.toHaveBeenCalled();
    expect(h.spies.driveUpdate).not.toHaveBeenCalled();
  });

  it("a never-managed creator's plan change is folder-free too (it always was)", async () => {
    /**
     * ⛳ MOVED TO THE NEW RULING (2026-09-10), NOT WEAKENED. The SUBJECT — no
     * Drive folder read on a plan write — is unchanged and still asserted
     * below. `plan: "FREE"` now requires `confirmCancellation: true` (428
     * without it), because it CANCELS a Stripe subscription immediately and
     * un-prorated; see route-patch-free-cancel-safety.test.ts. This row has a
     * null subscription id, so no Stripe call happens either way.
     */
    h.store.user = { id: "u-1", plan: "PRO", stripeSubscriptionId: null };
    const res = await PATCH(
      patchReq({ userId: "u-1", plan: "FREE", confirmCancellation: true }),
    );
    expect(res.status).toBe(200);
    expect(h.store.user.plan).toBe("FREE");
    expect(h.spies.driveFindMany).not.toHaveBeenCalled();
    expect(h.spies.driveUpdate).not.toHaveBeenCalled();
  });

  it('400s rather than resurrecting the tier: plan "ULTRA" is not accepted', async () => {
    const res = await PATCH(patchReq({ userId: "u-1", plan: "ULTRA" }));
    expect(res.status).toBe(400);
    expect(h.spies.userUpdate).not.toHaveBeenCalled();
  });
});

describe("the remediation is still wired — on the roster-delete path", () => {
  const repoRoot = path.resolve(__dirname, "../../../..");

  // ⬅️ REPOINTED 2026-08-26, NOT DELETED. This asserted that
  // `DELETE /api/admin/ultra/va-assignments` called
  // `demoteUltraDriveFolders(tx, creatorUserId)` in the same transaction.
  // BOTH are gone: the admin/ultra tree went with the tier, and
  // lib/drive/demote-ultra-folders.ts went with it.
  //
  // The HAZARD did not go — a creator taken off the roster must stop having
  // their footage held — but the REMEDY changed shape, and that is why the
  // backfill could be deleted rather than moved. The hold is no longer a
  // stored folder state that a delete has to go and undo: it is a LIVE
  // predicate, `isVaManagedDriveOwner` -> `isVaManagedFulfilmentActive`, which
  // the worker re-reads every tick. Deleting the assignment therefore releases
  // the hold on the next tick with nothing to remediate.
  //
  // So the guard now pins THAT: the org-side roster delete is the one that
  // exists, and the release is keyed on the roster read rather than on a
  // one-shot backfill. If someone re-freezes the hold into stored state, the
  // second assertion here goes red and the backfill has to come back with it.
  it("the roster delete releases the hold through a LIVE predicate, not a backfill", () => {
    const route = readFileSync(
      path.join(repoRoot, "app/api/brand/team/va-assignments/route.ts"),
      "utf8",
    );
    expect(route).toMatch(/prisma\.vaAssignment\.delete\(/);
    // No resurrected backfill on the path that replaced it.
    expect(route).not.toMatch(/demoteUltraDriveFolders/);

    // …and the hold itself reads the roster live, which is what makes the
    // delete sufficient on its own.
    const gate = readFileSync(
      path.join(repoRoot, "lib/drive/va-working-hours.ts"),
      "utf8",
    );
    expect(gate).toMatch(/export function isVaManagedDriveOwner/);
    expect(gate).toMatch(/isVaManagedFulfilmentActive\(owner\)/);
  });

  it("app/api/admin/route.ts does NOT re-acquire a drive-folder backfill", () => {
    const src = readFileSync(
      path.join(repoRoot, "app/api/admin/route.ts"),
      "utf8",
    );
    // The reference in the tombstone comment is prose; an actual CALL is not.
    expect(src).not.toMatch(/await\s+demoteUltraDriveFolders\(/);
  });
});

describe("the hazard the backfill exists for is unchanged", () => {
  it("a both-null legacy row still imports from folderId until it is remediated", () => {
    // This is the state the roster delete must fix — pinned here so the reason
    // the remediation exists stays legible from the route that lost it.
    expect(
      resolveDriveImportFolderId(
        // ⬅️ The `isUltra` second argument is gone with the tier; the `false`
        // this case passed IS what the one-argument function now always does.
        { folderId: "raw-inbox-id", rawFolderId: null, readyFolderId: null },
      ),
    ).toBe("raw-inbox-id");
    // After the backfill, the same row fail-closes.
    expect(
      resolveDriveImportFolderId(
        {
          folderId: "raw-inbox-id",
          rawFolderId: "raw-inbox-id",
          readyFolderId: null,
        },
      ),
    ).toBeNull();
  });
});
