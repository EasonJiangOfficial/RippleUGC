/**
 * scripts/repair-superseded-accounts.ts — the one-off that retires the
 * duplicate rows the cross-provider reconnect bug already made in production.
 *
 * Mocked prisma only, never a live DB. What is pinned here:
 *   - importing the module never starts a run (the `require.main` guard) —
 *     this script's default target is the PRODUCTION database;
 *   - the DRY RUN really is read-only: no UPDATE, no retire pass, at all;
 *   - the grouping rule is the same rule the live path uses, including its
 *     safety rail (never merge two rows that share a provider) and its refusal
 *     to match on a handle that is really a provider id;
 *   - the survivor is the NEWEST row that is NOT on a retired provider. Plain
 *     "newest wins" was correct only while the newest row was the one the
 *     creator had just reconnected and could see working. Once OUTSTAND was
 *     retired (2026-08-24) the newest row became the DEAD one, and the rule
 *     inverted into "retire the account that still works".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    connectedAccount: { findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    postTarget: { findMany: vi.fn(), count: vi.fn(), updateMany: vi.fn() },
    $transaction: vi.fn(),
    $disconnect: vi.fn(),
  },
  findSupersededAccounts: vi.fn(),
  retireSupersededAccounts: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/accounts/retire-superseded", async (importOriginal) => ({
  // normalizeHandle is the real one — the grouping rule under test IS that
  // function applied per row, so stubbing it would test nothing.
  ...(await importOriginal<
    typeof import("@/lib/accounts/retire-superseded")
  >()),
  findSupersededAccounts: (...a: unknown[]) => mocks.findSupersededAccounts(...a),
  retireSupersededAccounts: (...a: unknown[]) =>
    mocks.retireSupersededAccounts(...a),
}));

import {
  groupDuplicateCandidates,
  main,
  type CandidateRow,
} from "@/scripts/repair-superseded-accounts";

const row = (over: Partial<CandidateRow> = {}): CandidateRow => ({
  id: "ca_1",
  userId: "u1",
  platform: "INSTAGRAM",
  username: "ftc.develops",
  provider: "POST_FOR_ME",
  platformUserId: "17841426004801",
  campaignId: null,
  createdAt: new Date("2026-01-01"),
  ...over,
});

const OUTSTAND = (over: Partial<CandidateRow> = {}) =>
  row({
    id: "ca_new",
    provider: "OUTSTAND",
    platformUserId: "28233288879639",
    createdAt: new Date("2026-08-20"),
    ...over,
  });

describe("importing the module never starts a run", () => {
  it("issues no query just from the import (the require.main guard)", () => {
    // Without the guard, importing this file — in a test, or by any tooling
    // that walks scripts/ — runs it against DATABASE_URL, which is production.
    expect(mocks.prisma.connectedAccount.findMany).not.toHaveBeenCalled();
  });
});

describe("groupDuplicateCandidates", () => {
  it("pairs a Post-for-Me row with the Outstand row, keeping the LIVE one", () => {
    const groups = groupDuplicateCandidates([row(), OUTSTAND()]);

    expect(groups).toHaveLength(1);
    // The Outstand row is newer, but it is retired, so the Post-for-Me row
    // survives and the dead row is the one retired.
    expect(groups[0].survivor.id).toBe("ca_1");
    expect(groups[0].rows.map((r) => r.id)).toEqual(["ca_1", "ca_new"]);
  });

  it("never makes a retired-provider row the survivor", () => {
    // THE REGRESSION THIS PINS, measured on production 2026-08-24:
    // INSTAGRAM @quadtradewayz had a POST_FOR_ME row created 2026-07-23 with 62
    // published posts and the campaign link, and an OUTSTAND row created
    // 2026-08-21 with nothing. Plain "newest wins" picked the OUTSTAND row and
    // would have soft-retired the account the creator actually earns from.
    const groups = groupDuplicateCandidates([
      row({ id: "ca_pfm", createdAt: new Date("2026-07-23") }),
      OUTSTAND({ id: "ca_outstand", createdAt: new Date("2026-08-21") }),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0].survivor.id).toBe("ca_pfm");
  });

  it("picks the NEWEST eligible row as the survivor, not the first one seen", () => {
    // Among rows that are still on a live provider, newest still wins — that
    // is the one the creator just reconnected and can see working.
    const groups = groupDuplicateCandidates([
      row({ id: "ca_a", createdAt: new Date("2026-01-01") }),
      OUTSTAND({ id: "ca_b", createdAt: new Date("2026-06-01") }),
      row({
        id: "ca_c",
        provider: "META_DIRECT",
        platformUserId: "999",
        createdAt: new Date("2026-08-20"),
      }),
    ]);

    expect(groups[0].survivor.id).toBe("ca_c");
  });

  it("NEVER groups two rows that share a provider", () => {
    // Production holds 119 user+platform pairs with more than one account.
    // Within one provider a different platformUserId really is a different
    // account, so a same-provider group is not a duplicate — it is two people's
    // worth of history one bad UPDATE away from being lost.
    const groups = groupDuplicateCandidates([
      row({ id: "ca_a", platformUserId: "111" }),
      row({ id: "ca_b", platformUserId: "222" }),
    ]);

    expect(groups).toEqual([]);
  });

  it("keeps two genuinely different handles apart", () => {
    expect(
      groupDuplicateCandidates([
        row({ id: "ca_a", username: "brand.main" }),
        OUTSTAND({ id: "ca_b", username: "brand.alt" }),
      ]),
    ).toEqual([]);
  });

  it("keeps the same handle on different platforms apart", () => {
    expect(
      groupDuplicateCandidates([
        row({ id: "ca_a", platform: "INSTAGRAM" }),
        OUTSTAND({ id: "ca_b", platform: "TIKTOK" }),
      ]),
    ).toEqual([]);
  });

  it("keeps the same handle belonging to two different creators apart", () => {
    // Two creators can hold the same @handle in our table (one of them is
    // wrong, or it was transferred) — merging across users would hand one
    // creator's scheduled posts to another.
    expect(
      groupDuplicateCandidates([
        row({ id: "ca_a", userId: "u1" }),
        OUTSTAND({ id: "ca_b", userId: "u2" }),
      ]),
    ).toEqual([]);
  });

  it("drops a row whose handle is really the provider's own id", () => {
    // The callback falls back to `username || platformUserId`. Matching a raw
    // provider id against a handle is meaningless.
    // Both rows carry the same string as handle AND as provider id, so a rule
    // that only compared handles would happily merge them.
    expect(
      groupDuplicateCandidates([
        row({ id: "ca_a", username: "28233288879639", platformUserId: "28233288879639" }),
        OUTSTAND({ id: "ca_b", username: "28233288879639" }),
      ]),
    ).toEqual([]);
  });

  it("drops a row with a blank or whitespace-only handle", () => {
    expect(
      groupDuplicateCandidates([
        row({ id: "ca_a", username: "" }),
        OUTSTAND({ id: "ca_b", username: "   " }),
      ]),
    ).toEqual([]);
  });

  it("matches through @, case and whitespace differences", () => {
    const groups = groupDuplicateCandidates([
      row({ username: " @FTC.Develops " }),
      OUTSTAND({ username: "ftc.develops" }),
    ]);

    expect(groups).toHaveLength(1);
  });

  it("returns nothing for a snapshot with no duplicates at all", () => {
    expect(groupDuplicateCandidates([row()])).toEqual([]);
    expect(groupDuplicateCandidates([])).toEqual([]);
  });
});

describe("main()", () => {
  const ORIGINAL_ARGV = process.argv;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([row(), OUTSTAND()]);
    mocks.findSupersededAccounts.mockResolvedValue([
      { id: "ca_1", username: "ftc.develops", provider: "POST_FOR_ME", campaignId: null },
    ]);
    mocks.prisma.postTarget.findMany.mockResolvedValue([
      { id: "t_1", scheduledPostId: "sp_1" },
    ]);
    mocks.prisma.postTarget.count.mockResolvedValue(0);
    mocks.prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
      fn(mocks.prisma),
    );
    mocks.retireSupersededAccounts.mockResolvedValue({
      retiredAccountIds: ["ca_1"],
      repointedTargetIds: ["t_1"],
      duplicateTargetIds: [],
      adoptedCampaignId: null,
    });
  });

  afterEach(() => {
    process.argv = ORIGINAL_ARGV;
    vi.restoreAllMocks();
  });

  it("writes NOTHING without --apply", async () => {
    // The documented promise at the top of the script: the default is
    // genuinely read-only, so an operator can run it against production and
    // read the counts before deciding.
    process.argv = ["node", "repair-superseded-accounts.ts"];

    await main();

    expect(mocks.prisma.connectedAccount.findMany).toHaveBeenCalled();
    expect(mocks.retireSupersededAccounts).not.toHaveBeenCalled();
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
    expect(mocks.prisma.connectedAccount.updateMany).not.toHaveBeenCalled();
    expect(mocks.prisma.connectedAccount.update).not.toHaveBeenCalled();
    expect(mocks.prisma.postTarget.updateMany).not.toHaveBeenCalled();
  });

  it("applies the SAME writes as the live reconnect path with --apply", async () => {
    // One implementation, so a repaired row is indistinguishable from one a
    // reconnect fixed — the script must never grow its own retire logic.
    process.argv = ["node", "repair-superseded-accounts.ts", "--apply"];

    await main();

    expect(mocks.retireSupersededAccounts).toHaveBeenCalledTimes(1);
    const [survivor] = mocks.retireSupersededAccounts.mock.calls[0];
    // ca_1 is the POST_FOR_ME row; ca_new is the newer OUTSTAND row, which is
    // retired and therefore never the survivor.
    expect((survivor as { id: string }).id).toBe("ca_1");
    // And it runs inside one transaction, so a half-repair is impossible.
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it("scopes the scan to one creator with --user=", async () => {
    process.argv = ["node", "repair-superseded-accounts.ts", "--user=u1"];

    await main();

    expect(mocks.prisma.connectedAccount.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { disconnectedAt: null, userId: "u1" },
      }),
    );
  });

  it("reads only live rows — a row already retired is not repaired twice", async () => {
    process.argv = ["node", "repair-superseded-accounts.ts"];

    await main();

    const where = mocks.prisma.connectedAccount.findMany.mock.calls[0][0].where;
    expect(where.disconnectedAt).toBeNull();
  });
});
