/**
 * lib/sheets/__tests__/handoff-writeback.test.ts
 *
 * ⚠️ NO LIVE GOOGLE CALL IS MADE ANYWHERE IN THIS FILE. `fetch` is stubbed for
 * every test (the same shape the neighbouring handoff-recovery suite uses), and
 * the "nothing written" tests assert it is never even reached. NOTHING here can
 * publish anything: the publish path is not imported at all.
 *
 * ═══ WHAT THIS FILE IS FOR ═════════════════════════════════════════════════
 * `publishHandoff` had no state after SHEET_WRITTEN, so a post a human actually
 * published stayed SCHEDULED forever — SCHEDULED PostTargets, no PlatformPost,
 * no views, no earnings, no email. This sweep is the return leg.
 *
 * Two properties pull against each other here, exactly as they do in the
 * recovery sweep, which is why the tests come in pairs:
 *
 *   1. CLOSE THE LOOP — a row staff marked posted must reach PUBLISHED with the
 *      same columns the worker's own success path writes.
 *   2. NEVER INVENT A PUBLISH — marking a post published starts earnings and
 *      emails the creator and can never be undone, so a blank, a typo, a wrong
 *      year, a cancelled post or an unreadable sheet must all write NOTHING and
 *      alert. And because the sweep re-reads the same cell every 60 seconds
 *      forever, doing it twice must be indistinguishable from doing it once.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const db = vi.hoisted(() => ({
  scheduledPost: {
    findMany: vi.fn(),
    count: vi.fn(),
    updateMany: vi.fn(),
  },
  postTarget: {
    updateMany: vi.fn(),
    count: vi.fn(),
  },
  postLog: { create: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

type AlertInput = Record<string, unknown>;
const alerts = vi.hoisted(() => ({
  record: vi.fn(async (_input: Record<string, unknown>) => {}),
  resolve: vi.fn(async (_input: Record<string, unknown>) => {}),
  // Typed with an explicit parameter (not `vi.fn(async () => …)`) so the
  // recorded calls can be read back — an argument-less mock signature makes
  // `mock.calls[0][0]` a type error, and casting through `unknown` to work
  // around that is how an assertion stops checking anything.
  suppress: vi.fn(async (_opts: { ids: string[] }) => ({
    suppress: false,
    setFingerprint: "fp",
  })),
}));
const recorded = (): AlertInput[] => alerts.record.mock.calls.map((c) => c[0]);
const resolved = (): AlertInput[] => alerts.resolve.mock.calls.map((c) => c[0]);
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: alerts.record,
  resolveAlert: alerts.resolve,
}));
vi.mock("@/lib/alerts/unchanged-set-suppression", () => ({
  shouldSuppressUnchangedSetAlert: alerts.suppress,
}));

/**
 * The two SHARED helpers this sweep settles through. Mocked so the tests can
 * assert they are CALLED — the whole design claim is that a staff-published
 * post goes through the same ladder as an auto-published one, and a private
 * re-implementation would satisfy every other assertion in this file.
 */
const shared = vi.hoisted(() => ({
  recompute: vi.fn(async (_id: string) => null),
  track: vi.fn(async (_input: Record<string, unknown>) => ({
    platformPostRowId: "pp-1",
  })),
}));
vi.mock("@/lib/posts/recompute-status", () => ({
  recomputeScheduledPostStatusAfterRecovery: shared.recompute,
}));
vi.mock("@/lib/sync/track-published-post", () => ({
  trackPublishedPost: shared.track,
}));

import {
  syncStaffPublishedHandoffs,
  parseStaffPostedAt,
  parseStaffPostUrls,
  assignStaffPostUrls,
  WRITEBACK_OVERDUE_MS,
} from "../handoff-writeback";
import {
  HANDOFF_SHEET_COLUMNS,
  HANDOFF_SHEET_STAFF_COLUMNS,
  HANDOFF_SHEET_HEADER_ROW,
  handoffSheetIdentityRange,
  handoffSheetWritebackRange,
} from "../handoff-writer";
import { HANDOFF_SHEET_ENV_VARS } from "../handoff-config";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

const FULL_ENV = {
  GOOGLE_CLIENT_ID: "client-id",
  GOOGLE_CLIENT_SECRET: "client-secret",
  HANDOFF_SHEET_REFRESH_TOKEN: "refresh-token",
  HANDOFF_SHEET_ID: "sheet-id",
} as const;

const NOW = new Date("2026-08-01T18:00:00.000Z").getTime();
const SLOT = new Date("2026-08-01T14:00:00.000Z");
const POSTED = "2026-08-01T14:07:00.000Z";

