/**
 * ⛔ THE STAFF SHEET IS A RAIL WITH NO BRAKE.
 *
 * Two defects, one seam, both about a row that stops being true while a human is
 * still holding it:
 *
 *   D1 — RE-HANDING OFF A POST STAFF ALREADY PUBLISHED. No concurrency and no
 *        exotic timing: staff fill `post_link` on the T0 row, the write-back
 *        runs on a 60s tick, and inside that minute the database still reads
 *        SCHEDULED / SHEET_WRITTEN. A creator dragging the post to T1 made the
 *        writer skip the answered row (correctly — their answer is the only
 *        record the post went out) and then append a SECOND live row anyway.
 *        The same video, published twice, to a real customer's accounts.
 *
 *   D2 — NO EXIT PATH RETRACTS. `ripple_status` ("" = this row is LIVE) was
 *        written by exactly one caller, the re-handoff. Cancel, hard delete,
 *        re-hold and video detach all left the row LIVE with a blank status
 *        cell, so a human published a post the creator had withdrawn. The
 *        mechanism existed; nothing could call it.
 *
 * 2026-09-06: D2's REMEDY changed. Owner: *"deleting a boosted post isnt getting
 * rid of it from the google sheet for some reaosn"*. A retraction no longer
 * annotates the row, it DELETES it. The D2 block below was moved to that ruling
 * rather than dropped — see its docblock for what each old assertion became.
 *
 * 2026-08-14: remapped onto the owner's 17-column staff sheet — `ripple_status`
 * is now column P (index 15), and the identity's "scheduled for" is
 * reconstructed from `post_date` + `post_time_et` (ET) rather than read from a
 * single UTC cell.
 *
 * ⚠️ ZERO REAL GOOGLE CALLS. `fetch` is stubbed wholesale, routed by URL/method
 * exactly as `__tests__/u08-sheet-duplicate-rows.test.ts` does it, so a test that
 * asserts "nothing was appended" cannot pass merely because a queued response
 * ran out.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const db = vi.hoisted(() => ({
  scheduledPost: { findUnique: vi.fn(), updateMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import {
  writeScheduledPostToHandoffSheet,
  retractHandoffSheetRowsForPost,
  handoffSheetRowKey,
  HANDOFF_SHEET_HEADER_ROW,
  HANDOFF_ROW_SUPERSEDED,
  utcToEtCells,
  etCellsToUtc,
  padHandoffAppendForLiveHeader,
} from "@/lib/sheets/handoff-writer";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";
import { clearHandoffSheetTabIdCache } from "@/lib/sheets/client";
import {
  createFakeSheet,
  type FakeSheet,
  type FakeSheetOptions,
} from "./fake-sheet";

const FULL_ENV = {
  GOOGLE_CLIENT_ID: "client-id",
  GOOGLE_CLIENT_SECRET: "client-secret",
  HANDOFF_SHEET_REFRESH_TOKEN: "refresh-token",
  HANDOFF_SHEET_ID: "sheet-id",
} as const;

const NOW = new Date("2026-08-01T12:00:00.000Z");
/** The slot the post was handed off for, and that staff answered. */
const SLOT = new Date("2026-08-02T09:00:00.000Z");
/** Where the creator drags it, a minute after staff pressed publish. */
const NEW_SLOT = new Date("2026-08-03T09:00:00.000Z");

function postRow(scheduledAt: Date) {
  return {
    id: "post-1",
    publishTransport: null,
    publishHandoff: "SHEET_PENDING",
    description: "a caption",
    hashtags: "#a #b",
    scheduledAt,
    user: { email: "creator@example.com", name: "Ozzy" },
    video: { id: "video-1", filename: "cut.mp4", storagePath: "u1/cut.mp4" },
    targets: [{ connectedAccount: { platform: "TIKTOK", username: "tt_handle" } }],
  };
}

/**
 * A sheet row as it really comes back, in {@link HANDOFF_SHEET_HEADER_ROW}
 * order. Sheets omits TRAILING empties, so a row nobody has touched past
 * `post_link` is SHORT — built that way on purpose.
 */
