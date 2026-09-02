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
 * 2026-08-14: remapped onto the owner's sheet. There is no staff-typed
 * timestamp cell any more — the published SIGNAL is `post_link` (L) becoming
 * non-blank, and the publish TIME is `new Date(now)`, the sweep's own clock at
 * the instant it observed the signal. See handoff-writeback.ts's module
 * docblock for the full reasoning. The old typo/date-format REJECTED class is
 * GONE by construction (there is no date cell left to mistype) — this file's
 * "MESSY HUMAN INPUT" tests were inverted into "a non-URL post_link still
 * counts as published" tests below, with the reasoning recorded at each one.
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
    // The DURABLE untracked-check's own query (checkUntrackedPublishedPosts)
    // — deliberately a SEPARATE mock from scheduledPost.findMany (the
    // per-tick SHEET_WRITTEN scan) so the two can be stubbed independently
    // and neither test contaminates the other's fixture.
    findMany: vi.fn(),
  },
  postLog: { create: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

type AlertInput = Record<string, unknown>;
const alerts = vi.hoisted(() => ({
  record: vi.fn(async (_input: Record<string, unknown>) => {}),
  resolve: vi.fn(async (_input: Record<string, unknown>) => {}),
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
  parseStaffPostUrls,
  assignStaffPostUrls,
  WRITEBACK_OVERDUE_MS,
} from "../handoff-writeback";
import {
  HANDOFF_SHEET_HEADER_ROW,
  handoffSheetIdentityRange,
  handoffSheetWritebackRange,
  utcToEtCells,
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
 * A full sheet row, in {@link HANDOFF_SHEET_HEADER_ROW} order. Written as the
 * real thing (all 17 columns present) so a test can never accidentally rely on
 * a short row lining up by luck.
 */
function sheetRow(
  over: {
    postId?: string;
    scheduledAt?: Date;
    handedOffAt?: string;
    postLink?: string;
  } = {},
): string[] {
  const { postDate, postTimeEt } = utcToEtCells(over.scheduledAt ?? SLOT);
  const values: Record<string, string> = {
    submitted_at: "",
    creator_name: "Ozzy",
    creator_email: "creator@example.com",
    platform: "TikTok",
    account_handle: "@tt_handle",
    video_url: "https://www.rippleugc.com/api/posts/handoff-video/tok",
    caption: "a caption",
    sound_url: "",
    post_date: postDate,
    post_time_et: postTimeEt,
    status: "",
    post_link: over.postLink ?? "",
    notes: "",
    post_id: over.postId ?? "post-1",
    hashtags: "",
    ripple_status: "",
    handed_off: over.handedOffAt ?? "2026-08-01T10:00:00.000Z",
  };
  return HANDOFF_SHEET_HEADER_ROW.map((name) => values[name] ?? "");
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
  // The durable untracked-check finds nothing by default in every test that
  // doesn't specifically opt in — see the dedicated describe block below.
  db.postTarget.findMany.mockResolvedValue([]);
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

describe("the sheet's column contract — the header the owner already typed", () => {
  it("matches the live 29-column header exactly, appended columns last", () => {
    expect(HEADER_ROW).toHaveLength(29);
    expect((HEADER_ROW as readonly string[]).includes("creator_email")).toBe(false);
    expect(HEADER_ROW.slice(0, 12)).toEqual([
      "submitted_at",
      "creator_name",
      "platform",
      "account_handle",
      "video_url",
      "caption",
      "sound_url",
      "post_date",
      "post_time_et",
      "status",
      "post_link",
      "notes",
    ]);
    expect(HEADER_ROW.slice(12, 16)).toEqual([
      "post_id",
      "hashtags",
      "ripple_status",
      "handed_off",
    ]);
    // Compliance first in the posting-parameter block (Q, R, S).
    expect(HEADER_ROW.slice(16, 19)).toEqual([
      "yt_made_for_kids",
      "tt_your_brand",
      "tt_branded_content",
    ]);
  });

  it("widens the read to A:AE so a duplicate leftover creator_email cannot hide handed_off", () => {
    expect(handoffSheetWritebackRange("Scheduled")).toBe("Scheduled!A:AE");
    expect(handoffSheetIdentityRange("Scheduled")).toBe("Scheduled!H:M");
    expect(handoffSheetWritebackRange("Fulfilment")).toBe("Fulfilment!A:AE");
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
      sheetRow({ postLink: "https://www.tiktok.com/@tt_handle/video/7412345678901234567" }),
    ]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.settled).toBe(1);
    expect(result.settledIds).toEqual(["post-1"]);
    expect(db.postTarget.updateMany).toHaveBeenCalledWith({
      where: { id: "target-1", status: "SCHEDULED" },
      data: {
        status: "PUBLISHED",
        publishedAt: new Date(NOW),
        platformPostId: "7412345678901234567",
      },
    });
  });

  it("mints the PlatformPost so views and earnings start tracking", async () => {
    stubToken();
    stubRead([
      HEADER_ROW,
      sheetRow({ postLink: "https://www.tiktok.com/@tt_handle/video/7412345678901234567" }),
    ]);

    await syncStaffPublishedHandoffs(NOW);

    expect(shared.track).toHaveBeenCalledWith(
      expect.objectContaining({
        postTargetId: "target-1",
        connectedAccountId: "acct-1",
        platform: "TIKTOK",
        platformPostId: "7412345678901234567",
        postedAt: new Date(NOW),
        permalinkUrl:
          "https://www.tiktok.com/@tt_handle/video/7412345678901234567",
      }),
    );
  });

  it("settles the PARENT through the shared recompute, not a private copy", async () => {
    stubToken();
    stubRead([HEADER_ROW, sheetRow({ postLink: "https://tiktok.com/x/1" })]);

    await syncStaffPublishedHandoffs(NOW);

    expect(shared.recompute).toHaveBeenCalledWith("post-1");
  });

  it("flips the marker to SHEET_PUBLISHED under a SHEET_WRITTEN CAS, and LAST", async () => {
    stubToken();
    stubRead([HEADER_ROW, sheetRow({ postLink: "https://tiktok.com/x/1" })]);

    await syncStaffPublishedHandoffs(NOW);

    expect(db.scheduledPost.updateMany).toHaveBeenCalledWith({
      where: { id: "post-1", publishHandoff: "SHEET_WRITTEN" },
      data: { publishHandoff: "SHEET_PUBLISHED" },
    });
    const markerOrder = db.scheduledPost.updateMany.mock.invocationCallOrder[0];
    expect(db.postTarget.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      markerOrder,
    );
    expect(shared.recompute.mock.invocationCallOrder[0]).toBeLessThan(markerOrder);
  });

  it("never re-stamps publishHandoffAt — that column means 'written', not 'published'", async () => {
    stubToken();
    stubRead([HEADER_ROW, sheetRow({ postLink: "https://tiktok.com/x/1" })]);
    await syncStaffPublishedHandoffs(NOW);
    const data = db.scheduledPost.updateMany.mock.calls[0][0].data;
    expect(data).not.toHaveProperty("publishHandoffAt");
  });

  it("reads the WHOLE row range once, unformatted, from the configured tab", async () => {
    configure({ ...FULL_ENV, HANDOFF_SHEET_TAB: "Fulfilment" });
    stubToken();
    stubRead([HEADER_ROW, sheetRow({ postLink: "https://tiktok.com/x/1" })]);

    await syncStaffPublishedHandoffs(NOW);

    const read = calls()[1];
    expect(read.method).toBe("GET");
    expect(read.url).toContain(
      encodeURIComponent(handoffSheetWritebackRange("Fulfilment")),
    );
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
    db.postTarget.updateMany.mockResolvedValue({ count: 0 });
    stubToken();
    stubRead([
      HEADER_ROW,
      sheetRow({ postLink: "https://www.tiktok.com/@tt_handle/video/7412345678901234567" }),
    ]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(shared.track).not.toHaveBeenCalled();
    expect(db.postLog.create).not.toHaveBeenCalled();
    expect(result.settled).toBe(1);
    expect(db.scheduledPost.updateMany).toHaveBeenCalled();
  });

  it("keys the sheet row on (post_id, scheduled-for) — a RESCHEDULE never matches", async () => {
    stubToken();
    stubRead([
      HEADER_ROW,
      sheetRow({
        scheduledAt: new Date("2026-07-30T09:00:00.000Z"),
        postLink: "https://tiktok.com/x/1",
      }),
    ]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.settled).toBe(0);
    expect(result.missingFromSheet).toBe(1);
    assertWroteNothing();
  });

  it("prefers the duplicate row a human actually filled in", async () => {
    stubToken();
    stubRead([
      HEADER_ROW,
      sheetRow({ handedOffAt: "2026-08-01T10:00:00.000Z", postLink: "https://tiktok.com/x/1" }),
      sheetRow({ handedOffAt: "2026-08-01T10:00:05.000Z" }),
    ]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.settled).toBe(1);
    expect(result.awaitingStaff).toBe(0);
  });
});

describe("syncStaffPublishedHandoffs — a blank post_link is not an answer", () => {
  beforeEach(() => {
    configure(FULL_ENV);
    db.scheduledPost.findMany.mockResolvedValue([writtenPost()]);
  });

  it("writes NOTHING and alerts NOTHING while staff have not pasted a link", async () => {
    stubToken();
    stubRead([HEADER_ROW, sheetRow()]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.awaitingStaff).toBe(1);
    expect(result.settled).toBe(0);
    expect(result.rejected).toEqual([]);
    assertWroteNothing();
    expect(alerts.record).not.toHaveBeenCalled();
  });

  it("treats a whitespace-only cell as blank, not as a value", async () => {
    stubToken();
    stubRead([HEADER_ROW, sheetRow({ postLink: "   " })]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.awaitingStaff).toBe(1);
    assertWroteNothing();
  });

  it("survives a SHORT row — Sheets omits trailing empties, so an unanswered row ends before handed_off", async () => {
    stubToken();
    const full = sheetRow();
    stubRead([HEADER_ROW, full.slice(0, full.length - 1)]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.awaitingStaff).toBe(1);
    expect(result.rejected).toEqual([]);
    assertWroteNothing();
  });

  it("survives cells Sheets typed for itself — every value is coerced to text", async () => {
    // UNFORMATTED_VALUE returns numbers/booleans as JSON numbers/booleans, not
    // strings, for any cell Sheets rendered itself. A `.trim()` on one of those
    // is a TypeError if the reader is not defensive.
    stubToken();
    stubRead([
      HEADER_ROW,
      [
        "", // submitted_at
        "Ozzy",
        "TikTok",
        "@tt_handle",
        "https://example.com/x",
        1234, // caption typed as a number
        false, // sound_url
        "2026-08-01",
        "10:00",
        null, // status
        "https://tiktok.com/x/1", // post_link
        "",
        "post-1",
        "",
        "",
        "2026-08-01T10:00:00.000Z",
      ],
    ]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.settled).toBe(1);
  });
});

describe("syncStaffPublishedHandoffs — a non-URL post_link still counts as published", () => {
  // 2026-08-14: the old REJECTED-cell class (typos, ambiguous dates, calendar
  // dates that don't exist, view counts mistaken for a serial) is GONE by
  // construction — there is no staff-typed date cell left to mistype. What
  // staff paste into `post_link` is OPTIONAL free text past "prove you posted
  // it"; a value that fails to parse as any known platform URL still settles
  // the post (see `assignStaffPostUrls` — unambiguity or nothing), just with
  // no `platformPostId` to mint a PlatformPost from. This inverts the old
  // "MESSY HUMAN INPUT fails safe" suite: safety here means "still closes the
  // loop", not "refuses", because the thing that used to be misread (a date) no
  // longer exists to misread.
  beforeEach(() => {
    configure(FULL_ENV);
    db.scheduledPost.findMany.mockResolvedValue([writtenPost()]);
  });

  it.each([
    ["a bare word", "posted!"],
    ["a note instead of a link", "posted, will paste link later"],
    ["a non-platform URL", "https://example.com/proof.png"],
  ])("still settles on %s, with no platformPostId", async (_label, postLink) => {
    stubToken();
    stubRead([HEADER_ROW, sheetRow({ postLink })]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.settled).toBe(1);
    const data = db.postTarget.updateMany.mock.calls[0][0].data;
    expect(data).not.toHaveProperty("platformPostId");
    expect(shared.track).not.toHaveBeenCalled();
  });

  it("a settle that THROWS is reported, not propagated — the cron has other sweeps", async () => {
    db.postTarget.updateMany.mockRejectedValue(new Error("pool exhausted"));
    stubToken();
    stubRead([HEADER_ROW, sheetRow({ postLink: "https://tiktok.com/x/1" })]);

    const result = await syncStaffPublishedHandoffs(NOW);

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
      db.scheduledPost.findMany.mockResolvedValue([writtenPost({ status })]);
      stubToken();
      stubRead([HEADER_ROW, sheetRow({ postLink: "https://tiktok.com/x/1" })]);

      const result = await syncStaffPublishedHandoffs(NOW);

      expect(result.settled).toBe(0);
      expect(result.rejected[0].reason).toContain(status);
      assertWroteNothing();
    },
  );

  it("REFUSES a post with no targets left to publish", async () => {
    db.scheduledPost.findMany.mockResolvedValue([writtenPost({ targets: [] })]);
    stubToken();
    stubRead([HEADER_ROW, sheetRow({ postLink: "https://tiktok.com/x/1" })]);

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
    stubRead([HEADER_ROW, sheetRow({ postLink: "https://tiktok.com/x/1" })]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.settled).toBe(0);
    expect(db.postTarget.updateMany).not.toHaveBeenCalled();
    expect(db.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(shared.recompute).not.toHaveBeenCalled();
  });

  it("accepts a PUBLISHED/PARTIALLY_PUBLISHED parent — that is RE-ENTRY, not new work", async () => {
    db.scheduledPost.findMany.mockResolvedValue([
      writtenPost({ status: "PARTIALLY_PUBLISHED" }),
    ]);
    db.postTarget.updateMany.mockResolvedValue({ count: 0 });
    stubToken();
    stubRead([HEADER_ROW, sheetRow({ postLink: "https://tiktok.com/x/1" })]);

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

  it("refuses SCHEMA_MISMATCH when the live header no longer matches, and never guesses", async () => {
    configure(FULL_ENV);
    db.scheduledPost.findMany.mockResolvedValue([writtenPost()]);
    stubToken();
    stubRead([["submitted_at", "Creator Name"]]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.blocked?.kind).toBe("SCHEMA_MISMATCH");
    assertWroteNothing();
  });
});

describe("syncStaffPublishedHandoffs — silence is also a failure", () => {
  it("WARNs about rows past their slot with nothing come back", async () => {
    configure(FULL_ENV);
    db.scheduledPost.findMany.mockResolvedValue([writtenPost()]);
    db.scheduledPost.count.mockResolvedValue(3);
    stubToken();
    stubRead([HEADER_ROW, sheetRow()]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.overdue).toBe(3);
    const alert = recorded().find(
      (a) => a.code === ALERT_CODES.SHEET_WRITEBACK_OVERDUE,
    );
    expect(alert?.severity).toBe("WARN");
    const where = db.scheduledPost.count.mock.calls[0][0].where;
    expect(where.publishHandoff).toBe("SHEET_WRITTEN");
    expect(where.scheduledAt.lte).toEqual(new Date(NOW - WRITEBACK_OVERDUE_MS));
    expect(WRITEBACK_OVERDUE_MS).toBeGreaterThan(60 * 60 * 1000);
  });
});

// ─── The pure decoders, exercised directly ──────────────────────────────────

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

  it("returns an EMPTY list for text that carries no URL at all", () => {
    // The published signal (non-blank post_link) is checked by the caller;
    // this function only ever decides what a URL is worth.
    expect(parseStaffPostUrls("posted!")).toEqual([]);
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

describe("INSTAGRAM is published AND minted — staff-published IG is tracked", () => {
  beforeEach(() => configure(FULL_ENV));

  it("marks the target PUBLISHED with the shortcode and mints a PlatformPost", async () => {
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
      sheetRow({ postLink: "https://www.instagram.com/reel/DAbC-1xyz/" }),
    ]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.settled).toBe(1);
    expect(db.postTarget.updateMany).toHaveBeenCalledWith({
      where: { id: "target-ig", status: "SCHEDULED" },
      data: {
        status: "PUBLISHED",
        publishedAt: new Date(NOW),
        platformPostId: "DAbC-1xyz",
      },
    });
    expect(shared.track).toHaveBeenCalledWith(
      expect.objectContaining({
        postTargetId: "target-ig",
        connectedAccountId: "acct-ig",
        platform: "INSTAGRAM",
        platformPostId: "DAbC-1xyz",
        permalinkUrl: "https://www.instagram.com/reel/DAbC-1xyz/",
        postedAt: new Date(NOW),
      }),
    );
    expect(result.untrackedPublished).toEqual([]);
  });

  it("a mint FAILURE on Instagram is reported untracked and does NOT un-publish", async () => {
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
    shared.track.mockRejectedValue(new Error("upstream mint failed"));
    stubToken();
    stubRead([
      HEADER_ROW,
      sheetRow({ postLink: "https://www.instagram.com/reel/DAbC-1xyz/" }),
    ]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.settled).toBe(1);
    expect(result.untrackedPublished).toEqual([
      {
        postId: "post-1",
        platform: "INSTAGRAM",
        reason: "mint failed: upstream mint failed",
      },
    ]);
  });
});

describe("audit 2.5 — a staff publish with NO mintable tracking renders its honest state", () => {
  beforeEach(() => configure(FULL_ENV));

  it("no matching post_link on a MINTABLE platform: settles, and reports it in THIS TICK's untracked list (informational)", async () => {
    db.scheduledPost.findMany.mockResolvedValue([writtenPost()]); // TikTok target
    stubToken();
    // "posted" has no URL at all, so assignStaffPostUrls has nothing to give
    // this TikTok target — mintable platform, no id, no mint attempted.
    stubRead([HEADER_ROW, sheetRow({ postLink: "posted" })]);

    const result = await syncStaffPublishedHandoffs(NOW);

    // The publish itself still closes the loop (audit: "never block completing
    // or retrying existing work" is the sibling rule for the cron fix, and the
    // same spirit applies here — refusing the whole settle over a missing
    // tracking id would be worse than a tracked post that is merely honestly
    // marked).
    expect(result.settled).toBe(1);
    expect(shared.track).not.toHaveBeenCalled();
    // The gap the audit calls "indistinguishable from a tracked one" is now
    // reported, not silent — `result.untrackedPublished` is INFORMATIONAL
    // (what this tick observed), not the alert's source of truth. See the
    // "DURABLE alert lifecycle" describe block below for what actually
    // drives SHEET_WRITEBACK_PUBLISHED_UNTRACKED.
    expect(result.untrackedPublished).toEqual([
      {
        postId: "post-1",
        platform: "TIKTOK",
        reason: "no post_link could be matched to this account",
      },
    ]);
    // The paper trail (PostLog) is also honest, not just the return value —
    // this is the "visible state" half of the fix, inspectable on the post.
    const logMessage = db.postLog.create.mock.calls[0][0].data.message;
    expect(logMessage).toMatch(/NO view\/earnings tracking/);
  });

  it("a mint FAILURE (trackPublishedPost throws) is also reported untracked (informational), and does NOT un-publish", async () => {
    db.scheduledPost.findMany.mockResolvedValue([writtenPost()]); // TikTok target
    shared.track.mockRejectedValue(new Error("upstream mint failed"));
    stubToken();
    stubRead([
      HEADER_ROW,
      sheetRow({ postLink: "https://www.tiktok.com/@tt_handle/video/777" }),
    ]);

    const result = await syncStaffPublishedHandoffs(NOW);

    // The target still ends up PUBLISHED — a tracking failure must never cost
    // the creator their published post.
    expect(result.settled).toBe(1);
    expect(db.postTarget.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "PUBLISHED" }) }),
    );
    expect(result.untrackedPublished).toEqual([
      { postId: "post-1", platform: "TIKTOK", reason: "mint failed: upstream mint failed" },
    ]);
  });
});

describe("SHEET_WRITEBACK_PUBLISHED_UNTRACKED — the DURABLE alert lifecycle (Codex review of c3835129)", () => {
  // ⚠️ THE BUG THIS PINS: the first version derived this alert from
  // `result.untrackedPublished` — the targets THIS TICK happened to settle
  // untracked. A settled post leaves the SHEET_WRITTEN scan PERMANENTLY the
  // instant it settles, so the very next tick — even an entirely EMPTY one
  // (`written: []`, the exact early-return path) — unconditionally RESOLVED
  // the alert with no query of the real state at all. Green board, real gap,
  // invisible forever. Fixed by deriving the alert from a durable query
  // (`checkUntrackedPublishedPosts`, `prisma.postTarget.findMany`) that
  // re-observes the TRUE cumulative state on every call, independent of
  // `result`/`written` entirely.
  beforeEach(() => configure(FULL_ENV));

  it("queries MINTABLE platforms including Instagram — same set the mint loop uses", async () => {
    await syncStaffPublishedHandoffs(NOW);
    const args = db.postTarget.findMany.mock.calls[0][0];
    expect(args.where.status).toBe("PUBLISHED");
    expect(args.where.platformPost).toEqual({ is: null });
    expect(args.where.scheduledPost).toEqual({ publishHandoff: "SHEET_PUBLISHED" });
    expect(args.where.connectedAccount.platform.in).toEqual([
      "TIKTOK",
      "YOUTUBE",
      "FACEBOOK",
      "INSTAGRAM",
    ]);
  });

  it("a tick that finds an untracked publish (durably, via the query) raises the alert", async () => {
    db.postTarget.findMany.mockResolvedValue([
      { scheduledPostId: "post-9", connectedAccount: { platform: "TIKTOK" } },
    ]);

    await syncStaffPublishedHandoffs(NOW);

    const alert = recorded().find(
      (a) => a.code === ALERT_CODES.SHEET_WRITEBACK_PUBLISHED_UNTRACKED,
    );
    expect(alert?.severity).toBe("ERROR");
    expect(alert?.source).toBe(ALERT_SOURCES.CRON_SHEET_HANDOFF_WRITEBACK);
    expect(alert?.context).toMatchObject({ count: 1 });
  });

  it("⛔ THE REGRESSION: a LATER tick that scans/settles NOTHING does NOT resolve the alert while the post remains untracked", async () => {
    // Reproduces the reported bug's exact trigger: zero rows SHEET_WRITTEN
    // this tick (the early-return path) — which used to unconditionally
    // resolve this code — while the durable query proves the post from an
    // earlier tick is STILL untracked.
    db.scheduledPost.findMany.mockResolvedValue([]);
    db.postTarget.findMany.mockResolvedValue([
      { scheduledPostId: "post-9", connectedAccount: { platform: "TIKTOK" } },
    ]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.scanned).toBe(0); // the bug's exact trigger condition
    expect(
      resolved().some((a) => a.code === ALERT_CODES.SHEET_WRITEBACK_PUBLISHED_UNTRACKED),
    ).toBe(false); // THE FIX: must NOT resolve
    const alert = recorded().find(
      (a) => a.code === ALERT_CODES.SHEET_WRITEBACK_PUBLISHED_UNTRACKED,
    );
    expect(alert?.severity).toBe("ERROR"); // stays (re-)raised, durably
  });

  it("clears itself once the post is genuinely tracked — the durable query finds nothing", async () => {
    db.scheduledPost.findMany.mockResolvedValue([]);
    db.postTarget.findMany.mockResolvedValue([]); // backfilled / never untracked

    await syncStaffPublishedHandoffs(NOW);

    expect(
      resolved().some((a) => a.code === ALERT_CODES.SHEET_WRITEBACK_PUBLISHED_UNTRACKED),
    ).toBe(true);
    expect(
      recorded().some((a) => a.code === ALERT_CODES.SHEET_WRITEBACK_PUBLISHED_UNTRACKED),
    ).toBe(false);
  });

  it("runs BEFORE the Sheet is reached — fires even when the handoff Sheet is unconfigured", async () => {
    // No configure(FULL_ENV): the handoff env vars stay unset, so
    // `getHandoffSheetConfig()` would refuse before any Google call. The
    // durable check is DB-only and must not depend on the Sheet being
    // reachable at all.
    db.postTarget.findMany.mockResolvedValue([
      { scheduledPostId: "post-9", connectedAccount: { platform: "YOUTUBE" } },
    ]);

    await syncStaffPublishedHandoffs(NOW);

    expect(db.postTarget.findMany).toHaveBeenCalled();
    expect(
      recorded().some((a) => a.code === ALERT_CODES.SHEET_WRITEBACK_PUBLISHED_UNTRACKED),
    ).toBe(true);
  });
});

describe("a permalink is OPTIONAL — a bare post_link still closes the loop", () => {
  beforeEach(() => configure(FULL_ENV));

  it("publishes the target with no platformPostId rather than refusing", async () => {
    db.scheduledPost.findMany.mockResolvedValue([writtenPost()]);
    stubToken();
    stubRead([HEADER_ROW, sheetRow({ postLink: "posted" })]);

    const result = await syncStaffPublishedHandoffs(NOW);

    expect(result.settled).toBe(1);
    const data = db.postTarget.updateMany.mock.calls[0][0].data;
    expect(data.status).toBe("PUBLISHED");
    expect(data).not.toHaveProperty("platformPostId");
    expect(shared.track).not.toHaveBeenCalled();
  });

  it("never fabricates a providerPostId — the PFM recovery sweep resolves by it", async () => {
    db.scheduledPost.findMany.mockResolvedValue([writtenPost()]);
    stubToken();
    stubRead([HEADER_ROW, sheetRow({ postLink: "https://tiktok.com/x/1" })]);
    await syncStaffPublishedHandoffs(NOW);
    expect(db.postTarget.updateMany.mock.calls[0][0].data).not.toHaveProperty(
      "providerPostId",
    );
  });
});