/** One post as the sweep selects it: SHEET_WRITTEN, SCHEDULED, one TikTok target. */
function writtenPost(over: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    status: "SCHEDULED",
    scheduledAt: SLOT,
    targets: [
      {
        id: "target-1",
        status: "SCHEDULED",
        connectedAccountId: "acct-1",
        connectedAccount: { platform: "TIKTOK", username: "tt_handle" },
      },
    ],
    ...over,
  };
}

/**
 * A full 12-cell sheet row. Written as the real thing (all columns present) so
 * a test can never accidentally rely on a short row lining up by luck.
 */
function sheetRow(over: {
  postId?: string;
  scheduledAt?: string;
  handedOffAt?: string;
  postedAt?: string;
  postUrls?: string;
} = {}): string[] {
  return [
    over.postId ?? "post-1",
    "creator@example.com",
    over.scheduledAt ?? SLOT.toISOString(),
    "TIKTOK (@tt_handle)",
    "a caption",
    "",
    "",
    "cut.mp4",
    "u1/cut.mp4",
    over.handedOffAt ?? "2026-08-01T10:00:00.000Z",
    over.postedAt ?? "",
    over.postUrls ?? "",
  ];
}

const HEADER_ROW = [...HANDOFF_SHEET_HEADER_ROW];

let fetchMock: ReturnType<typeof vi.fn>;
const ORIGINAL_ENV = { ...process.env };

function configure(env: Record<string, string | undefined>): void {
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

function stubToken(): void {
  fetchMock.mockResolvedValueOnce({
    ok: true,
    status: 200,
    json: async () => ({ access_token: "ya29.token" }),
  });
}

function stubRead(rows: unknown[][]): void {
  fetchMock.mockResolvedValueOnce({
    ok: true,
    status: 200,
    json: async () => ({ values: rows }),
  });
}

function calls(): { url: string; method: string }[] {
  return fetchMock.mock.calls.map(([url, init]) => ({
    url: String(url),
    method: String((init as RequestInit | undefined)?.method ?? "GET"),
  }));
}

/** Every write this module can perform, in one place — "wrote nothing" asserts it. */
function assertWroteNothing(): void {
  expect(db.postTarget.updateMany).not.toHaveBeenCalled();
  expect(db.scheduledPost.updateMany).not.toHaveBeenCalled();
  expect(shared.track).not.toHaveBeenCalled();
  expect(shared.recompute).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const name of HANDOFF_SHEET_ENV_VARS) delete process.env[name];
  delete process.env.HANDOFF_SHEET_TAB;
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  db.scheduledPost.findMany.mockResolvedValue([]);
  db.scheduledPost.count.mockResolvedValue(0);
  db.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  db.postTarget.updateMany.mockResolvedValue({ count: 1 });
  db.postTarget.count.mockResolvedValue(1);
  db.postLog.create.mockResolvedValue({ id: "log-1" });
  shared.recompute.mockResolvedValue(null);
  shared.track.mockResolvedValue({ platformPostRowId: "pp-1" });
  alerts.suppress.mockResolvedValue({ suppress: false, setFingerprint: "fp" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  process.env = { ...ORIGINAL_ENV };
});

// ─────────────────────────────────────────────────────────────────────────────

describe("the sheet's column contract — the header a human types ONCE", () => {
  it("appends the staff columns AFTER Ripple's ten and never reorders them", () => {
    // ⛔ Columns A and C are the recovery sweep's identity key and the identity
    // range is a LETTER range computed from their indices. Inserting a column
    // anywhere before J shifts every value under the wrong heading AND
    // re-points that read at the owner-email column, at which point the sweep
    // believes every stranded row is already written and stops placing them.
    expect([...HANDOFF_SHEET_COLUMNS]).toEqual([
      "Post ID",
      "Owner email",
      "Scheduled for (UTC)",
      "Platforms",
      "Caption",
      "Hashtags",
      "First comment",
      "Video file",
      "Video storage path",
      "Handed off at (UTC)",
    ]);
    expect([...HANDOFF_SHEET_STAFF_COLUMNS]).toEqual([
      "Posted at (UTC)",
      "Post URLs",
    ]);
    expect(HEADER_ROW.slice(0, HANDOFF_SHEET_COLUMNS.length)).toEqual([
      ...HANDOFF_SHEET_COLUMNS,
    ]);
    expect(HEADER_ROW).toHaveLength(13);
    // K and L. Stated as letters because that is what the owner sees.
    expect(HEADER_ROW[10]).toBe("Posted at (UTC)");
    expect(HEADER_ROW[11]).toBe("Post URLs");
    // M is Ripple's again — the retraction marker. It sits AFTER the staff
    // columns so widening the header cannot shift "Posted at" under a
    // different heading in a sheet that predates it.
    expect(HEADER_ROW[12]).toBe("Ripple status");
  });

  it("widens the read to A:M while leaving the identity read at A:C", () => {
    expect(handoffSheetWritebackRange("Scheduled")).toBe("Scheduled!A:M");
    expect(handoffSheetIdentityRange("Scheduled")).toBe("Scheduled!A:C");
    expect(handoffSheetWritebackRange("Fulfilment")).toBe("Fulfilment!A:M");
  });
});

describe("syncStaffPublishedHandoffs — the empty world (every environment today)", () => {
  it("makes NO Google call and touches nothing when nothing is SHEET_WRITTEN", async () => {
    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.scanned).toBe(0);
    expect(result.settled).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    assertWroteNothing();
  });

  it("closes all three incidents so a later recurrence reopens fresh", async () => {
    await syncStaffPublishedHandoffs(NOW);
    expect(resolved().map((a) => a.code)).toEqual(
      expect.arrayContaining([
        ALERT_CODES.SHEET_WRITEBACK_ROW_REJECTED,
        ALERT_CODES.SHEET_WRITEBACK_SWEEP_BLOCKED,
        ALERT_CODES.SHEET_WRITEBACK_OVERDUE,
      ]),
    );
    expect(alerts.record).not.toHaveBeenCalled();
  });

  it("scans ONLY SHEET_WRITTEN — the terminal state leaves the set forever", async () => {
    await syncStaffPublishedHandoffs(NOW);
    const args = db.scheduledPost.findMany.mock.calls[0][0];
    expect(args.where).toEqual({ publishHandoff: "SHEET_WRITTEN" });
    // Oldest slot first, bounded: this runs every 60s forever.
    expect(args.orderBy).toEqual({ scheduledAt: "asc" });
    expect(args.take).toBeGreaterThan(0);
  });
});