function sheetRow(
  over: {
    postId?: string;
    scheduledAt?: Date;
    handedOffAt?: string;
    postLink?: string;
    rippleStatus?: string;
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
    hashtags: "#a #b",
    ripple_status: over.rippleStatus ?? "",
    handed_off: over.handedOffAt ?? "2026-08-01T10:00:00.000Z",
  };
  const row = HANDOFF_SHEET_HEADER_ROW.map((name) => values[name] ?? "");
  while (row.length > 0 && row[row.length - 1] === "") row.pop();
  return row;
}

interface Recorded {
  append: unknown[][];
  update: { url: string; values: unknown[][] }[];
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
 * when a row is deleted — see `./fake-sheet.ts` for why a canned response
 * cannot test the delete path. `failPut` / `failDelete` make the write fail,
 * which is the only way to prove a failure is never reported as a success.
 */
function stubGoogle(
  rows: string[][],
  opts: FakeSheetOptions = {},
): void {
  sheet = createFakeSheet(rows, opts);
  fetchMock.mockImplementation(async (url: unknown, init?: RequestInit) => {
    const answer = await sheet.fetch(url, init);
    recorded.append = sheet.calls.append;
    recorded.reads = sheet.calls.reads;
    recorded.deleteBatches = sheet.calls.deleteBatches;
    recorded.update = sheet.calls.update.map((u) => ({
      // The existing assertions read `.url` and split on "!", so the decoded
      // A1 range stands in for it — same information, no encoding to undo.
      url: u.range,
      values: u.values,
    }));
    return answer;
  });
}

/** Every `post_id` still in the sheet, top to bottom. The survivor assertion. */
function survivingPostIds(): string[] {
  const col = HANDOFF_SHEET_HEADER_ROW.indexOf("post_id");
  return sheet.rows.slice(1).map((row) => String(row[col] ?? ""));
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
  db.scheduledPost.findUnique.mockResolvedValue(postRow(NEW_SLOT));
  db.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
});

afterEach(() => {
  vi.unstubAllGlobals();
  process.env = { ...ORIGINAL_ENV };
});

/** The (post_id, scheduled-for) pair of every row the writer appended. */
function appendedKeys(): string[] {
  const postIdColumn = HANDOFF_SHEET_HEADER_ROW.indexOf("post_id");
  const postDateColumn = HANDOFF_SHEET_HEADER_ROW.indexOf("post_date");
  const postTimeColumn = HANDOFF_SHEET_HEADER_ROW.indexOf("post_time_et");
  return recorded.append.map((row) => {
    const at = etCellsToUtc(String(row[postDateColumn]), String(row[postTimeColumn]));
    if (!at) throw new Error("unparseable ET cells in an appended test row");
    return handoffSheetRowKey(String(row[postIdColumn]), at);
  });
}

