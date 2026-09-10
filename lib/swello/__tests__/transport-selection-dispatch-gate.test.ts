/**
 * lib/swello/__tests__/transport-selection-dispatch-gate.test.ts
 *
 * ⛳ THE GATE: A ROW MAY ONLY BE STAMPED FOR A TRANSPORT THAT CAN DELIVER.
 *
 * The defect this pins was live in production. With
 * `SWELLO_SCHEDULE_DISPATCH_ENABLED` off, a PERSISTED
 * `PostTarget.swelloUseAccountDefaults` consent still selected Swello — the old
 * `transport-selection.ts:27` skipped the dispatch check whenever consent was
 * explicit — and wrote `publishTransport = "SWELLO_PENDING"`. That row is then:
 *
 *   • refused by legacy publishing   — `publish-transport.ts:2-8` (non-null ≠ legacy)
 *   • answered `DISABLED` by Swello  — `ready-post.ts:28`
 *   • invisible to intent recovery   — `recover-intents.ts:24-27` scans committed
 *     INTENTs, and with dispatch off no operation was ever authorized
 *   • excluded from every legacy sweep, which filters `publishTransport: null`
 *
 * So it published nowhere and nothing swept it. Consent NAMES a transport; it
 * cannot CREATE one.
 *
 * Every one of these cases drives the REAL helper against a fake transaction —
 * no mock of the module under test — so a future edit that re-adds a private
 * env read or a second gate fails here.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import {
  canSelectSwelloTransport,
  reserveSwelloTransportInTx,
  selectSwelloTransportInTx,
  SWELLO_PENDING_TRANSPORT,
} from "../transport-selection";

type Row = {
  userId: string;
  premiumRail: boolean;
  status: string;
  publishTransport: string | null;
  publishJobId: string | null;
  publishHandoff: string | null;
};

function fakeTx(
  row: Row | null,
  targets: Array<{ connectedAccountId: string; swelloUseAccountDefaults: boolean | null }>,
  mapping: { id: string } | null,
) {
  const writes: Array<{ kind: "update" | "updateMany"; where: unknown; data: unknown }> = [];
  const apply = (kind: "update" | "updateMany", args: { where: { publishTransport?: unknown }; data: { publishTransport: string } }) => {
    writes.push({ kind, where: args.where, data: args.data });
    // Honour the compare-and-set both writers use.
    const cas = "publishTransport" in args.where;
    if (row && (!cas || row.publishTransport === args.where.publishTransport)) {
      row.publishTransport = args.data.publishTransport;
      return { count: 1 };
    }
    return { count: 0 };
  };
  const tx = {
    $queryRaw: vi.fn(async () => []),
    scheduledPost: {
      findUnique: vi.fn(async () => row),
      update: vi.fn(async (args: never) => apply("update", args)),
      updateMany: vi.fn(async (args: never) => apply("updateMany", args)),
    },
    postTarget: { findMany: vi.fn(async () => targets) },
    swelloAccountMapping: { findFirst: vi.fn(async () => mapping) },
  };
  return { tx: tx as unknown as Prisma.TransactionClient, writes, raw: tx };
}

const ROW = (over: Partial<Row> = {}): Row => ({
  userId: "user-1",
  premiumRail: true,
  status: "SCHEDULED",
  publishTransport: null,
  publishJobId: null,
  publishHandoff: null,
  ...over,
});

const CONSENTING = [{ connectedAccountId: "acct-1", swelloUseAccountDefaults: true }];
const NATIVE = [{ connectedAccountId: "acct-1", swelloUseAccountDefaults: false }];
const INPUT = { scheduledPostId: "post-1", userId: "user-1" };

beforeEach(() => {
  vi.unstubAllEnvs();
});

describe("canSelectSwelloTransport", () => {
  it.each([
    ["true", true],
    ["false", false],
    ["1", false],
    ["TRUE", false],
    ["", false],
  ])("with the flag %j is %s", (value, expected) => {
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", value);
    expect(canSelectSwelloTransport()).toBe(expected);
  });

  it("is false when the flag is absent entirely", () => {
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", undefined);
    expect(canSelectSwelloTransport()).toBe(false);
  });
});

describe("selectSwelloTransportInTx with dispatch OFF", () => {
  beforeEach(() => vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false"));

  it("REFUSES an explicit account-defaults consent and writes nothing", async () => {
    const { tx, writes } = fakeTx(ROW(), CONSENTING, { id: "map-1" });
    expect(await selectSwelloTransportInTx(tx, INPUT)).toBe(false);
    expect(writes).toEqual([]);
  });

  it("leaves the row on the legacy transport, so legacy publishing still owns it", async () => {
    const row = ROW();
    const { tx } = fakeTx(row, CONSENTING, { id: "map-1" });
    await selectSwelloTransportInTx(tx, INPUT);
    expect(row.publishTransport).toBeNull();
  });

  it("refuses a mapped-but-not-consenting row too (unchanged)", async () => {
    const { tx, writes } = fakeTx(ROW(), NATIVE, { id: "map-1" });
    expect(await selectSwelloTransportInTx(tx, INPUT)).toBe(false);
    expect(writes).toEqual([]);
  });

  it("does not even read the targets — the gate is above the consent read", async () => {
    const { tx, raw } = fakeTx(ROW(), CONSENTING, { id: "map-1" });
    await selectSwelloTransportInTx(tx, INPUT);
    expect(raw.postTarget.findMany).not.toHaveBeenCalled();
    expect(raw.swelloAccountMapping.findFirst).not.toHaveBeenCalled();
  });

  it.each([SWELLO_PENDING_TRANSPORT, "SWELLO"])(
    "still reports %s ownership for a row already stamped mid-flight, so no legacy rail can grab it",
    async publishTransport => {
      const { tx, writes } = fakeTx(ROW({ publishTransport }), CONSENTING, { id: "map-1" });
      expect(await selectSwelloTransportInTx(tx, INPUT)).toBe(true);
      expect(writes).toEqual([]);
    },
  );

  it("still reports non-ownership for a row stamped by some other transport", async () => {
    const { tx } = fakeTx(ROW({ publishTransport: "SHEET" }), CONSENTING, { id: "map-1" });
    expect(await selectSwelloTransportInTx(tx, INPUT)).toBe(false);
  });
});

describe("selectSwelloTransportInTx with dispatch ON is unchanged", () => {
  beforeEach(() => vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true"));

  it("selects on explicit consent even with no account mapping", async () => {
    const row = ROW();
    const { tx } = fakeTx(row, CONSENTING, null);
    expect(await selectSwelloTransportInTx(tx, INPUT)).toBe(true);
    expect(row.publishTransport).toBe(SWELLO_PENDING_TRANSPORT);
  });

  it("selects a mapped row without explicit consent", async () => {
    const row = ROW();
    const { tx } = fakeTx(row, NATIVE, { id: "map-1" });
    expect(await selectSwelloTransportInTx(tx, INPUT)).toBe(true);
    expect(row.publishTransport).toBe(SWELLO_PENDING_TRANSPORT);
  });

  it("refuses an unmapped row without explicit consent", async () => {
    const { tx, writes } = fakeTx(ROW(), NATIVE, null);
    expect(await selectSwelloTransportInTx(tx, INPUT)).toBe(false);
    expect(writes).toEqual([]);
  });

  it.each([
    ["not on the premium rail", { premiumRail: false }],
    ["held for approval", { status: "PENDING_APPROVAL" }],
    ["already minted a publish job", { publishJobId: "job-1" }],
    ["already handed off", { publishHandoff: "sheet" }],
  ])("still refuses a row that is %s", async (_label, over) => {
    const { tx, writes } = fakeTx(ROW(over), CONSENTING, { id: "map-1" });
    expect(await selectSwelloTransportInTx(tx, INPUT)).toBe(false);
    expect(writes).toEqual([]);
  });

  it("refuses a targetless row", async () => {
    const { tx, writes } = fakeTx(ROW(), [], { id: "map-1" });
    expect(await selectSwelloTransportInTx(tx, INPUT)).toBe(false);
    expect(writes).toEqual([]);
  });

  it("refuses a row owned by another user", async () => {
    const { tx, writes } = fakeTx(ROW({ userId: "someone-else" }), CONSENTING, { id: "map-1" });
    expect(await selectSwelloTransportInTx(tx, INPUT)).toBe(false);
    expect(writes).toEqual([]);
  });

  it("refuses a row that vanished", async () => {
    const { tx, writes } = fakeTx(null, CONSENTING, { id: "map-1" });
    expect(await selectSwelloTransportInTx(tx, INPUT)).toBe(false);
    expect(writes).toEqual([]);
  });

  it("compare-and-sets on publishTransport: null, so a concurrent stamp cannot be overwritten", async () => {
    const { tx, writes } = fakeTx(ROW(), CONSENTING, { id: "map-1" });
    await selectSwelloTransportInTx(tx, INPUT);
    expect(writes).toEqual([
      { kind: "update", where: { id: "post-1", publishTransport: null }, data: { publishTransport: SWELLO_PENDING_TRANSPORT } },
    ]);
  });
});

describe("reserveSwelloTransportInTx (Drive folder-level consent)", () => {
  it("writes nothing with dispatch off", async () => {
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false");
    const row = ROW();
    const { tx, writes } = fakeTx(row, [], null);
    expect(await reserveSwelloTransportInTx(tx, { scheduledPostId: "post-1" })).toBe(false);
    expect(writes).toEqual([]);
    expect(row.publishTransport).toBeNull();
  });

  it("stamps through the same compare-and-set with dispatch on", async () => {
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
    const row = ROW();
    const { tx, writes } = fakeTx(row, [], null);
    expect(await reserveSwelloTransportInTx(tx, { scheduledPostId: "post-1" })).toBe(true);
    expect(row.publishTransport).toBe(SWELLO_PENDING_TRANSPORT);
    expect(writes).toEqual([
      { kind: "updateMany", where: { id: "post-1", publishTransport: null }, data: { publishTransport: SWELLO_PENDING_TRANSPORT } },
    ]);
  });

  it("is a no-op on a row this transaction already stamped (returns false, keeps the marker)", async () => {
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
    const row = ROW({ publishTransport: SWELLO_PENDING_TRANSPORT });
    const { tx } = fakeTx(row, [], null);
    expect(await reserveSwelloTransportInTx(tx, { scheduledPostId: "post-1" })).toBe(false);
    expect(row.publishTransport).toBe(SWELLO_PENDING_TRANSPORT);
  });

  it("does not throw on a row that changed under it (unlike the update it replaced)", async () => {
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
    const row = ROW({ publishTransport: "SHEET" });
    const { tx } = fakeTx(row, [], null);
    expect(await reserveSwelloTransportInTx(tx, { scheduledPostId: "post-1" })).toBe(false);
    expect(row.publishTransport).toBe("SHEET");
  });
});