describe("syncStaffPublishedHandoffs — the happy path closes the loop", () => {
  beforeEach(() => {
    configure(FULL_ENV);
    db.scheduledPost.findMany.mockResolvedValue([writtenPost()]);
  });

  it("writes the SAME target columns the worker's own success path writes", async () => {
    stubToken();
    stubRead([
      HEADER_ROW,
      sheetRow({
        postedAt: POSTED,
        postUrls: "https://www.tiktok.com/@tt_handle/video/7412345678901234567",
      }),
    ]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.settled).toBe(1);
    expect(result.settledIds).toEqual(["post-1"]);
    expect(db.postTarget.updateMany).toHaveBeenCalledWith({
      where: { id: "target-1", status: "SCHEDULED" },
      data: {
        status: "PUBLISHED",
        publishedAt: new Date(POSTED),
        platformPostId: "7412345678901234567",
      },
    });
  });

  it("mints the PlatformPost so views and earnings start tracking", async () => {
    // The entire user-visible point: without this the creator's post is live on
    // TikTok and worth nothing in Ripple.
    stubToken();
    stubRead([
      HEADER_ROW,
      sheetRow({
        postedAt: POSTED,
        postUrls: "https://www.tiktok.com/@tt_handle/video/7412345678901234567",
      }),
    ]);

    await syncStaffPublishedHandoffs(NOW);

    expect(shared.track).toHaveBeenCalledWith(
      expect.objectContaining({
        postTargetId: "target-1",
        connectedAccountId: "acct-1",
        platform: "TIKTOK",
        platformPostId: "7412345678901234567",
        postedAt: new Date(POSTED),
      }),
    );
  });

  it("settles the PARENT through the shared recompute, not a private copy", async () => {
    // `recomputeScheduledPostStatusAfterRecovery` is what runs derivePublishStatus,
    // the creativePhase sync, the realtime event and runPublishOutcomeEffects
    // (auto-link + the creator's success email). Bug C8 was two copies of that
    // ladder disagreeing; a staff publish must not add a third.
    stubToken();
    stubRead([HEADER_ROW, sheetRow({ postedAt: POSTED })]);

    await syncStaffPublishedHandoffs(NOW);

    expect(shared.recompute).toHaveBeenCalledWith("post-1");
  });

  it("flips the marker to SHEET_PUBLISHED under a SHEET_WRITTEN CAS, and LAST", async () => {
    stubToken();
    stubRead([HEADER_ROW, sheetRow({ postedAt: POSTED })]);

    await syncStaffPublishedHandoffs(NOW);

    expect(db.scheduledPost.updateMany).toHaveBeenCalledWith({
      where: { id: "post-1", publishHandoff: "SHEET_WRITTEN" },
      data: { publishHandoff: "SHEET_PUBLISHED" },
    });
    // LAST: every write before it is repeatable, this one is not. Flipping it
    // first and then crashing would strand a half-settled post in a state no
    // sweep looks at — the exact failure this module exists to end.
    const markerOrder = db.scheduledPost.updateMany.mock.invocationCallOrder[0];
    expect(db.postTarget.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      markerOrder,
    );
    expect(shared.recompute.mock.invocationCallOrder[0]).toBeLessThan(markerOrder);
  });

  it("never re-stamps publishHandoffAt — that column means 'written', not 'published'", async () => {
    stubToken();
    stubRead([HEADER_ROW, sheetRow({ postedAt: POSTED })]);
    await syncStaffPublishedHandoffs(NOW);
    const data = db.scheduledPost.updateMany.mock.calls[0][0].data;
    expect(data).not.toHaveProperty("publishHandoffAt");
  });

  it("reads the WHOLE row range once, unformatted, from the configured tab", async () => {
    configure({ ...FULL_ENV, HANDOFF_SHEET_TAB: "Fulfilment" });
    stubToken();
    stubRead([HEADER_ROW, sheetRow({ postedAt: POSTED })]);

    await syncStaffPublishedHandoffs(NOW);

    const read = calls()[1];
    expect(read.method).toBe("GET");
    expect(read.url).toContain(
      encodeURIComponent(handoffSheetWritebackRange("Fulfilment")),
    );
    // UNFORMATTED_VALUE is load-bearing in BOTH directions: it keeps the ISO
    // identity string readable, and it is why "Posted at" arrives as a serial.
    expect(read.url).toContain("valueRenderOption=UNFORMATTED_VALUE");
    expect(calls()).toHaveLength(2);
  });
});

