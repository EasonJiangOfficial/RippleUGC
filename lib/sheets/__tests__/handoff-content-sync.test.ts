/**
 * ⛔ THE STAFF ROW MUST NEVER SAY SOMETHING THE POST NO LONGER IS.
 *
 * The handoff seam had THREE questions and only TWO answers:
 *
 *   WHEN    — answered. A reschedule marks the old row SUPERSEDED and appends a
 *             fresh one at the corrected slot (`appendScheduledPostRow`).
 *   WHETHER — answered. Cancel / delete / re-hold / detach all retract
 *             (`retractHandoffSheetRowsForPost`).
 *   WHAT    — NOT answered. A creator who swapped the cut, rewrote the caption,
 *             or changed which accounts the post goes to left the row naming
 *             the OLD ones. Nothing noticed: the only gate that reaches the
 *             Sheet is the publish-QUEUE re-enqueue gate, which a content-only
 *             edit never trips — and a RETARGET, which does trip it, reaches the
 *             writer with the time UNCHANGED, so the key matches, the writer
 *             correctly answers "already present", and appends nothing.
 *
 * `syncHandoffSheetRowContent` is the third answer, and this file pins it.
 *
 * ⚠️ ZERO REAL GOOGLE CALLS. `fetch` is stubbed wholesale and routed by
 * URL/method — never by call order — exactly as `handoff-retraction.test.ts`
 * does it, so a test asserting "nothing was written" cannot pass merely because
 * a queued response ran out. The owner's live sheet is real and staff use it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const db = vi.hoisted(() => ({
  scheduledPost: { findUnique: vi.fn(), updateMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import {
  syncHandoffSheetRowContent,
  writeScheduledPostToHandoffSheet,
  retractHandoffSheetRowsForPost,
  HANDOFF_SHEET_HEADER_ROW,
  HANDOFF_CONTENT_COLUMNS,
  RIPPLE_NEVER_WRITE_COLUMNS,
  HANDOFF_ROW_CHANGED,
  HANDOFF_ROW_RETRACTED,
  HANDOFF_ROW_SUPERSEDED,
  utcToEtCells,
  padHandoffAppendForLiveHeader,
} from "@/lib/sheets/handoff-writer";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";
import { clearHandoffSheetTabIdCache } from "@/lib/sheets/client";
import { createFakeSheet, type FakeSheet } from "./fake-sheet";

const FULL_ENV = {
  GOOGLE_CLIENT_ID: "client-id",
  GOOGLE_CLIENT_SECRET: "client-secret",
  HANDOFF_SHEET_REFRESH_TOKEN: "refresh-token",
  HANDOFF_SHEET_ID: "sheet-id",
} as const;

const NOW = new Date("2026-08-01T12:00:00.000Z");
/** The slot the row in the sheet was written for. */
const SLOT = new Date("2026-08-02T09:00:00.000Z");

type ColumnName = (typeof HANDOFF_SHEET_HEADER_ROW)[number];
const COL = (name: ColumnName) => HANDOFF_SHEET_HEADER_ROW.indexOf(name);
const LETTER = (name: ColumnName) => String.fromCharCode(65 + COL(name));

/** The post as the DATABASE now holds it — the creator's edit already committed. */
function postRow(
  over: {
    scheduledAt?: Date;
    description?: string;
    hashtags?: string;
    videoId?: string;
    targets?: { connectedAccount: { platform: string; username: string } }[];
  } = {},
) {
  return {
    id: "post-1",
    publishTransport: null,
    publishHandoff: "SHEET_PENDING",
    description: over.description ?? "the NEW caption",
    hashtags: over.hashtags ?? "#new",
    scheduledAt: over.scheduledAt ?? SLOT,
    user: { email: "creator@example.com", name: "Ozzy" },
    video: {
      id: over.videoId ?? "video-2",
      filename: "cut2.mp4",
      storagePath: "u1/cut2.mp4",
    },
    targets: over.targets ?? [
      { connectedAccount: { platform: "INSTAGRAM", username: "ig_handle" } },
    ],
  };
}

/**
 * A sheet row as it really comes back, in {@link HANDOFF_SHEET_HEADER_ROW}
 * order, carrying the OLD content. Sheets omits TRAILING empties, so a row
 * nobody has touched past `post_link` is SHORT — built that way on purpose.
 */
