/**
 * scripts/backfill-outstand-history-import.ts — the REPAIR script for accounts
 * stuck on "0 posts".
 *
 * Why it needs tests at all: the two modes look alike from the command line
 * and do completely different things.
 *
 *   --apply          queues a crawl at Outstand. Refuses an account whose
 *                    import already ran in the last 24h ("recently-imported"),
 *                    which is exactly why re-running it never fixed anything.
 *   --sync --apply   ingests what Outstand ALREADY holds. This is the mode
 *                    that actually repairs an account.
 *
 * And both are gated by `--apply`, which is the whole safety story: a bare
 * dry run must not queue a real crawl AND must not run a full-catalogue sync
 * (minutes of live API calls and real database writes) just because someone
 * wanted to see the list first.
 *
 * `@/lib/prisma`, the queue client and the sync are all mocked — no database,
 * no network. The module is imported at the top: its live-run block is guarded
 * by `require.main === module`, so importing it does nothing.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindMany = vi.fn();
const mockFindUniqueOrThrow = vi.fn();
const mockQueueImport = vi.fn();
const mockSyncPosts = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      findMany: (...a: unknown[]) => mockFindMany(...a),
      findUniqueOrThrow: (...a: unknown[]) => mockFindUniqueOrThrow(...a),
    },
    $disconnect: vi.fn(),
  },
}));

vi.mock("@/lib/providers/outstand-import", () => ({
  queueOutstandHistoryImport: (...a: unknown[]) => mockQueueImport(...a),
}));

vi.mock("@/lib/providers/outstand", () => ({
  syncOutstandPosts: (...a: unknown[]) => mockSyncPosts(...a),
}));

import {
  parseArgs,
  runOutstandHistoryImportBackfill,
} from "../backfill-outstand-history-import";

const ACCOUNTS = [
  { id: "ca_1", username: "one", platform: "INSTAGRAM", providerAccountId: "i5zVB" },
  { id: "ca_2", username: "two", platform: "TIKTOK", providerAccountId: "9VO6Q" },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockFindMany.mockResolvedValue(ACCOUNTS);
  mockFindUniqueOrThrow.mockImplementation(async ({ where }: { where: { id: string } }) => ({
    id: where.id,
    provider: "OUTSTAND",
    providerAccountId: ACCOUNTS.find((a) => a.id === where.id)?.providerAccountId,
  }));
  mockQueueImport.mockResolvedValue({ queued: true, job: { id: "RP8Hd" } });
  mockSyncPosts.mockResolvedValue({ synced: 7, errors: 0 });
});

// ─── The dry-run gate ────────────────────────────────────────────────────────

describe("dry run", () => {
  it("queues NOTHING without --apply", async () => {
    const summary = await runOutstandHistoryImportBackfill({ apply: false, sync: false });

    expect(summary).toEqual({ eligible: 2, queued: 0, synced: 0, skipped: 0, failed: 0 });
    expect(mockQueueImport).not.toHaveBeenCalled();
  });

  it("SYNCS nothing without --apply either", async () => {
    // `--sync` is the mode that writes PlatformPost rows and spends minutes of
    // live analytics calls. If `--apply` only gated the queue leg, typing
    // `--sync` alone to preview the account list would silently run the
    // heaviest thing this script can do against production.
    const summary = await runOutstandHistoryImportBackfill({ apply: false, sync: true });

    expect(summary.synced).toBe(0);
    expect(mockSyncPosts).not.toHaveBeenCalled();
    expect(mockFindUniqueOrThrow).not.toHaveBeenCalled();
  });
});

// ─── --sync: the repair mode ─────────────────────────────────────────────────

describe("--sync --apply", () => {
  it("ingests the FULL back catalogue and never queues a crawl", async () => {
    const summary = await runOutstandHistoryImportBackfill({ apply: true, sync: true });

    expect(mockQueueImport).not.toHaveBeenCalled();
    expect(mockSyncPosts).toHaveBeenCalledTimes(2);
    // `recentDays: null` — this is a repair of history, not the 14-day
    // recurring refresh. Bounded, it would re-fix nothing older than a
    // fortnight, which is the entire population this script targets.
    for (const call of mockSyncPosts.mock.calls) {
      expect(call[1]).toEqual({ recentDays: null });
    }
    expect(summary.synced).toBe(14);
    expect(summary.queued).toBe(0);
  });

  it("passes the FULL account row to the sync, not the narrow select", async () => {
    await runOutstandHistoryImportBackfill({ apply: true, sync: true });

    // `findMany` selects four columns for the log line; `syncOutstandPosts`
    // needs a real ConnectedAccount. Handing it the projection would sync
    // against an object missing everything the write path reads.
    expect(mockFindUniqueOrThrow).toHaveBeenCalledWith({ where: { id: "ca_1" } });
    expect(mockSyncPosts.mock.calls[0][0]).toMatchObject({ id: "ca_1", provider: "OUTSTAND" });
  });

  it("counts an account that synced with errors as failed, and keeps its rows", async () => {
    mockSyncPosts
      .mockResolvedValueOnce({ synced: 3, errors: 2 })
      .mockResolvedValueOnce({ synced: 4, errors: 0 });

    const summary = await runOutstandHistoryImportBackfill({ apply: true, sync: true });

    expect(summary.failed).toBe(1);
    // Partial is not nothing: rows that landed are real history and still count.
    expect(summary.synced).toBe(7);
  });

  it("a syncing account that throws does not abandon the accounts after it", async () => {
    mockSyncPosts
      .mockRejectedValueOnce(new Error("outstand 500"))
      .mockResolvedValueOnce({ synced: 5, errors: 0 });

    const summary = await runOutstandHistoryImportBackfill({ apply: true, sync: true });

    expect(summary.failed).toBe(1);
    expect(summary.synced).toBe(5);
    expect(mockSyncPosts).toHaveBeenCalledTimes(2);
  });

  it("syncs zero rows without calling it a failure", async () => {
    mockSyncPosts.mockResolvedValue({ synced: 0, errors: 0 });

    const summary = await runOutstandHistoryImportBackfill({ apply: true, sync: true });

    // An account Outstand genuinely holds nothing for is not broken.
    expect(summary).toMatchObject({ synced: 0, failed: 0, eligible: 2 });
  });
});

// ─── --apply alone: the original queue mode ──────────────────────────────────

describe("--apply without --sync", () => {
  it("still queues, and never syncs", async () => {
    const summary = await runOutstandHistoryImportBackfill({ apply: true, sync: false });

    expect(mockSyncPosts).not.toHaveBeenCalled();
    expect(mockQueueImport).toHaveBeenCalledTimes(2);
    expect(mockQueueImport).toHaveBeenCalledWith("i5zVB");
    expect(summary).toMatchObject({ queued: 2, synced: 0, skipped: 0, failed: 0 });
  });

  it("reports a refused re-queue as skipped, not failed", async () => {
    mockQueueImport.mockResolvedValue({ queued: false, reason: "recently-imported" });

    const summary = await runOutstandHistoryImportBackfill({ apply: true, sync: false });

    // THE REASON --sync EXISTS. An account whose import already completed is
    // "skipped" here forever, and skipping is exactly what left it on 0 posts.
    expect(summary).toMatchObject({ skipped: 2, queued: 0, failed: 0 });
  });
});

// ─── Scoping ─────────────────────────────────────────────────────────────────

describe("account scoping", () => {
  it("--account narrows the query to one row", async () => {
    await runOutstandHistoryImportBackfill({ apply: false, sync: false, accountId: "ca_2" });

    expect(mockFindMany.mock.calls[0][0].where).toMatchObject({
      id: "ca_2",
      provider: "OUTSTAND",
      disconnectedAt: null,
    });
  });

  it("never touches a disconnected account or one with no Outstand id", async () => {
    await runOutstandHistoryImportBackfill({ apply: true, sync: true });

    const where = mockFindMany.mock.calls[0][0].where;
    expect(where.disconnectedAt).toBeNull();
    expect(where.providerAccountId).toEqual({ not: null });
    expect(where.provider).toBe("OUTSTAND");
  });

  it("--limit caps the rows taken, and its absence takes them all", async () => {
    await runOutstandHistoryImportBackfill({ apply: false, sync: false, limit: 1 });
    expect(mockFindMany.mock.calls[0][0].take).toBe(1);

    await runOutstandHistoryImportBackfill({ apply: false, sync: false });
    expect(mockFindMany.mock.calls[1][0]).not.toHaveProperty("take");
  });
});

// ─── Argument parsing ────────────────────────────────────────────────────────

describe("parseArgs", () => {
  it("defaults to a dry, non-sync run", () => {
    expect(parseArgs([])).toEqual({
      apply: false,
      sync: false,
      limit: undefined,
      accountId: undefined,
    });
  });

  it("reads --sync and --apply independently", () => {
    expect(parseArgs(["--sync"])).toMatchObject({ sync: true, apply: false });
    expect(parseArgs(["--apply"])).toMatchObject({ sync: false, apply: true });
    expect(parseArgs(["--sync", "--apply"])).toMatchObject({ sync: true, apply: true });
  });

  it("ignores a limit that is not a positive number", () => {
    // Garbage must fall back to "no cap", never to `take: NaN` — Prisma throws
    // on that, and a script that dies on a typo is a script nobody re-runs.
    for (const raw of ["--limit=abc", "--limit=0", "--limit=-3", "--limit="]) {
      expect(parseArgs([raw]).limit).toBeUndefined();
    }
    expect(parseArgs(["--limit=5"]).limit).toBe(5);
  });

  it("does not confuse a flag prefix with the flag itself", () => {
    // `--syncing` is not `--sync`; `--applyx` is not `--apply`.
    expect(parseArgs(["--syncing", "--applyx"])).toMatchObject({
      sync: false,
      apply: false,
    });
  });

  it("keeps an account id containing an = sign intact", () => {
    expect(parseArgs(["--account=ca_a=b"]).accountId).toBe("ca_a=b");
  });
});