describe("syncStaffPublishedHandoffs — IDEMPOTENCY (this runs every 60 seconds)", () => {
  beforeEach(() => {
    configure(FULL_ENV);
    db.scheduledPost.findMany.mockResolvedValue([writtenPost()]);
  });

  it("mints NOTHING for a target another tick already published", async () => {
    // ⚠️ THE DOUBLE-EARNINGS TEST. The "posted" cell is still there next tick.
    // The per-target CAS claims nothing when the target is already PUBLISHED,
    // and the mint hangs off the CLAIM, not off the sheet — so the second read
    // of the same cell cannot mint a second PlatformPost.
    db.postTarget.updateMany.mockResolvedValue({ count: 0 });
    stubToken();
    stubRead([
      HEADER_ROW,
      sheetRow({
        postedAt: POSTED,
        postUrls: "https://www.tiktok.com/@tt_handle/video/7412345678901234567",
      }),
    ]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(shared.track).not.toHaveBeenCalled();
    expect(db.postLog.create).not.toHaveBeenCalled();
    // It still finishes the settle — an earlier pass may have crashed before
    // the marker flip, and leaving it SHEET_WRITTEN would re-alert forever.
    expect(result.settled).toBe(1);
    expect(db.scheduledPost.updateMany).toHaveBeenCalled();
  });

  it("keys the sheet row on (post id, scheduled-for) — a RESCHEDULE never matches", async () => {
    // A rescheduled post is re-handed-off with a NEW row for the NEW time. The
    // OLD row may well carry a "Posted at" from a previous cycle; matching it
    // would mark the post published against a slot staff are not working from.
    stubToken();
    stubRead([
      HEADER_ROW,
      sheetRow({ scheduledAt: "2026-07-30T09:00:00.000Z", postedAt: POSTED }),
    ]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.settled).toBe(0);
    expect(result.missingFromSheet).toBe(1);
    assertWroteNothing();
  });

  it("prefers the duplicate row a human actually filled in", async () => {
    // Our own append retry can leave two identical rows. They describe ONE post,
    // which can be published only once, so the one with the answer wins.
    stubToken();
    stubRead([
      HEADER_ROW,
      sheetRow({ handedOffAt: "2026-08-01T10:00:00.000Z", postedAt: POSTED }),
      sheetRow({ handedOffAt: "2026-08-01T10:00:05.000Z", postedAt: "" }),
    ]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.settled).toBe(1);
    expect(result.awaitingStaff).toBe(0);
  });
});

describe("syncStaffPublishedHandoffs — a blank cell is not an answer", () => {
  beforeEach(() => {
    configure(FULL_ENV);
    db.scheduledPost.findMany.mockResolvedValue([writtenPost()]);
  });

  it("writes NOTHING and alerts NOTHING while staff have not filled the column", async () => {
    stubToken();
    stubRead([HEADER_ROW, sheetRow({ postedAt: "" })]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.awaitingStaff).toBe(1);
    expect(result.settled).toBe(0);
    expect(result.rejected).toEqual([]);
    assertWroteNothing();
    expect(alerts.record).not.toHaveBeenCalled();
  });

  it("treats a whitespace-only cell as blank, not as a value", async () => {
    stubToken();
    stubRead([HEADER_ROW, sheetRow({ postedAt: "   " })]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.awaitingStaff).toBe(1);
    assertWroteNothing();
  });

  it("survives a SHORT row — Sheets omits trailing empties, so a fresh row ends at J", async () => {
    // ⚠️ A row Ripple just appended and nobody has touched comes back with TEN
    // cells, not twelve. Indexing K/L on it yields `undefined`, and any reader
    // that assumed a fixed width would throw here — inside a cron shared with
    // three other sweeps.
    stubToken();
    stubRead([HEADER_ROW, sheetRow().slice(0, 10)]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.awaitingStaff).toBe(1);
    expect(result.rejected).toEqual([]);
    assertWroteNothing();
  });

  it("survives cells Sheets typed for itself — every value is coerced to text", async () => {
    // UNFORMATTED_VALUE returns numbers and booleans as JSON numbers/booleans,
    // not strings. A `.trim()` on one of those is a TypeError.
    stubToken();
    stubRead([
      HEADER_ROW,
      [
        "post-1",
        "creator@example.com",
        SLOT.toISOString(),
        "TIKTOK (@tt_handle)",
        1234,
        false,
        null,
        "cut.mp4",
        "u1/cut.mp4",
        "2026-08-01T10:00:00.000Z",
        46235.5875,
        "",
      ],
    ]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.settled).toBe(1);
    expect(db.postTarget.updateMany.mock.calls[0][0].data.publishedAt).toEqual(
      new Date("2026-08-01T14:06:00.000Z"),
    );
  });
});

describe("syncStaffPublishedHandoffs — MESSY HUMAN INPUT fails safe and loudly", () => {
  beforeEach(() => {
    configure(FULL_ENV);
    db.scheduledPost.findMany.mockResolvedValue([writtenPost()]);
  });

  async function runWithPostedAt(postedAt: string) {
    stubToken();
    stubRead([HEADER_ROW, sheetRow({ postedAt })]);
    return syncStaffPublishedHandoffs(NOW);
  }

  it.each([
    ["a word instead of a date", "posted"],
    ["a tick-box", "TRUE"],
    ["a day/month-ambiguous format", "8/1/2026"],
    ["a bare time with no date", "14:07"],
    ["a calendar date that does not exist", "2026-02-31"],
    ["a pasted view count mistaken for a serial", "1284000"],
  ])("REFUSES %s and writes nothing", async (_label, cell) => {
    const result = await runWithPostedAt(cell);

    expect(result.settled).toBe(0);
    expect(result.rejected).toHaveLength(1);
    assertWroteNothing();
  });

  it("REFUSES a timestamp from the future — a typo must not forward-date earnings", async () => {
    const result = await runWithPostedAt("2027-08-01T14:07:00.000Z");
    expect(result.settled).toBe(0);
    expect(result.rejected[0].reason).toMatch(/outside the window/i);
    assertWroteNothing();
  });

  it("REFUSES a timestamp long before the slot — a wrong year backdates earnings", async () => {
    const result = await runWithPostedAt("2025-08-01T14:07:00.000Z");
    expect(result.settled).toBe(0);
    assertWroteNothing();
  });

  it("files ONE aggregated ERROR naming the refused posts", async () => {
    await runWithPostedAt("posted");

    const alert = recorded().find(
      (a) => a.code === ALERT_CODES.SHEET_WRITEBACK_ROW_REJECTED,
    );
    expect(alert).toBeDefined();
    expect(alert!.severity).toBe("ERROR");
    expect(alert!.source).toBe(ALERT_SOURCES.CRON_SHEET_HANDOFF_WRITEBACK);
    const context = alert!.context as { rejections: { postId: string }[] };
    expect(context.rejections[0].postId).toBe("post-1");
  });

  it("re-alerts when the typo CHANGES — a new wrong value is a new fact", async () => {
    /** The id set the LAST suppression check was asked about. */
    const lastSuppressedIds = (): string[] =>
      alerts.suppress.mock.calls.at(-1)?.[0]?.ids ?? [];

    await runWithPostedAt("posted");
    const first = lastSuppressedIds();
    vi.clearAllMocks();
    db.scheduledPost.findMany.mockResolvedValue([writtenPost()]);
    db.scheduledPost.count.mockResolvedValue(0);
    alerts.suppress.mockResolvedValue({ suppress: false, setFingerprint: "fp" });
    await runWithPostedAt("still posted");

    expect(first.length).toBeGreaterThan(0);
    expect(lastSuppressedIds()).not.toEqual(first);
  });

  it("a settle that THROWS is reported, not propagated — the cron has other sweeps", async () => {
    db.postTarget.updateMany.mockRejectedValue(new Error("pool exhausted"));
    const result = await runWithPostedAt(POSTED);

    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].reason).toMatch(/pool exhausted/);
    expect(db.scheduledPost.updateMany).not.toHaveBeenCalled();
  });
});

