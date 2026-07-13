/**
 * End-to-end tests for PATCH /api/admin — the ULTRA → non-ULTRA drive-folder
 * fail-closed backfill.
 *
 * BLOCKER under test: a creator provisioned on ULTRA before the two-folder
 * columns existed has folderId pointing at the RAW inbox and rawFolderId /
 * readyFolderId both null. On today's code an admin downgrade flips User.plan
 * off ULTRA and the worker would auto-import (and publish) that RAW footage.
 * The fix backfills rawFolderId = folderId in the SAME transaction as the plan
 * write, flipping the row into resolveDriveImport's fail-closed skip branch.
 *
 * The prisma fake below is STAGING/COMMIT: writes land in a staging copy and
 * are committed only if the $transaction callback resolves — so a throwing
 * backfill leaves the plan write rolled back (transactional-invariant test).
 * findMany honors the where-clause, so the both-null / owner guards are
 * exercised for real.
 *
 * NOT filtered on isActive (deliberately, matching demoteUltraDriveFolders'
 * contract): PATCH /api/campaigns/[id]/drive-watch can reactivate a legacy
 * both-null row with no re-remediation, so this backfill must reach inactive
 * rows too — see lib/drive/demote-ultra-folders.ts's docblock.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { resolveDriveImportFolderId } from "@/lib/drive/va-working-hours";

interface FakeFolder {
  id: string;
  userId: string;
  isActive: boolean;
  folderId: string;
  rawFolderId: string | null;
  readyFolderId: string | null;
}

const requireAdminMock = vi.hoisted(() => vi.fn());
const cancelStripeSubscriptionMock = vi.hoisted(() => vi.fn());

const h = vi.hoisted(() => {
  const store: {
    user: { id: string; plan: string; stripeSubscriptionId: string | null };
    folders: Array<{
      id: string;
      userId: string;
      isActive: boolean;
      folderId: string;
      rawFolderId: string | null;
      readyFolderId: string | null;
    }>;
    failFolderUpdate: boolean;
  } = {
    user: { id: "u-1", plan: "ULTRA", stripeSubscriptionId: "admin-override" },
    folders: [],
    failFolderUpdate: false,
  };
  return { store };
});

vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

vi.mock("@/lib/plan", () => ({
  ADMIN_OVERRIDE_SUBSCRIPTION_ID: "admin-override",
  cancelStripeSubscription: (...args: unknown[]) =>
    cancelStripeSubscriptionMock(...args),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: async () => ({
        id: h.store.user.id,
        plan: h.store.user.plan,
        stripeSubscriptionId: h.store.user.stripeSubscriptionId,
      }),
    },
    // Staging/commit interactive transaction: the callback mutates staging
    // copies; committed state is replaced only if the callback resolves.
    $transaction: async (
      cb: (tx: {
        user: {
          update: (args: {
            where: { id: string };
            data: Record<string, unknown>;
          }) => Promise<unknown>;
        };
        driveWatchFolder: {
          findMany: (args: {
            where: {
              userId: string;
              rawFolderId: null;
              readyFolderId: null;
            };
            select: { id: true; folderId: true };
          }) => Promise<Array<{ id: string; folderId: string }>>;
          update: (args: {
            where: { id: string };
            data: { rawFolderId: string };
          }) => Promise<unknown>;
        };
      }) => Promise<unknown>,
    ) => {
      const stagedUser = { ...h.store.user };
      const stagedFolders: FakeFolder[] = h.store.folders.map((r) => ({ ...r }));
      const tx = {
        user: {
          async update(args: {
            where: { id: string };
            data: Record<string, unknown>;
          }): Promise<unknown> {
            if (typeof args.data.plan === "string") {
              stagedUser.plan = args.data.plan;
            }
            if (
              args.data.stripeSubscriptionId === null ||
              typeof args.data.stripeSubscriptionId === "string"
            ) {
              stagedUser.stripeSubscriptionId =
                args.data.stripeSubscriptionId as string | null;
            }
            return stagedUser;
          },
        },
        driveWatchFolder: {
          async findMany(args: {
            where: {
              userId: string;
              rawFolderId: null;
              readyFolderId: null;
            };
            select: { id: true; folderId: true };
          }): Promise<Array<{ id: string; folderId: string }>> {
            const { userId, rawFolderId, readyFolderId } = args.where;
            return stagedFolders
              .filter(
                (r) =>
                  r.userId === userId &&
                  r.rawFolderId === rawFolderId &&
                  r.readyFolderId === readyFolderId,
              )
              .map((r) => ({ id: r.id, folderId: r.folderId }));
          },
          async update(args: {
            where: { id: string };
            data: { rawFolderId: string };
          }): Promise<unknown> {
            if (h.store.failFolderUpdate) {
              throw new Error("simulated backfill failure");
            }
            const idx = stagedFolders.findIndex((r) => r.id === args.where.id);
            stagedFolders[idx] = {
              ...stagedFolders[idx],
              rawFolderId: args.data.rawFolderId,
            };
            return stagedFolders[idx];
          },
        },
      };
      const result = await cb(tx);
      // Commit.
      h.store.user = stagedUser;
      h.store.folders = stagedFolders;
      return result;
    },
  },
}));

import { PATCH } from "../route";

function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const legacyUltraFolder = (over: Partial<FakeFolder> = {}): FakeFolder => ({
  id: "f-legacy",
  userId: "u-1",
  isActive: true,
  folderId: "raw-inbox-id",
  rawFolderId: null,
  readyFolderId: null,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "u-admin", error: null });
  h.store.user = {
    id: "u-1",
    plan: "ULTRA",
    stripeSubscriptionId: "admin-override",
  };
  h.store.folders = [];
  h.store.failFolderUpdate = false;
});

describe("PATCH /api/admin — ULTRA→non-ULTRA backfills legacy drive folders", () => {
  it("ULTRA→PRO: persists rawFolderId = folderId and the row then fail-closes on resolve", async () => {
    h.store.folders = [legacyUltraFolder()];
    const res = await PATCH(patchReq({ userId: "u-1", plan: "PRO" }));
    expect(res.status).toBe(200);
    expect(h.store.user.plan).toBe("PRO");

    const folder = h.store.folders[0];
    expect(folder.rawFolderId).toBe("raw-inbox-id");
    // The persisted row now skips (fail-closed) instead of importing RAW.
    expect(
      resolveDriveImportFolderId(
        {
          folderId: folder.folderId,
          rawFolderId: folder.rawFolderId,
          readyFolderId: folder.readyFolderId,
        },
        false,
      ),
    ).toBeNull();
  });

  it("ULTRA→FREE via trialDays:0 also backfills (the trialDays plan path)", async () => {
    h.store.folders = [legacyUltraFolder({ folderId: "raw-2" })];
    const res = await PATCH(patchReq({ userId: "u-1", trialDays: 0 }));
    expect(res.status).toBe(200);
    expect(h.store.user.plan).toBe("FREE");
    expect(h.store.folders[0].rawFolderId).toBe("raw-2");
  });

  it("Finding 1 regression: an INACTIVE legacy real folder is ALSO backfilled (reactivation via PATCH has no re-remediation)", async () => {
    h.store.folders = [legacyUltraFolder({ id: "f-inactive", isActive: false, folderId: "raw-3" })];
    const res = await PATCH(patchReq({ userId: "u-1", plan: "PRO" }));
    expect(res.status).toBe(200);
    expect(h.store.user.plan).toBe("PRO");

    const folder = h.store.folders[0];
    expect(folder.rawFolderId).toBe("raw-3");
    // Even after a later self-serve reactivation (isActive → true, rawFolderId
    // untouched by that PATCH), the row is already fail-closed.
    expect(
      resolveDriveImportFolderId(
        { folderId: folder.folderId, rawFolderId: folder.rawFolderId, readyFolderId: folder.readyFolderId },
        false,
      ),
    ).toBeNull();
  });

  it("does NOT clobber a downgraded creator's already-configured READY folder", async () => {
    h.store.folders = [
      {
        id: "f-ready",
        userId: "u-1",
        isActive: true,
        folderId: "main",
        rawFolderId: "raw",
        readyFolderId: "ready",
      },
    ];
    const res = await PATCH(patchReq({ userId: "u-1", plan: "MAX" }));
    expect(res.status).toBe(200);
    const folder = h.store.folders[0];
    expect(folder.rawFolderId).toBe("raw");
    expect(folder.readyFolderId).toBe("ready");
    expect(
      resolveDriveImportFolderId(
        { folderId: "main", rawFolderId: "raw", readyFolderId: "ready" },
        false,
      ),
    ).toBe("ready");
  });
});

describe("PATCH /api/admin — never-ULTRA users are untouched", () => {
  it("PRO→FREE (never ULTRA): the single-folder row keeps importing from folderId", async () => {
    h.store.user = { id: "u-1", plan: "PRO", stripeSubscriptionId: null };
    h.store.folders = [legacyUltraFolder({ folderId: "solo" })];
    const res = await PATCH(patchReq({ userId: "u-1", plan: "FREE" }));
    expect(res.status).toBe(200);
    expect(h.store.user.plan).toBe("FREE");

    const folder = h.store.folders[0];
    expect(folder.rawFolderId).toBeNull(); // NOT backfilled
    expect(
      resolveDriveImportFolderId(
        {
          folderId: folder.folderId,
          rawFolderId: folder.rawFolderId,
          readyFolderId: folder.readyFolderId,
        },
        false,
      ),
    ).toBe("solo");
  });
});

describe("PATCH /api/admin — transactional invariant", () => {
  it("a throwing backfill rolls the plan write back (user stays ULTRA) and surfaces as a 500 JSON body, not a bodyless crash", async () => {
    h.store.folders = [legacyUltraFolder()];
    h.store.failFolderUpdate = true;

    // Before the tranche-1 JSON error boundary sweep, this throw escaped the
    // route uncaught (the promise rejected) — the exact "Unexpected end of
    // JSON input" bug class: a client's blind res.json() would explode on
    // the resulting bodyless response. withJsonErrorBoundary now catches it
    // and returns a real 500 envelope instead.
    const res = await PATCH(patchReq({ userId: "u-1", plan: "PRO" }));
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: "Internal server error" });

    // Rolled back: plan unchanged, folder unremediated.
    expect(h.store.user.plan).toBe("ULTRA");
    expect(h.store.folders[0].rawFolderId).toBeNull();
  });
});