function sheetRow(
  over: {
    postId?: string;
    scheduledAt?: Date;
    postLink?: string;
    rippleStatus?: string;
    notes?: string;
    status?: string;
    soundUrl?: string;
    submittedAt?: string;
  } = {},
): string[] {
  const { postDate, postTimeEt } = utcToEtCells(over.scheduledAt ?? SLOT);
  const values: Record<string, string> = {
    submitted_at: over.submittedAt ?? "",
    creator_name: "Ozzy",
    creator_email: "creator@example.com",
    platform: "TikTok",
    account_handle: "@tt_handle",
    video_url: "https://www.rippleugc.com/api/posts/handoff-video/OLD",
    caption: "the OLD caption",
    sound_url: over.soundUrl ?? "",
    post_date: postDate,
    post_time_et: postTimeEt,
    status: over.status ?? "",
    post_link: over.postLink ?? "",
    notes: over.notes ?? "",
    post_id: over.postId ?? "post-1",
    hashtags: "#old",
    ripple_status: over.rippleStatus ?? "",
    handed_off: "2026-08-01T10:00:00.000Z",
  };
  const row = HANDOFF_SHEET_HEADER_ROW.map((name) => values[name] ?? "");
  while (row.length > 0 && row[row.length - 1] === "") row.pop();
  return row;
}

interface Recorded {
  append: unknown[][];
  update: { range: string; values: unknown[][] }[];
  reads: string[];
  /** 1-based row numbers of each `deleteDimension` batch, in the order sent. */
  deleteBatches: number[][];
}

let fetchMock: ReturnType<typeof vi.fn>;
let recorded: Recorded;
/** The live in-memory sheet. `sheet.rows[0]` is the header (sheet row 1). */
let sheet: FakeSheet;

/**
 * Routes by URL/method, never by call order, over a sheet that REALLY SHIFTS
 * when a row is deleted — see `./fake-sheet.ts`. Range-aware reads matter here
 * as well as on the delete path: since 2026-09-06 every positional write is
 * preceded by a single-row re-read (the row-shift guard), and a stub that
 * ignored the range would hand that guard the header row.
 */
function stubGoogle(
  rows: string[][],
  opts: { failPut?: boolean; beforeRead?: (rows: string[][]) => void } = {},
): void {
  sheet = createFakeSheet(rows, opts);
  fetchMock.mockImplementation(async (url: unknown, init?: RequestInit) => {
    const answer = await sheet.fetch(url, init);
    recorded.append = sheet.calls.append;
    recorded.reads = sheet.calls.reads;
    recorded.update = sheet.calls.update;
    recorded.deleteBatches = sheet.calls.deleteBatches;
    return answer;
  });
}

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  vi.clearAllMocks();
  for (const name of HANDOFF_SHEET_ENV_VARS) delete process.env[name];
  delete process.env.HANDOFF_SHEET_TAB;
  for (const [k, v] of Object.entries(FULL_ENV)) process.env[k] = v;
  process.env.NEXTAUTH_SECRET = "test-secret";
  recorded = { append: [], update: [], reads: [], deleteBatches: [] };
  clearHandoffSheetTabIdCache();
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  db.scheduledPost.findUnique.mockResolvedValue(postRow());
  db.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
});

afterEach(() => {
  vi.unstubAllGlobals();
  process.env = { ...ORIGINAL_ENV };
});

/** Every cell any PUT wrote, flattened to `{ column, row, value }`. */
function writtenCells(): { column: string; row: number; value: unknown }[] {
  const out: { column: string; row: number; value: unknown }[] = [];
  for (const u of recorded.update) {
    // `Tab!D3:G3` or `Tab!P3`
    const a1 = u.range.split("!")[1] ?? "";
    const start = /^([A-Z])(\d+)/.exec(a1.split(":")[0]);
    if (!start) throw new Error(`unparseable A1 range in a write: ${u.range}`);
    const firstCol = start[1].charCodeAt(0);
    const rowNumber = Number(start[2]);
    (u.values[0] ?? []).forEach((value, i) => {
      out.push({
        column: String.fromCharCode(firstCol + i),
        row: rowNumber,
        value,
      });
    });
  }
  return out;
}

/** The value written into a named column, or undefined if it was never written. */
function wrote(name: ColumnName): unknown {
  return writtenCells().find((c) => c.column === LETTER(name))?.value;
}