describe("syncStaffPublishedHandoffs — a post that must NOT be marked published", () => {
  beforeEach(() => configure(FULL_ENV));

  it.each(["CANCELLED", "REJECTED", "PENDING_APPROVAL", "FAILED", "PUBLISHING"])(
    "REFUSES a %s post even though the sheet says it went out",
    async (status) => {
      // The nastiest real case: the creator cancelled at 13:58 and a staff
      // member published at 14:00 anyway. Writing "published" would make Ripple
      // agree with the mistake, start paying for it, and email the creator that
      // the post they cancelled went live.
      db.scheduledPost.findMany.mockResolvedValue([writtenPost({ status })]);
      stubToken();
      stubRead([HEADER_ROW, sheetRow({ postedAt: POSTED })]);

      const result = await syncStaffPublishedHandoffs(NOW);

      expect(result.settled).toBe(0);
      expect(result.rejected[0].reason).toContain(status);
      assertWroteNothing();
    },
  );

  it("REFUSES a post with no targets left to publish", async () => {
    db.scheduledPost.findMany.mockResolvedValue([writtenPost({ targets: [] })]);
    stubToken();
    stubRead([HEADER_ROW, sheetRow({ postedAt: POSTED })]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.settled).toBe(0);
    expect(result.rejected[0].reason).toMatch(/no PostTarget rows/i);
    assertWroteNothing();
  });

  it("REFUSES when every target is CANCELLED — nothing ended up PUBLISHED", async () => {
    db.scheduledPost.findMany.mockResolvedValue([
      writtenPost({
        targets: [
          {
            id: "target-1",
            status: "CANCELLED",
            connectedAccountId: "acct-1",
            connectedAccount: { platform: "TIKTOK", username: "tt_handle" },
          },
        ],
      }),
    ]);
    db.postTarget.count.mockResolvedValue(0);
    stubToken();
    stubRead([HEADER_ROW, sheetRow({ postedAt: POSTED })]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.settled).toBe(0);
    expect(db.postTarget.updateMany).not.toHaveBeenCalled();
    expect(db.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(shared.recompute).not.toHaveBeenCalled();
  });

  it("accepts a PUBLISHED/PARTIALLY_PUBLISHED parent — that is RE-ENTRY, not new work", async () => {
    // The settle writes targets first and the marker last, so a crash between
    // them legitimately leaves this shape for the next tick to finish.
    db.scheduledPost.findMany.mockResolvedValue([
      writtenPost({ status: "PARTIALLY_PUBLISHED" }),
    ]);
    db.postTarget.updateMany.mockResolvedValue({ count: 0 });
    stubToken();
    stubRead([HEADER_ROW, sheetRow({ postedAt: POSTED })]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.settled).toBe(1);
    expect(db.scheduledPost.updateMany).toHaveBeenCalled();
  });
});

describe("syncStaffPublishedHandoffs — the sheet cannot be read", () => {
  it("refuses to guess when the handoff Sheet is NOT CONFIGURED, and says so CRITICALLY", async () => {
    db.scheduledPost.findMany.mockResolvedValue([writtenPost()]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.blocked?.kind).toBe("NOT_CONFIGURED");
    expect(fetchMock).not.toHaveBeenCalled();
    assertWroteNothing();
    const alert = recorded().find(
      (a) => a.code === ALERT_CODES.SHEET_WRITEBACK_SWEEP_BLOCKED,
    );
    expect(alert?.severity).toBe("CRITICAL");
  });

  it("treats an UNREADABLE sheet as 'we do not know', never as 'nothing was posted'", async () => {
    configure(FULL_ENV);
    db.scheduledPost.findMany.mockResolvedValue([writtenPost()]);
    stubToken();
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({ error: { message: "backend error" } }),
    });

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.blocked?.kind).toBe("TRANSIENT");
    expect(result.settled).toBe(0);
    assertWroteNothing();
  });

  it("classifies a revoked staff token as AUTH and never reads", async () => {
    configure(FULL_ENV);
    db.scheduledPost.findMany.mockResolvedValue([writtenPost()]);
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => ({ error: "invalid_grant" }),
    });

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.blocked?.kind).toBe("AUTH");
    expect(calls()).toHaveLength(1);
    assertWroteNothing();
  });
});

