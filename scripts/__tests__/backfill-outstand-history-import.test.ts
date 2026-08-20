/**
 * Backfill for the accounts that connected before the import shipped
 * (scripts/backfill-outstand-history-import.ts).
 *
 * Every risk here is that a REAL crawl gets queued when it shouldn't:
 *   - DRY BY DEFAULT. `POST /imports` is a write on Outstand's side, so the
 *     no-flag run must touch nothing at all. This is the whole safety story of
 *     the script, and it is one `if`.
 *   - `--limit` is the blast radius. `--limit=abc`, `--limit=0` and
 *     `--limit=-1` must not silently become "every account".
 *   - SELECTION. Disconnected accounts, non-Outstand accounts and rows with no
 *     providerAccountId must never be picked up — the first would re-crawl an
 *     account the creator revoked.
 *   - PARTIAL FAILURE. One account that throws must not abandon the rest; a
 *     half-finished backfill is the population this script exists to fix.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindMany = vi.fn();
const mockQueue = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: { findMany: (...a: unknown[]) => mockFindMany(...a) },
    $disconnect: vi.fn(),
  },
}));

vi.mock("@/lib/providers/outstand-import", () => ({
  IMPORT_WINDOW_DAYS: 30,
  queueOutstandHistoryImport: (...a: unknown[]) => mockQueue(...a),
}));

import {
  parseArgs,
  runOutstandHistoryImportBackfill,
} from "../backfill-outstand-history-import";

function account(n: number) {
  return {
    id: `ca_${n}`,
    username: `creator${n}`,
    platform: "INSTAGRAM",
    providerAccountId: `sa_${n}`,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("parseArgs", () => {
  it("is a dry run unless --apply is passed", () => {
    expect(parseArgs([]).apply).toBe(false);
    expect(parseArgs(["--limit=3"]).apply).toBe(false);
    expect(parseArgs(["--apply"]).apply).toBe(true);
  });

  it.each([
    ["garbage", "--limit=abc"],
    ["zero", "--limit=0"],
    ["negative", "--limit=-3"],
    ["empty", "--limit="],
  ])("refuses a %s limit rather than treating it as a number", (_label, arg) => {
    expect(parseArgs([arg]).limit).toBeUndefined();
  });

  it("takes a positive limit, floor-parsed", () => {
    expect(parseArgs(["--limit=5"]).limit).toBe(5);
    expect(parseArgs(["--limit=12abc"]).limit).toBe(12);
  });

  it("keeps an account id that contains an '=' intact", () => {
    expect(parseArgs(["--account=ca_a=b"]).accountId).toBe("ca_a=b");
    expect(parseArgs([]).accountId).toBeUndefined();
  });
});

describe("runOutstandHistoryImportBackfill", () => {
  it("queues NOTHING on the default dry run", async () => {
    mockFindMany.mockResolvedValue([account(1), account(2)]);

    const summary = await runOutstandHistoryImportBackfill({ apply: false });

    expect(summary).toEqual({ eligible: 2, queued: 0, skipped: 0, failed: 0 });
    expect(mockQueue).not.toHaveBeenCalled();
  });

  it("only ever selects live Outstand accounts that have a provider id", async () => {
    mockFindMany.mockResolvedValue([]);

    await runOutstandHistoryImportBackfill({ apply: true });

    const query = mockFindMany.mock.calls[0][0];
    expect(query.where).toEqual({
      provider: "OUTSTAND",
      providerAccountId: { not: null },
      disconnectedAt: null,
    });
    // No --limit → no take, so a bounded run is opt-in and visible.
    expect(query).not.toHaveProperty("take");
  });

  it("narrows to one account with --account and caps with --limit", async () => {
    mockFindMany.mockResolvedValue([]);

    await runOutstandHistoryImportBackfill({
      apply: true,
      accountId: "ca_7",
      limit: 4,
    });

    const query = mockFindMany.mock.calls[0][0];
    expect(query.where).toMatchObject({ id: "ca_7", provider: "OUTSTAND" });
    expect(query.take).toBe(4);
  });

  it("queues one import per account with --apply, and counts the skips apart", async () => {
    mockFindMany.mockResolvedValue([account(1), account(2)]);
    mockQueue
      .mockResolvedValueOnce({ queued: true, job: { id: "imp_1" } })
      .mockResolvedValueOnce({ queued: false, reason: "already-running" });

    const summary = await runOutstandHistoryImportBackfill({ apply: true });

    expect(summary).toEqual({ eligible: 2, queued: 1, skipped: 1, failed: 0 });
    expect(mockQueue.mock.calls.map((c) => c[0])).toEqual(["sa_1", "sa_2"]);
  });

  it("keeps going after one account fails, and reports it as failed", async () => {
    mockFindMany.mockResolvedValue([account(1), account(2), account(3)]);
    mockQueue
      .mockRejectedValueOnce(new Error("Outstand 500"))
      .mockResolvedValueOnce({ queued: true, job: { id: "imp_2" } })
      .mockResolvedValueOnce({ queued: true, job: { id: "imp_3" } });

    const summary = await runOutstandHistoryImportBackfill({ apply: true });

    // The failure is counted, not fatal — the other two still got their import.
    expect(summary).toEqual({ eligible: 3, queued: 2, skipped: 0, failed: 1 });
    expect(mockQueue).toHaveBeenCalledTimes(3);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("FAILED INSTAGRAM @creator1 (ca_1)"),
      "Outstand 500",
    );
  });

  it("is a clean no-op when no account is eligible", async () => {
    mockFindMany.mockResolvedValue([]);

    await expect(runOutstandHistoryImportBackfill({ apply: true })).resolves.toEqual({
      eligible: 0,
      queued: 0,
      skipped: 0,
      failed: 0,
    });
    expect(mockQueue).not.toHaveBeenCalled();
  });
});