describe("the content columns can never reach a staff-owned cell", () => {
  it("no HANDOFF_CONTENT_COLUMN is a RIPPLE_NEVER_WRITE_COLUMN", () => {
    for (const name of HANDOFF_CONTENT_COLUMNS) {
      expect(RIPPLE_NEVER_WRITE_COLUMNS as readonly string[]).not.toContain(name);
    }
    // And `ripple_status` is Ripple's own verdict column, never content.
    expect(HANDOFF_CONTENT_COLUMNS as readonly string[]).not.toContain(
      "ripple_status",
    );
  });
});

describe("a same-slot CONTENT change rewrites the live row", () => {
  it("clears saved cover and Trial Reel instructions on a normal content sync", async () => {
    const post = postRow();
    db.scheduledPost.findUnique.mockResolvedValue({ ...post,
      video: { ...post.video, coverImagePath: "covers/synthetic.jpg", coverFrameMs: null },
      targets: post.targets.map(target => ({ ...target, igTrialReelType: "performance" })),
    });
    const row = sheetRow();
    row[HANDOFF_SHEET_HEADER_ROW.indexOf("cover_url")] = "https://example.test/old-cover";
    row[HANDOFF_SHEET_HEADER_ROW.indexOf("ig_trial_reel")] = "performance";
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], row]);
    expect(await syncHandoffSheetRowContent("post-1", NOW)).toEqual({ ok: true, updated: 1, conflicted: 0 });
    expect(wrote("cover_url")).toBe("");
    expect(wrote("ig_trial_reel")).toBe("");
  });

  it("writes the new caption, video link, hashtags, platform and handle", async () => {
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], sheetRow()]);

    const result = await syncHandoffSheetRowContent("post-1", NOW);

    expect(result).toEqual({ ok: true, updated: 1, conflicted: 0 });
    expect(wrote("caption")).toBe("the NEW caption");
    expect(wrote("hashtags")).toBe("#new");
    expect(wrote("platform")).toBe("Instagram");
    expect(wrote("account_handle")).toBe("@ig_handle");
    // The video cell is a fresh signed pointer at the NEW video, not the old one.
    expect(String(wrote("video_url"))).toContain("/api/posts/handoff-video/");
    expect(String(wrote("video_url"))).not.toContain("OLD");
  });

  it("NEVER writes a RIPPLE_NEVER_WRITE_COLUMN", async () => {
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow({
        notes: "staff note — do not clobber",
        status: "in progress",
        soundUrl: "https://sound",
        submittedAt: "2026-07-30",
      }),
    ]);

    await syncHandoffSheetRowContent("post-1", NOW);

    const touched = new Set(writtenCells().map((c) => c.column));
    for (const name of RIPPLE_NEVER_WRITE_COLUMNS) {
      expect(touched.has(LETTER(name))).toBe(false);
    }
  });

  it("leaves `ripple_status` BLANK — the row is still live and now correct", async () => {
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], sheetRow()]);
    await syncHandoffSheetRowContent("post-1", NOW);
    expect(wrote("ripple_status")).toBeUndefined();
  });

  it("appends NOTHING — a same-slot change is a correction, not a second instruction", async () => {
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], sheetRow()]);
    await syncHandoffSheetRowContent("post-1", NOW);
    expect(recorded.append).toEqual([]);
  });
});

describe("the row is located by post_id, NEVER by position", () => {
  it("edits the row carrying THIS post id, three rows down, and no other", async () => {
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow({ postId: "someone-elses-post" }),
      sheetRow({ postId: "another-post" }),
      sheetRow({ postId: "post-1" }), // sheet row 4
    ]);

    const result = await syncHandoffSheetRowContent("post-1", NOW);

    expect(result).toEqual({ ok: true, updated: 1, conflicted: 0 });
    const rowsTouched = new Set(writtenCells().map((c) => c.row));
    expect([...rowsTouched]).toEqual([4]);
  });

  it("ignores a row for the same post at a DIFFERENT slot", async () => {
    // The post moved to SLOT; the T0 row is a superseded leftover and belongs
    // to the retraction path, not to this one.
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow({ scheduledAt: new Date("2026-08-02T07:00:00.000Z") }),
      sheetRow({ scheduledAt: SLOT }),
    ]);

    const result = await syncHandoffSheetRowContent("post-1", NOW);

    expect(result).toEqual({ ok: true, updated: 1, conflicted: 0 });
    expect(new Set(writtenCells().map((c) => c.row))).toEqual(new Set([3]));
  });

  it("writes nothing when this post has no row in the sheet", async () => {
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow({ postId: "someone-elses-post" }),
    ]);

    const result = await syncHandoffSheetRowContent("post-1", NOW);

    expect(result).toEqual({ ok: true, updated: 0, conflicted: 0 });
    expect(recorded.update).toEqual([]);
    expect(recorded.append).toEqual([]);
  });
});