describe("syncStaffPublishedHandoffs — silence is also a failure", () => {
  it("WARNs about rows past their slot with nothing come back", async () => {
    configure(FULL_ENV);
    db.scheduledPost.findMany.mockResolvedValue([writtenPost()]);
    db.scheduledPost.count.mockResolvedValue(3);
    stubToken();
    stubRead([HEADER_ROW, sheetRow({ postedAt: "" })]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.overdue).toBe(3);
    const alert = recorded().find(
      (a) => a.code === ALERT_CODES.SHEET_WRITEBACK_OVERDUE,
    );
    expect(alert?.severity).toBe("WARN");
    // The window it counts against is the SLOT, so a post scheduled for
    // tomorrow is never called overdue today.
    const where = db.scheduledPost.count.mock.calls[0][0].where;
    expect(where.publishHandoff).toBe("SHEET_WRITTEN");
    expect(where.scheduledAt.lte).toEqual(new Date(NOW - WRITEBACK_OVERDUE_MS));
    expect(WRITEBACK_OVERDUE_MS).toBeGreaterThan(60 * 60 * 1000);
  });
});

// ─── The pure decoders, exercised directly ──────────────────────────────────

describe("parseStaffPostedAt", () => {
  const bounds = { scheduledAt: SLOT, now: NOW };

  it("accepts a Google Sheets SERIAL, which is what a date-formatted cell returns", () => {
    // ⚠️ THE SURPRISE. The sheet is read UNFORMATTED, so a cell Sheets typed as
    // a date arrives as days-since-1899-12-30, not as the text the human typed.
    // 46235 = 2026-08-01; .5875 = 14:06.
    const parsed = parseStaffPostedAt("46235.5875", bounds);
    expect(parsed.kind).toBe("OK");
    if (parsed.kind !== "OK") throw new Error("unreachable");
    expect(parsed.at.toISOString()).toBe("2026-08-01T14:06:00.000Z");
  });

  it("reads a zone-less value as UTC, not as the server's local time", () => {
    // `new Date("2026-08-01 14:07")` is LOCAL — the same sheet would then mean
    // different instants on a laptop and on Railway.
    const parsed = parseStaffPostedAt("2026-08-01 14:07", bounds);
    if (parsed.kind !== "OK") throw new Error("expected OK");
    expect(parsed.at.toISOString()).toBe("2026-08-01T14:07:00.000Z");
  });

  it("honours an EXPLICIT offset when one is given", () => {
    const parsed = parseStaffPostedAt("2026-08-01T16:07:00+02:00", bounds);
    if (parsed.kind !== "OK") throw new Error("expected OK");
    expect(parsed.at.toISOString()).toBe("2026-08-01T14:07:00.000Z");
  });

  it("accepts a bare date as midnight UTC", () => {
    const parsed = parseStaffPostedAt("2026-08-01", bounds);
    expect(parsed.kind).toBe("OK");
  });

  it("reports a blank cell as BLANK, never as an error and never as now()", () => {
    expect(parseStaffPostedAt("", bounds).kind).toBe("BLANK");
    expect(parseStaffPostedAt("  \t ", bounds).kind).toBe("BLANK");
  });

  it("quotes the offending value back so an operator can find the cell", () => {
    const parsed = parseStaffPostedAt("done!", bounds);
    if (parsed.kind !== "REJECTED") throw new Error("expected REJECTED");
    expect(parsed.reason).toContain('"done!"');
  });
});

