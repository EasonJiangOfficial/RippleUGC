/**
 * Tests for worker/refresh-orchestrator-tick.ts's runInspirationRefreshJob —
 * PR-A items 1 + 7.
 *
 * Item 1 — rotation scope narrowed to STRAYS ONLY: the where-shape must
 * exclude YOUTUBE/FACEBOOK (unsupported platforms) AND exclude anything
 * POPULAR_OR_LINKED_SELECTION_WHERE's OR-condition would already match
 * (isPopular=true OR linked into an active campaign) — those are covered
 * daily by worker/popular-creator-daily-sync.ts, so re-selecting them here
 * would double-scrape once the rotation cap allows it. A saturation WARN
 * alert fires exactly when the cap is fully consumed (never below it).
 *
 * Item 7 — the enqueued jobId is UTC-date-keyed (not Date.now()): stable
 * within a day, different across days, so BullMQ's dedupe actually dedupes
 * a same-day re-fired tick.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock, scrapeQueueMock, recordAlertMock } = vi.hoisted(() => ({
  prismaMock: {
    publicCreator: {
      findMany: vi.fn(),
      count: vi.fn(),
    },
  },
  scrapeQueueMock: {
    add: vi.fn<
      (
        name: string,
        data: unknown,
        opts: { jobId: string },
      ) => Promise<{ id: string }>
    >(async () => ({ id: "j1" })),
  },
  recordAlertMock: vi.fn<
    (alert: {
      severity: string;
      code: string;
      context: Record<string, unknown>;
    }) => Promise<void>
  >(async () => undefined),
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/queue", () => ({ scrapeQueue: scrapeQueueMock }));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: recordAlertMock,
    resolveAlert: vi.fn().mockResolvedValue(0),
  }),
);

import {
  runInspirationRefreshJob,
  STRAY_ROTATION_WHERE,
} from "../refresh-orchestrator-tick";
import {
  POPULAR_OR_LINKED_SELECTION_WHERE,
  SCRAPE_ELIGIBLE_CREATOR_WHERE,
} from "@/lib/popular-creator-sync";
import { PFM_SOURCED_CREATOR_WHERE } from "@/lib/scrape/pfm-preferred";
import type { SiteSettings } from "@prisma/client";

function settings(cap: number): SiteSettings {
  return { inspirationMaxScrapePerRun: cap } as SiteSettings;
}

function creator(id: string, platform = "INSTAGRAM") {
  return { id, username: `user-${id}`, platform };
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.publicCreator.findMany.mockResolvedValue([]);
  prismaMock.publicCreator.count.mockResolvedValue(0);
});

describe("runInspirationRefreshJob — rotation where-shape (PR-A item 1)", () => {
  it("excludes YOUTUBE/FACEBOOK unless the row has a live Post-for-Me source", () => {
    // Reused by REFERENCE from lib/popular-creator-sync so this selection and
    // daily-sync's cannot drift apart.
    expect(STRAY_ROTATION_WHERE.AND).toEqual([SCRAPE_ELIGIBLE_CREATOR_WHERE]);
    expect((STRAY_ROTATION_WHERE.AND as unknown[])[0]).toBe(
      SCRAPE_ELIGIBLE_CREATOR_WHERE,
    );
    // YOUTUBE/FACEBOOK are still excluded by the FIRST arm; the SECOND arm
    // is the narrow readmission: a row that carries a live Post-for-Me source
    // account can refresh out of already-synced PlatformPost rows at zero
    // provider cost. FACEBOOK can never take that arm — its own platform
    // filter lists only the platforms PFM supports.
    expect(SCRAPE_ELIGIBLE_CREATOR_WHERE.OR).toEqual([
      { platform: { notIn: ["YOUTUBE", "FACEBOOK"] } },
      PFM_SOURCED_CREATOR_WHERE,
    ]);
    expect(
      (PFM_SOURCED_CREATOR_WHERE.platform as { in: string[] }).in,
    ).not.toContain("FACEBOOK");
  });


  it("excludes confirmed-dead handles via HANDLE_ALIVE_WHERE (RapidAPI cost control)", () => {
    expect(STRAY_ROTATION_WHERE).toMatchObject({ handleDeadAt: null });
  });

  it("reuses POPULAR_OR_LINKED_SELECTION_WHERE.OR directly — NOT a hand-rolled duplicate", () => {
    // Identity check: the exact same array reference, not a structurally
    // equal but separately authored copy. Reusing the reference is what
    // prevents this selection and daily-sync's from silently drifting apart.
    expect((STRAY_ROTATION_WHERE.NOT as { OR: unknown }).OR).toBe(
      POPULAR_OR_LINKED_SELECTION_WHERE.OR,
    );
  });

  it("queries with the exact where-shape (platform notIn + NOT-OR) via findMany", async () => {
    await runInspirationRefreshJob(settings(50));
    expect(prismaMock.publicCreator.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: STRAY_ROTATION_WHERE,
        orderBy: { lastScrapedAt: { sort: "asc", nulls: "first" } },
        take: 50,
      }),
    );
  });
});

describe("runInspirationRefreshJob — rotation FAIRNESS (never-scraped starvation)", () => {
  it("orders NULLS FIRST so never-scraped creators are reachable at all", async () => {
    // Postgres puts NULLs LAST for `ORDER BY col ASC`. With the plain
    // `{ lastScrapedAt: "asc" }` shape, a creator that had never been scraped
    // sorted behind every creator that HAD been — including ones scraped
    // seconds earlier. Once the already-scraped stray pool reached the cap,
    // never-scraped rows became permanently unreachable: not "slow", but
    // structurally excluded, which no cap increase fixes.
    //
    // Measured on production 2026-07-26: 180 strays, 43 of them never
    // scraped, cap 150 → after one tick the 150 covered rows all carry
    // timestamps and the remaining 30 NULLs can never enter the window again.
    await runInspirationRefreshJob(settings(150));
    const arg = prismaMock.publicCreator.findMany.mock.calls[0][0] as {
      orderBy: unknown;
    };
    expect(arg.orderBy).toEqual({
      lastScrapedAt: { sort: "asc", nulls: "first" },
    });
    // The reverted shape (Postgres default = NULLS LAST) must fail this.
    expect(arg.orderBy).not.toEqual({ lastScrapedAt: "asc" });
  });

  it("MUTATION SMOKE: if the NOT(OR) exclusion is dropped, this test goes red", () => {
    // Simulates flipping the predicate back to the OLD shape
    // ({ platform: { not: "YOUTUBE" } }) — a popular/linked creator would
    // then be selectable by this rotation, which the where-shape check
    // above must catch. Asserting the NOT key exists at all is the
    // regression tripwire: removing it (reverting to the pre-PR shape)
    // makes this fail.
    expect(STRAY_ROTATION_WHERE).toHaveProperty("NOT");
    expect(STRAY_ROTATION_WHERE.platform).not.toEqual({ not: "YOUTUBE" });
  });
});

describe("runInspirationRefreshJob — saturation alert (PR-A item 1)", () => {
  it("fires a WARN alert exactly when creators.length === cap", async () => {
    const cap = 3;
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([
      creator("a"),
      creator("b"),
      creator("c"),
    ]);
    prismaMock.publicCreator.count.mockResolvedValueOnce(10);

    await runInspirationRefreshJob(settings(cap));

    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    const [alert] = recordAlertMock.mock.calls[0];
    expect(alert.severity).toBe("WARN");
    expect(alert.code).toBe("INSPIRATION_ROTATION_SATURATED");
    expect(alert.context).toMatchObject({ cap: 3, totalStrays: 10, remaining: 7 });
  });

  it("does NOT fire when creators.length is below cap (not saturated)", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([
      creator("a"),
      creator("b"),
    ]);

    await runInspirationRefreshJob(settings(5)); // cap=5, returned=2

    expect(recordAlertMock).not.toHaveBeenCalled();
    // No saturation → no need to even count the remainder.
    expect(prismaMock.publicCreator.count).not.toHaveBeenCalled();
  });

  it("does NOT fire when cap is 0 (nothing to saturate)", async () => {
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([]);
    await runInspirationRefreshJob(settings(0));
    expect(recordAlertMock).not.toHaveBeenCalled();
  });

  it("verifier round 1, item 8 (correctness F3) — does NOT fire when the total stray pool exactly equals the cap (nothing left uncovered)", async () => {
    const cap = 3;
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([
      creator("a"),
      creator("b"),
      creator("c"),
    ]);
    // Pool == cap exactly: creators.length === cap (3), but the count query
    // (same where, no take) also reports exactly 3 — everyone got covered
    // this tick, so there is truly nothing "not covered".
    prismaMock.publicCreator.count.mockResolvedValueOnce(3);

    await runInspirationRefreshJob(settings(cap));

    // The count query still runs (we don't know remaining is 0 until we
    // check) but the misleading "0 stray creator(s) not covered" alert must
    // NOT be recorded.
    expect(prismaMock.publicCreator.count).toHaveBeenCalledTimes(1);
    expect(recordAlertMock).not.toHaveBeenCalled();
  });

  it("MUTATION SMOKE: if the `remaining > 0` gate were removed, the pool==cap case above would incorrectly fire", async () => {
    // Documents the mutation this test suite is designed to catch: reverting
    // to firing unconditionally whenever `creators.length === cap` (dropping
    // the remaining>0 check) would make the previous test's
    // `expect(recordAlertMock).not.toHaveBeenCalled()` assertion go RED,
    // since totalStrays(3) - creators.length(3) = 0 would still trigger the
    // old unconditional recordAlert call.
    const cap = 4;
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([
      creator("a"),
      creator("b"),
      creator("c"),
      creator("d"),
    ]);
    prismaMock.publicCreator.count.mockResolvedValueOnce(4);

    await runInspirationRefreshJob(settings(cap));

    expect(recordAlertMock).not.toHaveBeenCalled();
  });

  it("a count-query failure is swallowed — the tick's return value is unaffected", async () => {
    const cap = 2;
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([
      creator("a"),
      creator("b"),
    ]);
    prismaMock.publicCreator.count.mockRejectedValueOnce(new Error("db down"));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await runInspirationRefreshJob(settings(cap));

    expect(result).toBe(2);
    expect(recordAlertMock).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});

describe("runInspirationRefreshJob — date-keyed jobId (PR-A item 7)", () => {
  it("uses a UTC-date-keyed jobId, stable within the same day", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-12T05:00:00Z"));
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([creator("x")]);

    await runInspirationRefreshJob(settings(10));

    expect(scrapeQueueMock.add).toHaveBeenCalledWith(
      "daily-x",
      { creatorId: "x" },
      { jobId: "daily-x-2026-07-12" },
    );

    vi.setSystemTime(new Date("2026-07-12T23:59:00Z"));
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([creator("x")]);
    await runInspirationRefreshJob(settings(10));
    expect(scrapeQueueMock.add).toHaveBeenLastCalledWith(
      "daily-x",
      { creatorId: "x" },
      { jobId: "daily-x-2026-07-12" },
    );

    vi.useRealTimers();
  });

  it("produces a DIFFERENT jobId on a different UTC day", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-12T23:59:59Z"));
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([creator("x")]);
    await runInspirationRefreshJob(settings(10));
    const day1JobId = scrapeQueueMock.add.mock.calls[0][2].jobId;

    vi.setSystemTime(new Date("2026-07-13T00:00:01Z"));
    prismaMock.publicCreator.findMany.mockResolvedValueOnce([creator("x")]);
    await runInspirationRefreshJob(settings(10));
    const day2JobId = scrapeQueueMock.add.mock.calls[1][2].jobId;

    expect(day1JobId).not.toBe(day2JobId);
    expect(day1JobId).toBe("daily-x-2026-07-12");
    expect(day2JobId).toBe("daily-x-2026-07-13");

    vi.useRealTimers();
  });
});