describe("D1 — a post STAFF ALREADY PUBLISHED is never re-appended at a new slot", () => {
  it("REFUSES with ALREADY_PUBLISHED and appends NOTHING", async () => {
    // Row 2 is the T0 row staff answered. The DB row has already moved to T1
    // (the creator's drag committed before the writer was reached), so the
    // answered row is at a DIFFERENT key and the old code fell straight through
    // the retract skip and appended a second live instruction.
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow({ postLink: "https://tiktok.com/x/1" }),
    ]);

    const result = await writeScheduledPostToHandoffSheet("post-1", NOW);

    // THE ASSERTION THAT MATTERS: staff are not asked to publish it again.
    expect(
      recorded.append,
      "a second LIVE row was appended for a video a human has already posted — " +
        "the same video goes out twice, to a real customer's accounts",
    ).toHaveLength(0);
    expect(appendedKeys()).toEqual([]);

    // And the answer is a REFUSAL, not a success. "returns 200 over a Sheet the
    // staff never saw change" is the defect twice over in this seam.
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.kind).toBe("ALREADY_PUBLISHED");
    expect(result.error).toContain("ALREADY PUBLISHED");
    expect(result.error).toContain("post-1");

    // The marker is NOT advanced to SHEET_WRITTEN — the row stays SHEET_PENDING
    // so the recovery sweep re-reads the Sheet and surfaces it as stale.
    expect(db.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("does not touch the answered row's status cell either", async () => {
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow({ postLink: "https://tiktok.com/x/1" }),
    ]);

    await writeScheduledPostToHandoffSheet("post-1", NOW);

    // Marking it SUPERSEDED would overwrite the only record that the post went
    // out. The refusal happens BEFORE any write of any kind.
    expect(recorded.update).toHaveLength(0);
  });

  it("GUARDS THE GUARD — an UNANSWERED stale row still retracts and re-appends", async () => {
    // Same shape, `post_link` blank. This is the ordinary reschedule and it
    // must keep working, or the refusal above would just be a broken feature.
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], sheetRow()]);

    const result = await writeScheduledPostToHandoffSheet("post-1", NOW);

    expect(result.ok).toBe(true);
    expect(appendedKeys()).toEqual([handoffSheetRowKey("post-1", NEW_SLOT)]);
    expect(recorded.update).toHaveLength(1);
    expect(String(recorded.update[0]?.values[0]?.[0])).toContain(HANDOFF_ROW_SUPERSEDED);
  });

  it("GUARDS THE GUARD — an answered row belonging to ANOTHER post is ignored", async () => {
    // Scoping matters: `postId` is the filter, and a sheet full of other
    // creators' published rows must not freeze this post.
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow({ postId: "post-2", postLink: "https://tiktok.com/x/1" }),
    ]);

    const result = await writeScheduledPostToHandoffSheet("post-1", NOW);

    expect(result.ok).toBe(true);
    expect(recorded.append).toHaveLength(1);
  });

  it("GUARDS THE GUARD — an answered row at the SAME slot is the already-present case", async () => {
    // A PATCH that changes only the platforms re-runs the handoff at the SAME
    // instant. That row IS the live key, so nothing is appended and the marker
    // is simply re-confirmed — the pre-existing D1 behaviour, unchanged.
    db.scheduledPost.findUnique.mockResolvedValue(postRow(SLOT));
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow({ postLink: "https://tiktok.com/x/1" }),
    ]);

    const result = await writeScheduledPostToHandoffSheet("post-1", NOW);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.alreadyPresent).toBe(true);
    expect(recorded.append).toHaveLength(0);
  });

  it("a row someone published DESPITE a retraction still counts as published", async () => {
    // `rippleStatus` is deliberately not part of the test. A staff member who
    // publishes a row we already struck out has still published the video.
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow({
        postLink: "https://tiktok.com/x/1",
        rippleStatus: `${HANDOFF_ROW_SUPERSEDED} 2026-08-01T11:00:00.000Z — do NOT publish`,
      }),
    ]);

    const result = await writeScheduledPostToHandoffSheet("post-1", NOW);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.kind).toBe("ALREADY_PUBLISHED");
    expect(recorded.append).toHaveLength(0);
  });
});


/**
 * ═══ D2, RE-RULED 2026-09-06: A RETRACTION DELETES THE ROW ═════════════════
 *
 * Owner: *"deleting a boosted post isnt getting rid of it from the google sheet
 * for some reaosn"*.
 *
 * These tests used to pin the OPPOSITE behaviour — that a retraction wrote
 * `RETRACTED …` into `ripple_status` and LEFT the row in the sheet. That was a
 * deliberate design (keep the row as an audit trail), and it is what the owner
 * is overruling. The tests are MOVED to the new ruling rather than deleted:
 * every property they protected is still asserted here — no staff column is
 * ever touched, an answered row is never disturbed, another post's rows are
 * never in scope, and a failure is never reported as a success — only the
 * verb changed from "mark" to "delete".
 */
