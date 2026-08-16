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
  HANDOFF_ROW_RETRACTED,
  HANDOFF_ROW_SUPERSEDED,
  utcToEtCells,
  etCellsToUtc,
  padHandoffAppendForLiveHeader,
} from "@/lib/sheets/handoff-writer";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";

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
}

let fetchMock: ReturnType<typeof vi.fn>;
let recorded: Recorded;

/**
 * Routes by URL/method, never by call order. `failPut` makes the ONE write this
 * seam performs fail, which is the only way to prove a failure is never reported
 * as a success.
 */
function stubGoogle(rows: string[][], opts: { failPut?: boolean } = {}): void {
  fetchMock.mockImplementation(async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    if (u.startsWith("https://oauth2.googleapis.com/token")) {
      return { ok: true, status: 200, json: async () => ({ access_token: "ya29.token" }) };
    }
    if (u.includes(":append")) {
      const body = JSON.parse(String(init?.body)) as { values: unknown[][] };
      recorded.append.push(...body.values);
      return {
        ok: true,
        status: 200,
        json: async () => ({ updates: { updatedRange: "Scheduled!A9:Q9" } }),
      };
    }
    if ((init?.method ?? "GET") === "PUT") {
      if (opts.failPut) {
        return {
          ok: false,
          status: 500,
          text: async () => "backend error",
          json: async () => ({ error: { message: "backend error" } }),
        };
      }
      const body = JSON.parse(String(init?.body)) as { values: unknown[][] };
      recorded.update.push({ url: u, values: body.values });
      return { ok: true, status: 200, json: async () => ({ updatedRange: "Scheduled!P2" }) };
    }
    recorded.reads.push(u);
    return { ok: true, status: 200, json: async () => ({ values: rows }) };
  });
}

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  vi.clearAllMocks();
  for (const name of HANDOFF_SHEET_ENV_VARS) delete process.env[name];
  delete process.env.HANDOFF_SHEET_TAB;
  for (const [k, v] of Object.entries(FULL_ENV)) process.env[k] = v;
  process.env.NEXTAUTH_SECRET = "test-secret";
  recorded = { append: [], update: [], reads: [] };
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

describe("D2 — retractHandoffSheetRowsForPost: the kill switch every exit needs", () => {
  it("marks every LIVE row of the post 'do not publish', with the reason", async () => {
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow(),
      sheetRow({ scheduledAt: NEW_SLOT }),
    ]);

    const result = await retractHandoffSheetRowsForPost(
      "post-1",
      "the creator cancelled this post.",
      NOW,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.retracted).toBe(2);

    // Column P (ripple_status) and ONLY column P — H/K/L/M are staff-owned,
    // and overwriting one would either forge a publication or erase one.
    expect(recorded.update).toHaveLength(2);
    for (const write of recorded.update) {
      expect(write.url).toContain("!O");
      expect(String(write.values[0]?.[0])).toContain(HANDOFF_ROW_RETRACTED);
      expect(String(write.values[0]?.[0])).toContain("the creator cancelled this post.");
      expect(String(write.values[0]?.[0])).toContain(NOW.toISOString());
    }
    expect(recorded.update.map((w) => w.url.split("!")[1]?.split("?")[0])).toEqual([
      "O2",
      "O3",
    ]);
  });

  it("leaves an ANSWERED row and an ALREADY-RETRACTED row exactly as they are", async () => {
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow({ postLink: "https://tiktok.com/x/1" }),
      sheetRow({ scheduledAt: NEW_SLOT, rippleStatus: "SUPERSEDED earlier" }),
      sheetRow({ scheduledAt: new Date("2026-08-04T09:00:00.000Z") }),
    ]);

    const result = await retractHandoffSheetRowsForPost("post-1", "deleted.", NOW);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.retracted).toBe(1);
    expect(recorded.update).toHaveLength(1);
    expect(recorded.update[0]?.url).toContain("!O4");
  });

  it("touches no other post's rows", async () => {
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow({ postId: "post-2" }),
      sheetRow(),
    ]);

    await retractHandoffSheetRowsForPost("post-1", "deleted.", NOW);

    expect(recorded.update).toHaveLength(1);
    expect(recorded.update[0]?.url).toContain("!O3");
  });

  it("⛔ NEVER reports success for a retraction that did not happen — write failure", async () => {
    // The exact mistake this seam shipped once already: a no-op answered as a
    // success. If Google refuses the write, the row is STILL LIVE.
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], sheetRow()], { failPut: true });

    const result = await retractHandoffSheetRowsForPost("post-1", "deleted.", NOW);

    expect(
      result.ok,
      "a failed Sheet write was reported as a completed retraction — the row is " +
        "still live in front of staff and nothing will say so",
    ).toBe(false);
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

    const result = await retractHandoffSheetRowsForPost("post-1", "deleted.", NOW);

    expect(result.ok).toBe(false);
    expect(recorded.update).toHaveLength(0);
  });

  it("⛔ NEVER reports success — an unconfigured service is a FAILURE, not a shrug", async () => {
    // A SHEET_WRITTEN row only exists because the Sheet WAS configured when it
    // was appended, so "no config" means a stranded, live row.
    for (const name of HANDOFF_SHEET_ENV_VARS) delete process.env[name];

    const result = await retractHandoffSheetRowsForPost("post-1", "deleted.", NOW);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.kind).toBe("NOT_CONFIGURED");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("on a 17-col live sheet, retracts P (ripple_status) and does not write hashtags at O", async () => {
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
      NOW,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.retracted).toBe(1);
    expect(recorded.update).toHaveLength(1);
    const a1 = decodeURIComponent(
      recorded.update[0]?.url.split("/values/")[1]?.split("?")[0] ?? "",
    );
    expect(a1).toMatch(/!P2$/);
    expect(a1).not.toContain("!O");
    expect(String(recorded.update[0]?.values[0]?.[0])).toContain(
      HANDOFF_ROW_RETRACTED,
    );
  });

  it("a post with no rows at all is an honest zero, not an error", async () => {
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], sheetRow({ postId: "post-9" })]);

    const result = await retractHandoffSheetRowsForPost("post-1", "deleted.", NOW);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.retracted).toBe(0);
    expect(recorded.update).toHaveLength(0);
  });
});
