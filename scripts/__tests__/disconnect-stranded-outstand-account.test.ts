/**
 * scripts/disconnect-stranded-outstand-account.ts — the one-off that
 * disconnects the last live Outstand row.
 *
 * Mocked prisma only, never a live DB. What is pinned here:
 *   - importing the module never starts a run (the `require.main` guard) —
 *     this script's default target is the PRODUCTION database;
 *   - the DRY RUN really is read-only: no UPDATE at all;
 *   - `--apply` writes disconnectedAt on that one row, and only when the
 *     pins (id, provider, platform, handle) still match;
 *   - a recycled cuid, a non-OUTSTAND row, or a handle that is not
 *     @quadtradewayz is refused rather than disconnected;
 *   - already-disconnected is a no-op, not a second write.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    connectedAccount: { findUnique: vi.fn(), updateMany: vi.fn() },
    $disconnect: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import {
  decideDisconnect,
  main,
  STRANDED_OUTSTAND_ACCOUNT_ID,
  LIVE_POST_FOR_ME_TWIN_ID,
  EXPECTED_USERNAME,
  type AccountSnapshot,
} from "@/scripts/disconnect-stranded-outstand-account";

const liveRow = (
  over: Partial<AccountSnapshot> = {},
): AccountSnapshot => ({
  id: STRANDED_OUTSTAND_ACCOUNT_ID,
  provider: "OUTSTAND",
  platform: "INSTAGRAM",
  username: EXPECTED_USERNAME,
  disconnectedAt: null,
  campaignId: null,
  userId: "user_quadri",
  ...over,
});

describe("importing the module never starts a run", () => {
  it("issues no query just from the import (the require.main guard)", () => {
    expect(mocks.prisma.connectedAccount.findUnique).not.toHaveBeenCalled();
    expect(mocks.prisma.connectedAccount.updateMany).not.toHaveBeenCalled();
  });
});

describe("decideDisconnect", () => {
  it("disconnects the pinned live Outstand row", () => {
    expect(decideDisconnect(liveRow())).toEqual({ action: "disconnect" });
  });

  it("is a no-op when the row is already disconnected", () => {
    expect(
      decideDisconnect(liveRow({ disconnectedAt: new Date("2026-08-24") })),
    ).toEqual({ action: "already-disconnected" });
  });

  it("refuses a missing row", () => {
    const d = decideDisconnect(null);
    expect(d.action).toBe("refuse");
  });

  it("refuses a recycled id that is no longer OUTSTAND", () => {
    const d = decideDisconnect(liveRow({ provider: "POST_FOR_ME" }));
    expect(d).toEqual({
      action: "refuse",
      reason: "provider is POST_FOR_ME, not OUTSTAND",
    });
  });

  it("refuses a handle that is not @quadtradewayz", () => {
    const d = decideDisconnect(liveRow({ username: "someoneelse" }));
    expect(d.action).toBe("refuse");
    if (d.action === "refuse") expect(d.reason).toMatch(/someoneelse/);
  });

  it("accepts a leading @ on the stored username", () => {
    expect(decideDisconnect(liveRow({ username: "@quadtradewayz" }))).toEqual({
      action: "disconnect",
    });
  });

  it("refuses a platform that is not INSTAGRAM", () => {
    const d = decideDisconnect(liveRow({ platform: "TIKTOK" }));
    expect(d.action).toBe("refuse");
  });
});

describe("main()", () => {
  const ORIGINAL_ARGV = process.argv;

  const dbRow = {
    ...liveRow(),
    user: { email: "quadriyahyak@gmail.com", name: "Quadri Kolawole" },
  };
  const twinRow = {
    id: LIVE_POST_FOR_ME_TWIN_ID,
    provider: "POST_FOR_ME",
    platform: "INSTAGRAM",
    username: EXPECTED_USERNAME,
    disconnectedAt: null,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.prisma.connectedAccount.findUnique.mockImplementation(
      ({ where: { id } }: { where: { id: string } }) => {
        if (id === STRANDED_OUTSTAND_ACCOUNT_ID) return Promise.resolve(dbRow);
        if (id === LIVE_POST_FOR_ME_TWIN_ID) return Promise.resolve(twinRow);
        return Promise.resolve(null);
      },
    );
    mocks.prisma.connectedAccount.updateMany.mockResolvedValue({ count: 1 });
  });

  afterEach(() => {
    process.argv = ORIGINAL_ARGV;
    vi.restoreAllMocks();
  });

  it("writes NOTHING without --apply", async () => {
    process.argv = ["node", "disconnect-stranded-outstand-account.ts"];

    await main();

    expect(mocks.prisma.connectedAccount.findUnique).toHaveBeenCalled();
    expect(mocks.prisma.connectedAccount.updateMany).not.toHaveBeenCalled();
  });

  it("sets disconnectedAt on the pinned row with --apply", async () => {
    process.argv = [
      "node",
      "disconnect-stranded-outstand-account.ts",
      "--apply",
    ];

    await main();

    expect(mocks.prisma.connectedAccount.updateMany).toHaveBeenCalledTimes(1);
    expect(mocks.prisma.connectedAccount.updateMany).toHaveBeenCalledWith({
      where: {
        id: STRANDED_OUTSTAND_ACCOUNT_ID,
        provider: "OUTSTAND",
        disconnectedAt: null,
      },
      data: { disconnectedAt: expect.any(Date) },
    });
  });

  it("does not write when the row is already disconnected, even with --apply", async () => {
    mocks.prisma.connectedAccount.findUnique.mockImplementation(
      ({ where: { id } }: { where: { id: string } }) => {
        if (id === STRANDED_OUTSTAND_ACCOUNT_ID) {
          return Promise.resolve({
            ...dbRow,
            disconnectedAt: new Date("2026-08-24"),
          });
        }
        if (id === LIVE_POST_FOR_ME_TWIN_ID) return Promise.resolve(twinRow);
        return Promise.resolve(null);
      },
    );
    process.argv = [
      "node",
      "disconnect-stranded-outstand-account.ts",
      "--apply",
    ];

    await main();

    expect(mocks.prisma.connectedAccount.updateMany).not.toHaveBeenCalled();
  });

  it("does not write when the row is no longer OUTSTAND, even with --apply", async () => {
    mocks.prisma.connectedAccount.findUnique.mockImplementation(
      ({ where: { id } }: { where: { id: string } }) => {
        if (id === STRANDED_OUTSTAND_ACCOUNT_ID) {
          return Promise.resolve({ ...dbRow, provider: "POST_FOR_ME" });
        }
        if (id === LIVE_POST_FOR_ME_TWIN_ID) return Promise.resolve(twinRow);
        return Promise.resolve(null);
      },
    );
    process.argv = [
      "node",
      "disconnect-stranded-outstand-account.ts",
      "--apply",
    ];

    await main();

    expect(mocks.prisma.connectedAccount.updateMany).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
  });
});