describe("THE STAFF-MID-POST RACE — an answered row is never overwritten", () => {
  it("leaves the content cells ALONE and flags the disagreement in ripple_status", async () => {
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow({ postLink: "https://tiktok.com/@x/video/123" }),
    ]);

    const result = await syncHandoffSheetRowContent("post-1", NOW);

    expect(result).toEqual({ ok: true, updated: 0, conflicted: 1 });
    // The record of what actually went out survives untouched.
    expect(wrote("caption")).toBeUndefined();
    expect(wrote("video_url")).toBeUndefined();
    expect(wrote("post_link")).toBeUndefined();
    // ...and the disagreement is visible, in Ripple's OWN column.
    expect(String(wrote("ripple_status"))).toContain(HANDOFF_ROW_CHANGED);
  });

  it("does not re-flag a row it already flagged (idempotent under the race)", async () => {
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow({
        postLink: "https://tiktok.com/@x/video/123",
        rippleStatus: `${HANDOFF_ROW_CHANGED} 2026-08-01T11:00:00.000Z — …`,
      }),
    ]);

    const result = await syncHandoffSheetRowContent("post-1", NOW);

    expect(result).toEqual({ ok: true, updated: 0, conflicted: 0 });
    expect(recorded.update).toEqual([]);
  });
});

describe("a row that is already DEAD is left alone", () => {
  it.each([HANDOFF_ROW_RETRACTED, HANDOFF_ROW_SUPERSEDED])(
    "skips a row marked %s rather than reviving it with fresh content",
    async (marker) => {
      stubGoogle([
        [...HANDOFF_SHEET_HEADER_ROW],
        sheetRow({ rippleStatus: `${marker} 2026-08-01T11:00:00.000Z — …` }),
      ]);

      const result = await syncHandoffSheetRowContent("post-1", NOW);

      expect(result).toEqual({ ok: true, updated: 0, conflicted: 0 });
      expect(recorded.update).toEqual([]);
    },
  );
});

describe("IDEMPOTENCE — running twice does not double-write or corrupt", () => {
  it("the second run writes the same cells to the same row, never a new one", async () => {
    // The `video_url` cell is a signed token carrying `exp = Date.now() + TTL`,
    // so byte-identity across two runs is only observable with the clock held
    // still. Freezing it is what makes this assertion about the SYNC rather than
    // about the millisecond it ran in — and the cell it produces resolves to the
    // same (post, video) either way.
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    try {
      stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], sheetRow()]);

      const first = await syncHandoffSheetRowContent("post-1", NOW);
      const afterFirst = structuredClone(recorded.update);
      const second = await syncHandoffSheetRowContent("post-1", NOW);
      // `recorded.update` is the fake sheet's own cumulative log, so the second
      // run's writes are the TAIL, not a fresh array.
      const afterSecond = recorded.update.slice(afterFirst.length);

      expect(first).toEqual(second);
      expect(afterSecond).toEqual(afterFirst);
      expect(recorded.append).toEqual([]);
      // One row, still.
      expect(new Set(writtenCells().map((c) => c.row))).toEqual(new Set([2]));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("⛔ A FAILED WRITE IS NEVER REPORTED AS A SUCCESS", () => {
  it("returns the Google failure kind, not { ok: true }", async () => {
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], sheetRow()], { failPut: true });

    const result = await syncHandoffSheetRowContent("post-1", NOW);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.kind).toBe("TRANSIENT");
  });

  it("fails when the Sheet is not configured — an unwritten row is still LIVE", async () => {
    for (const name of HANDOFF_SHEET_ENV_VARS) delete process.env[name];
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], sheetRow()]);

    const result = await syncHandoffSheetRowContent("post-1", NOW);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.kind).toBe("NOT_CONFIGURED");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a FAILED READ is 'we do not know', never 'there is no row'", async () => {
    fetchMock.mockImplementation(async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith("https://oauth2.googleapis.com/token")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ access_token: "ya29.token" }),
        };
      }
      if ((init?.method ?? "GET") === "GET") {
        return {
          ok: false,
          status: 503,
          text: async () => "unavailable",
          json: async () => ({ error: { message: "unavailable" } }),
        };
      }
      throw new Error("a write must never be attempted after a failed read");
    });

    const result = await syncHandoffSheetRowContent("post-1", NOW);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.kind).toBe("TRANSIENT");
  });

  it("fails when the post has vanished rather than writing stale content", async () => {
    db.scheduledPost.findUnique.mockResolvedValue(null);
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], sheetRow()]);

    const result = await syncHandoffSheetRowContent("gone", NOW);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.kind).toBe("POST_UNAVAILABLE");
    expect(recorded.update).toEqual([]);
  });
});