describe("parseStaffPostUrls", () => {
  it("extracts the platform post id from each supported permalink shape", () => {
    const parsed = parseStaffPostUrls(
      [
        "https://www.tiktok.com/@tt_handle/video/7412345678901234567",
        "https://youtu.be/dQw4w9WgXcQ",
        "https://www.youtube.com/shorts/abcdefghijk",
        "https://www.instagram.com/reel/DAbC-1xyz/",
        "https://www.facebook.com/reel/1234567890",
      ].join("\n"),
    );
    expect(parsed.map((p) => [p.platform, p.platformPostId])).toEqual([
      ["TIKTOK", "7412345678901234567"],
      ["YOUTUBE", "dQw4w9WgXcQ"],
      ["YOUTUBE", "abcdefghijk"],
      ["INSTAGRAM", "DAbC-1xyz"],
      ["FACEBOOK", "1234567890"],
    ]);
  });

  it("splits on commas and spaces, and ignores prose and foreign hosts", () => {
    const parsed = parseStaffPostUrls(
      "done https://www.tiktok.com/@a/video/1, https://example.com/x notes",
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0].platform).toBe("TIKTOK");
  });

  it("keeps a short link as its platform but with NO id — it will not guess one", () => {
    const parsed = parseStaffPostUrls("https://vm.tiktok.com/ZMabcdef/");
    expect(parsed[0].platform).toBe("TIKTOK");
    expect(parsed[0].platformPostId).toBeNull();
  });
});