describe("D2 — retractHandoffSheetRowsForPost: the row is GONE, not annotated", () => {
  it("DELETES every LIVE row of the post and writes nothing at all", async () => {
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow(),
      sheetRow({ scheduledAt: NEW_SLOT }),
    ]);

    const result = await retractHandoffSheetRowsForPost(
      "post-1",
      "the creator cancelled this post.",
    );

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.retracted).toBe(2);

    // THE OWNER'S ASSERTION: the rows are not in the sheet any more.
    expect(survivingPostIds()).toEqual([]);
    expect(sheet.rows).toHaveLength(1); // the header, and only the header

    // And no cell was written on the way out — a "do NOT publish" note in
    // `ripple_status` is exactly the behaviour being replaced.
    expect(recorded.update).toEqual([]);
  });

  it("⚠️ DELETES IN DESCENDING ROW ORDER — the mistake this change exists to avoid", async () => {
    // Rows 2 and 5 belong to post-1; 3, 4 and 6 belong to other creators.
    // `deleteDimension` renumbers as it goes, so a batch ordered ASCENDING
    // removes row 2 and then what is NOW row 5 — which is the creator who was
    // at row 6. The survivors are the only assertion that can tell the two
    // orderings apart.
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow(),
      sheetRow({ postId: "post-2" }),
      sheetRow({ postId: "post-3" }),
      sheetRow({ scheduledAt: NEW_SLOT }),
      sheetRow({ postId: "post-4" }),
    ]);

    const result = await retractHandoffSheetRowsForPost("post-1", "deleted.");

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.retracted).toBe(2);

    expect(
      recorded.deleteBatches,
      "the batch must name its rows DESCENDING; ascending deletes the wrong " +
        "second row and no error is raised anywhere",
    ).toEqual([[5, 2]]);
    expect(
      survivingPostIds(),
      "a row belonging to another creator was deleted by the row-shift",
    ).toEqual(["post-2", "post-3", "post-4"]);
  });

  it("sends ONE batchUpdate for the whole set, not one call per row", async () => {
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow(),
      sheetRow({ scheduledAt: NEW_SLOT }),
      sheetRow({ scheduledAt: new Date("2026-08-04T09:00:00.000Z") }),
    ]);

    await retractHandoffSheetRowsForPost("post-1", "deleted.");

    expect(recorded.deleteBatches).toEqual([[4, 3, 2]]);
  });

  it("leaves an ANSWERED row and an ALREADY-RETRACTED row exactly as they are", async () => {
    // Unchanged ruling, new verb. The answered row's `post_link` is the only
    // record the post went out — deleting it would erase the evidence. A row
    // already carrying any `ripple_status` has been dealt with already.
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow({ postLink: "https://tiktok.com/x/1" }),
      sheetRow({ scheduledAt: NEW_SLOT, rippleStatus: "SUPERSEDED earlier" }),
      sheetRow({ scheduledAt: new Date("2026-08-04T09:00:00.000Z") }),
    ]);

    const result = await retractHandoffSheetRowsForPost("post-1", "deleted.");

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.retracted).toBe(1);
    expect(recorded.deleteBatches).toEqual([[4]]);
    expect(sheet.rows).toHaveLength(3);
    expect(String(sheet.rows[1]?.[HANDOFF_SHEET_HEADER_ROW.indexOf("post_link")]))
      .toBe("https://tiktok.com/x/1");
  });

  it("touches no other post's rows", async () => {
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow({ postId: "post-2" }),
      sheetRow(),
    ]);

    await retractHandoffSheetRowsForPost("post-1", "deleted.");

    expect(recorded.deleteBatches).toEqual([[3]]);
    expect(survivingPostIds()).toEqual(["post-2"]);
  });

  it("⛔ NEVER reports success for a retraction that did not happen — delete refused", async () => {
    // The exact mistake this seam shipped once already: a no-op answered as a
    // success. If Google refuses the delete, the row is STILL LIVE.
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], sheetRow()], { failDelete: true });

    const result = await retractHandoffSheetRowsForPost("post-1", "deleted.");

    expect(
      result.ok,
      "a failed Sheet delete was reported as a completed retraction — the row " +
        "is still live in front of staff and nothing will say so",
    ).toBe(false);
    expect(sheet.rows).toHaveLength(2);
  });

  it("⛔ NEVER reports success — an unreadable Sheet is 'we do not know'", async () => {
    fetchMock.mockImplementation(async (url: unknown) => {
      const u = String(url);
      if (u.startsWith("https://oauth2.googleapis.com/token")) {
        return { ok: true, status: 200, json: async () => ({ access_token: "ya29.token" }) };
      }
      return {
        ok: false,
        status: 503,
        text: async () => "unavailable",
        json: async () => ({ error: { message: "unavailable" } }),
      };
    });

    const result = await retractHandoffSheetRowsForPost("post-1", "deleted.");

    expect(result.ok).toBe(false);
    expect(recorded.deleteBatches).toEqual([]);
  });

  it("⛔ NEVER reports success — an unconfigured service is a FAILURE, not a shrug", async () => {
    // A SHEET_WRITTEN row only exists because the Sheet WAS configured when it
    // was appended, so "no config" means a stranded, live row.
    for (const name of HANDOFF_SHEET_ENV_VARS) delete process.env[name];

    const result = await retractHandoffSheetRowsForPost("post-1", "deleted.");

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.kind).toBe("NOT_CONFIGURED");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("on a 17-col live sheet the delete still finds the row by post_id, not by letter", async () => {
    // The 17-col case was a MARK test about writing P and not O. There is no
    // column in a delete, so what it now proves is that a leftover
    // `creator_email` column does not stop the row being identified.
    const liveHeader = [
      "submitted_at",
      "creator_name",
      "creator_email",
      ...HANDOFF_SHEET_HEADER_ROW.slice(2),
    ];
    const liveRow = padHandoffAppendForLiveHeader(sheetRow(), liveHeader).map(
      String,
    );
    liveRow[2] = "creator@example.com";
    stubGoogle([liveHeader, liveRow]);

    const result = await retractHandoffSheetRowsForPost(
      "post-1",
      "the creator cancelled this post.",
    );

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.retracted).toBe(1);
    expect(recorded.deleteBatches).toEqual([[2]]);
    expect(recorded.update).toEqual([]);
    expect(sheet.rows).toHaveLength(1);
  });

  it("a post with no rows at all is an honest zero, not an error", async () => {
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], sheetRow({ postId: "post-9" })]);

    const result = await retractHandoffSheetRowsForPost("post-1", "deleted.");

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.retracted).toBe(0);
    // Not even a gid lookup: a set with no targets makes no Google call.
    expect(recorded.deleteBatches).toEqual([]);
    expect(sheet.calls.gidLookups).toBe(0);
  });

  it("⛔ NEVER deletes the HEADER, whatever a caller asks for", async () => {
    // Row 1 is where every column index comes from. `readHandoffRowIdentity`
    // already refuses it (no `post_id`), and `deleteHandoffSheetRows` refuses
    // it a second time — this asserts the first line of that defence.
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW]]);

    const result = await retractHandoffSheetRowsForPost("post-1", "deleted.");

    expect(result.ok).toBe(true);
    expect(recorded.deleteBatches).toEqual([]);
    expect(sheet.rows).toHaveLength(1);
  });
});