describe("the marker's write-before-append ordering is untouched", () => {
  it("the content sync never writes publishHandoff", async () => {
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], sheetRow()]);
    await syncHandoffSheetRowContent("post-1", NOW);
    expect(db.scheduledPost.updateMany).not.toHaveBeenCalled();
  });
});

/**
 * ═══ THE *WHEN* HALF, WHICH ALREADY WORKED — PINNED SO IT KEEPS WORKING ════
 *
 * These do not test new code. They pin the behaviour the owner's ruling asked
 * for that this repo already had, INCLUDING the DST boundary — which is exactly
 * where hand-rolled timezone maths breaks, and the reason `utcToEtCells` runs on
 * the `Intl`-offset rail rather than a fixed ±5.
 */
describe("a TIME change on a handed-off post rewrites the ET cells", () => {
  it("supersedes the old row and appends the corrected slot", async () => {
    const NEW_SLOT = new Date("2026-08-03T09:00:00.000Z");
    db.scheduledPost.findUnique.mockResolvedValue(
      postRow({ scheduledAt: NEW_SLOT }),
    );
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], sheetRow({ scheduledAt: SLOT })]);

    const result = await writeScheduledPostToHandoffSheet("post-1", NOW);

    expect(result.ok).toBe(true);
    // The stale row is marked, in `ripple_status` and nowhere else.
    expect(String(wrote("ripple_status"))).toContain(HANDOFF_ROW_SUPERSEDED);
    // ...and the new row carries the corrected ET cells.
    const appended = recorded.append[0] as string[];
    expect(appended[COL("post_date")]).toBe("2026-08-03");
    expect(appended[COL("post_time_et")]).toBe("05:00"); // 09:00Z, EDT (UTC-4)
  });

  it("CROSSES THE SPRING-FORWARD BOUNDARY without drifting an hour", async () => {
    // Same UTC wall time either side of the 2026-03-08 transition. EST is
    // UTC-5, EDT is UTC-4 — fixed-offset arithmetic gets one of these wrong.
    const beforeDst = new Date("2026-03-07T15:00:00.000Z"); // 10:00 EST
    const afterDst = new Date("2026-03-09T15:00:00.000Z"); // 11:00 EDT

    expect(utcToEtCells(beforeDst)).toEqual({
      postDate: "2026-03-07",
      postTimeEt: "10:00",
    });
    expect(utcToEtCells(afterDst)).toEqual({
      postDate: "2026-03-09",
      postTimeEt: "11:00",
    });

    db.scheduledPost.findUnique.mockResolvedValue(
      postRow({ scheduledAt: afterDst }),
    );
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow({ scheduledAt: beforeDst }),
    ]);

    const result = await writeScheduledPostToHandoffSheet("post-1", NOW);

    expect(result.ok).toBe(true);
    const appended = recorded.append[0] as string[];
    expect(appended[COL("post_date")]).toBe("2026-03-09");
    expect(appended[COL("post_time_et")]).toBe("11:00");
    // The pre-transition row is retired, not left live at the old hour.
    expect(String(wrote("ripple_status"))).toContain(HANDOFF_ROW_SUPERSEDED);
  });

  it("CROSSES THE FALL-BACK BOUNDARY without drifting an hour", async () => {
    const beforeDst = new Date("2026-10-31T15:00:00.000Z"); // 11:00 EDT
    const afterDst = new Date("2026-11-02T15:00:00.000Z"); // 10:00 EST

    expect(utcToEtCells(beforeDst).postTimeEt).toBe("11:00");
    expect(utcToEtCells(afterDst).postTimeEt).toBe("10:00");

    db.scheduledPost.findUnique.mockResolvedValue(
      postRow({ scheduledAt: afterDst }),
    );
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow({ scheduledAt: beforeDst }),
    ]);

    await writeScheduledPostToHandoffSheet("post-1", NOW);

    const appended = recorded.append[0] as string[];
    expect(appended[COL("post_date")]).toBe("2026-11-02");
    expect(appended[COL("post_time_et")]).toBe("10:00");
  });
});