describe("assignStaffPostUrls — unambiguity or nothing", () => {
  const tt = (id: string, username: string | null) => ({
    id,
    status: "SCHEDULED",
    connectedAccountId: `acct-${id}`,
    platform: "TIKTOK",
    username,
  });

  it("assigns when there is exactly one target and one URL on the platform", () => {
    const urls = parseStaffPostUrls("https://www.tiktok.com/@a/video/111");
    const map = assignStaffPostUrls([tt("t1", "a")], urls);
    expect(map.get("t1")?.platformPostId).toBe("111");
  });

  it("assigns nothing when two accounts on one platform cannot be told apart", () => {
    // Attributing account A's post id to account B would move A's views and
    // A's earnings onto B, permanently.
    const urls = parseStaffPostUrls(
      "https://www.instagram.com/reel/AAA/ https://www.instagram.com/reel/BBB/",
    );
    const targets = [
      { ...tt("t1", "one"), platform: "INSTAGRAM" },
      { ...tt("t2", "two"), platform: "INSTAGRAM" },
    ];
    expect(assignStaffPostUrls(targets, urls).size).toBe(0);
  });

  it("uses the handle in a TikTok permalink to disambiguate two TikTok accounts", () => {
    const urls = parseStaffPostUrls(
      "https://www.tiktok.com/@two/video/222 https://www.tiktok.com/@one/video/111",
    );
    const map = assignStaffPostUrls([tt("t1", "one"), tt("t2", "@two")], urls);
    expect(map.get("t1")?.platformPostId).toBe("111");
    expect(map.get("t2")?.platformPostId).toBe("222");
  });
});

describe("INSTAGRAM is published but never MINTED — the double-earnings guard", () => {
  beforeEach(() => configure(FULL_ENV));

  it("marks the target PUBLISHED with the shortcode but mints NO PlatformPost", async () => {
    // ⛔ An instagram.com URL carries the SHORTCODE; lib/sync/instagram-sync.ts
    // writes the Graph API's NUMERIC media id. PlatformPost is unique on
    // (connectedAccountId, platformPostId), so a shortcode row can never be
    // matched by the sync — the sync would mint a SECOND row for the same
    // video and BOTH would be counted. Not minting costs the publish-time
    // link; minting wrong costs money, forever, with no way to tell which row
    // is real.
    db.scheduledPost.findMany.mockResolvedValue([
      writtenPost({
        targets: [
          {
            id: "target-ig",
            status: "SCHEDULED",
            connectedAccountId: "acct-ig",
            connectedAccount: { platform: "INSTAGRAM", username: "ig_handle" },
          },
        ],
      }),
    ]);
    stubToken();
    stubRead([
      HEADER_ROW,
      sheetRow({
        postedAt: POSTED,
        postUrls: "https://www.instagram.com/reel/DAbC-1xyz/",
      }),
    ]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.settled).toBe(1);
    expect(db.postTarget.updateMany).toHaveBeenCalledWith({
      where: { id: "target-ig", status: "SCHEDULED" },
      data: {
        status: "PUBLISHED",
        publishedAt: new Date(POSTED),
        platformPostId: "DAbC-1xyz",
      },
    });
    expect(shared.track).not.toHaveBeenCalled();
  });
});

describe("a permalink is OPTIONAL — a bare 'posted at' still closes the loop", () => {
  beforeEach(() => configure(FULL_ENV));

  it("publishes the target with no platformPostId rather than refusing", async () => {
    db.scheduledPost.findMany.mockResolvedValue([writtenPost()]);
    stubToken();
    stubRead([HEADER_ROW, sheetRow({ postedAt: POSTED, postUrls: "" })]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.settled).toBe(1);
    const data = db.postTarget.updateMany.mock.calls[0][0].data;
    expect(data.status).toBe("PUBLISHED");
    expect(data).not.toHaveProperty("platformPostId");
    // No id means no key to mint a PlatformPost against — the feed sync will
    // discover the post on its next pass instead.
    expect(shared.track).not.toHaveBeenCalled();
  });

  it("never fabricates a providerPostId — the PFM recovery sweep resolves by it", async () => {
    db.scheduledPost.findMany.mockResolvedValue([writtenPost()]);
    stubToken();
    stubRead([HEADER_ROW, sheetRow({ postedAt: POSTED })]);
    await syncStaffPublishedHandoffs(NOW);
    expect(db.postTarget.updateMany.mock.calls[0][0].data).not.toHaveProperty(
      "providerPostId",
    );
  });
});