/**
 * ═══ THE RACES `docs/METHOD.md` DEMANDS OF A NEW WRITE PATH ════════════════
 *
 * A delete is the first operation in this module that REMOVES a row, and every
 * other writer holds a `rowNumber` it read earlier. These are the six
 * questions, each answered by a guard the test drives rather than by a
 * paragraph.
 */
describe("the delete path under concurrency", () => {
  it("RETRY AFTER A COMPLETED DELETE is idempotent — nothing is deleted twice", async () => {
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow(),
      sheetRow({ postId: "post-2" }),
    ]);

    const first = await retractHandoffSheetRowsForPost("post-1", "deleted.");
    const second = await retractHandoffSheetRowsForPost("post-1", "deleted.");

    expect(first.ok && first.retracted).toBe(1);
    // The retry matches by IDENTITY, not by position, so the row that moved up
    // into slot 2 is NOT mistaken for the one that was there before.
    expect(second.ok && second.retracted).toBe(0);
    expect(recorded.deleteBatches).toEqual([[2]]);
    expect(survivingPostIds()).toEqual(["post-2"]);
  });

  it("A CONCURRENT DELETE that shifts the row REFUSES rather than deleting a stranger", async () => {
    // The whole hazard, driven: between our full-sheet read and our delete,
    // another retraction removes the row ABOVE ours. Our `rowNumber` 3 now
    // points at post-3. Without the re-read guard we would delete post-3.
    let shifted = false;
    stubGoogle(
      [
        [...HANDOFF_SHEET_HEADER_ROW],
        sheetRow({ postId: "post-2" }),
        sheetRow(),
        sheetRow({ postId: "post-3" }),
      ],
      {
        beforeRead(rows, range) {
          // Fire once, on the single-row GUARD read (`Tab!A3:R3`) — i.e. after
          // the sweep's unbounded `Tab!A:R` read has already handed us
          // rowNumber 3. Firing on the full read would move the sheet before
          // the code decided anything and prove nothing.
          if (shifted || !/\d/.test(range)) return;
          shifted = true;
          rows.splice(1, 1); // someone else deleted post-2's row
        },
      },
    );

    const result = await retractHandoffSheetRowsForPost("post-1", "deleted.");

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.kind).toBe("TRANSIENT");
    expect(result.error).toContain("no longer the row Ripple read");
    expect(
      recorded.deleteBatches,
      "a shifted row number was sent to deleteDimension — another creator's " +
        "post was removed from the staff queue",
    ).toEqual([]);
    expect(survivingPostIds()).toEqual(["post-1", "post-3"]);
  });

  it("THE ROW CHANGED UNDER US — staff answer it between our read and our delete", async () => {
    // A staff member pastes `post_link` in the last moment. Their answer is
    // the only record the post went out; the guard sees the cell is no longer
    // blank and refuses, so it survives.
    const linkColumn = HANDOFF_SHEET_HEADER_ROW.indexOf("post_link");
    let answered = false;
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], sheetRow()], {
      beforeRead(rows, range) {
        // Only on the single-row guard read — see the test above.
        if (answered || !/\d/.test(range)) return;
        answered = true;
        const row = rows[1];
        if (!row) return;
        while (row.length <= linkColumn) row.push("");
        row[linkColumn] = "https://tiktok.com/x/9";
      },
    });

    const result = await retractHandoffSheetRowsForPost("post-1", "deleted.");

    expect(result.ok).toBe(false);
    expect(recorded.deleteBatches).toEqual([]);
    expect(sheet.rows).toHaveLength(2);
  });

  it("DEATH BETWEEN THE DELETE AND THE DATABASE WRITE leaves a retryable state", async () => {
    // `retractHandoffSheetRowsForPost` writes NOTHING to the database — the
    // route deletes the post only AFTER this returns ok (app/api/posts/[id]).
    // So a crash in between leaves the row gone and the post present, and the
    // retry is the idempotent zero above. Asserted here as the property the
    // ordering depends on: no Prisma write happens on this path at all.
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], sheetRow()]);

    await retractHandoffSheetRowsForPost("post-1", "deleted.");

    expect(db.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(db.scheduledPost.findUnique).toHaveBeenCalledWith({ where: { id: "post-1" }, select: { publishTransport: true, publishHandoff: true } });
  });

  it("resolves the tab's gid from the API and never hardcodes one", async () => {
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], sheetRow()], { gid: 4242 });

    const result = await retractHandoffSheetRowsForPost("post-1", "deleted.");

    // The fake throws if a delete is aimed at any other gid, so `ok` IS the
    // assertion that the number came from `sheets.properties`.
    expect(result.ok).toBe(true);
    expect(sheet.calls.gidLookups).toBe(1);
  });

  it("caches the gid, so a second retraction pays one round trip, not two", async () => {
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow(),
      sheetRow({ postId: "post-2" }),
    ]);

    await retractHandoffSheetRowsForPost("post-1", "deleted.");
    await retractHandoffSheetRowsForPost("post-2", "deleted.");

    expect(sheet.calls.gidLookups).toBe(1);
    expect(survivingPostIds()).toEqual([]);
  });
});


describe("retraction does not mutate another transport", () => {
  it.each(["SWELLO", "UNKNOWN", undefined])("refuses %s before any Google read or delete", async (publishTransport) => {
    db.scheduledPost.findUnique.mockResolvedValue({ ...postRow(SLOT), publishTransport });
    expect(await retractHandoffSheetRowsForPost("post-1", "synthetic")).toMatchObject({ ok: false, kind: "POST_UNAVAILABLE" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.scheduledPost.updateMany).not.toHaveBeenCalled();
  });
});