describe("a 17-col live sheet (leftover creator_email) keeps letters honest", () => {
  const liveHeader = [
    "submitted_at",
    "creator_name",
    "creator_email",
    ...HANDOFF_SHEET_HEADER_ROW.slice(2),
  ];

  function live17Row(
    over: Parameters<typeof sheetRow>[0] = {},
  ): string[] {
    const padded = padHandoffAppendForLiveHeader(sheetRow(over), liveHeader).map(
      String,
    );
    padded[2] = "creator@example.com";
    return padded;
  }

  it("rewrites hashtags at O and caption at G — never email (C) or post_id (N)", async () => {
    stubGoogle([liveHeader, live17Row()]);

    const result = await syncHandoffSheetRowContent("post-1", NOW);

    expect(result).toEqual({ ok: true, updated: 1, conflicted: 0 });
    const byCol = Object.fromEntries(
      writtenCells().map((c) => [c.column, c.value]),
    );
    expect(byCol.C).toBeUndefined();
    expect(byCol.N).toBeUndefined();
    expect(byCol.O).toBe("#new");
    expect(byCol.G).toBe("the NEW caption");
    expect(byCol.D).toBe("Instagram");
    expect(byCol.E).toBe("@ig_handle");
    expect(String(byCol.F)).toContain("/api/posts/handoff-video/");
    expect(byCol.P).toBeUndefined();
  });

  it("flags an already-posted row at P, not by overwriting hashtags at O", async () => {
    stubGoogle([
      liveHeader,
      live17Row({ postLink: "https://tiktok.com/@x/video/123" }),
    ]);

    const result = await syncHandoffSheetRowContent("post-1", NOW);

    expect(result).toEqual({ ok: true, updated: 0, conflicted: 1 });
    const cells = writtenCells();
    expect(cells).toHaveLength(1);
    expect(cells[0]?.column).toBe("P");
    expect(String(cells[0]?.value)).toContain(HANDOFF_ROW_CHANGED);
    expect(cells.some((c) => c.column === "O")).toBe(false);
  });
});

/**
 * MOVED TO THE NEW RULING, 2026-09-06. Owner: *"deleting a boosted post isnt
 * getting rid of it from the google sheet for some reaosn"*. This used to
 * assert that a cancel WROTE `RETRACTED` into `ripple_status` and touched no
 * other column. The property it was really protecting — a retraction never
 * disturbs a staff-owned cell — is stronger now that the whole row goes: the
 * assertion is that NOTHING is written at all, and the staff cells that were on
 * that row leave with it.
 */
describe("a CANCEL removes the row without writing into any staff column", () => {
  it("deletes the row and writes nothing", async () => {
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow({
        notes: "staff note",
        status: "queued",
        soundUrl: "https://sound",
        submittedAt: "2026-07-30",
      }),
    ]);

    const result = await retractHandoffSheetRowsForPost(
      "post-1",
      "the creator cancelled this post.",
    );

    expect(result).toEqual({ ok: true, retracted: 1 });
    expect(recorded.deleteBatches).toEqual([[2]]);
    expect(writtenCells()).toEqual([]);
    expect(sheet.rows).toHaveLength(1);
  });
});


describe("content sync does not mutate another transport", () => {
  it.each(["SWELLO", "UNKNOWN", undefined])("refuses %s before any Google read or write", async (publishTransport) => {
    db.scheduledPost.findUnique.mockResolvedValue({ publishTransport, publishHandoff: "SHEET_WRITTEN" });
    expect(await syncHandoffSheetRowContent("post-1", NOW)).toMatchObject({ ok: false, kind: "POST_UNAVAILABLE" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
