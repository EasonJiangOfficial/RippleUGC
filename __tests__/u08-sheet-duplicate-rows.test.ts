/**
 * __tests__/u08-sheet-duplicate-rows.test.ts — THE STAFF SHEET MUST NEVER SHOW
 * THE SAME POST TWICE.
 *
 * ⚠️ NO LIVE GOOGLE CALL IS MADE ANYWHERE IN THIS FILE. `fetch` is stubbed for
 * every test and every request is routed by URL/method, so a call the code did
 * not make simply never appears in the recorded lists.
 *
 * The irreversible outcome this whole subsystem exists to prevent is A VIDEO
 * PUBLISHED TWICE to a creator's real accounts. Two ways the writer produced
 * one, both covered here:
 *
 *   1. The RE-handoff appends unconditionally. A PATCH that carries no new time
 *      (removing a platform) re-runs the handoff at the SAME instant, so the
 *      Sheet gets a SECOND row with the identical (post_id, scheduled-for) pair
 *      — and `fetchHandoffSheetStaffRows` collapses duplicates to one winner, so
 *      Ripple cannot even see the second live post.
 *   2. The RESCHEDULE appends the new time and leaves the OLD row untouched:
 *      no marker, blank `post_link`, still reading the old slot. Staff publish
 *      both.
 *
 * 2026-08-14: remapped onto the owner's 17-column staff sheet. `post_id`
 * (N) is now the identity id (his own name), and `scheduled for` is
 * reconstructed from `post_date` (I) + `post_time_et` (J) rather than read
 * from a single UTC cell — see `utcToEtCells` / `etCellsToUtc` in
 * `lib/sheets/handoff-writer.ts`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const db = vi.hoisted(() => ({
  scheduledPost: { findUnique: vi.fn(), updateMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import {
  writeScheduledPostToHandoffSheet,
  fetchHandoffSheetRowKeys,
  fetchHandoffSheetStaffRows,
  handoffSheetRowKey,
  HANDOFF_SHEET_HEADER_ROW,
  utcToEtCells,
  etCellsToUtc,
} from "@/lib/sheets/handoff-writer";
import { getHandoffSheetConfig, HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";

const FULL_ENV = {
  GOOGLE_CLIENT_ID: "client-id",
  GOOGLE_CLIENT_SECRET: "client-secret",
  HANDOFF_SHEET_REFRESH_TOKEN: "refresh-token",
  HANDOFF_SHEET_ID: "sheet-id",
} as const;

const NOW = new Date("2026-08-01T12:00:00.000Z");
/** The slot the post is handed off FOR — unchanged by a platform-only PATCH. */
const SLOT = new Date("2026-08-02T09:00:00.000Z");
/** Where the creator drags it in the reschedule case. */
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

/** A full Ripple-written row, in {@link HANDOFF_SHEET_HEADER_ROW} order. */
function sheetRow(
  over: { postId?: string; scheduledAt?: Date; handedOffAt?: string } = {},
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
    post_link: "",
    notes: "",
    post_id: over.postId ?? "post-1",
    hashtags: "#a #b",
    ripple_status: "",
    handed_off: over.handedOffAt ?? "2026-08-01T10:00:00.000Z",
  };
  return HANDOFF_SHEET_HEADER_ROW.map((name) => values[name] ?? "");
}

interface Recorded {
  append: unknown[][];
  update: { url: string; values: unknown[][] }[];
  reads: string[];
}

let fetchMock: ReturnType<typeof vi.fn>;
let recorded: Recorded;

/**
 * Routes by URL/method rather than by call ORDER, so a test asserting "no
 * append happened" cannot pass merely because the mock ran out of queued
 * responses.
 */
function stubGoogle(rows: string[][]): void {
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
      const body = JSON.parse(String(init?.body)) as { values: unknown[][] };
      recorded.update.push({ url: u, values: body.values });
      return { ok: true, status: 200, json: async () => ({ updatedRange: "Scheduled!P2" }) };
    }
    recorded.reads.push(u);
    // ⛳ RANGE-AWARE SINCE 2026-09-06, AND IT HAS TO BE. The retract/supersede
    // path now RE-READS THE SINGLE ROW it is about to write, and compares the
    // key there, so a delete that shifted the sheet under it cannot make the
    // write land on a stranger's row. A stub that answers every GET with the
    // WHOLE sheet hands that guard the header row, the key does not match, and
    // the writer correctly refuses — which read as a product failure and was
    // the harness lying. Serve the range that was actually asked for.
    const bounded = decodeURIComponent(u).match(/![A-Z]+(\d+):[A-Z]+(\d+)/);
    if (bounded) {
      const from = Number(bounded[1]);
      const to = Number(bounded[2]);
      // Sheet rows are 1-based and `rows[0]` IS row 1 (the header).
      return {
        ok: true,
        status: 200,
        json: async () => ({ values: rows.slice(from - 1, to) }),
      };
    }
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
  db.scheduledPost.findUnique.mockResolvedValue(postRow(SLOT));
  db.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
});

afterEach(() => {
  vi.unstubAllGlobals();
  process.env = { ...ORIGINAL_ENV };
});

function configValue() {
  const config = getHandoffSheetConfig();
  if (!config.configured) throw new Error("expected configured");
  return config.value;
}

/** The (post_id, scheduled-for) pair of every row the writer appended. */
function appendedKeys(): string[] {
  const postIdColumn = HANDOFF_SHEET_HEADER_ROW.indexOf("post_id");
  const postDateColumn = HANDOFF_SHEET_HEADER_ROW.indexOf("post_date");
  const postTimeColumn = HANDOFF_SHEET_HEADER_ROW.indexOf("post_time_et");
  return recorded.append.map((row) => {
    const postId = String(row[postIdColumn]);
    // The date/time cells are ET text, not UTC — route through the same
    // conversion the reader uses.
    const at = etCellsToUtc(String(row[postDateColumn]), String(row[postTimeColumn]));
    if (!at) throw new Error("unparseable ET cells in an appended test row");
    return handoffSheetRowKey(postId, at);
  });
}

describe("D1 — a re-handoff at the SAME time must not append a second row", () => {
  it("appends NOTHING and only re-confirms when the exact row is already there", async () => {
    // The confirmed first handoff: one row, key (post-1, SLOT). Then the
    // creator removes a platform — no new time — and the PATCH re-runs the
    // handoff at the SAME instant.
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], sheetRow()]);

    const result = await writeScheduledPostToHandoffSheet("post-1", NOW);

    expect(result.ok).toBe(true);
    // THE ASSERTION THAT MATTERS: staff must be shown ONE row, not two.
    expect(recorded.append).toHaveLength(0);
    expect(appendedKeys()).toEqual([]);
    // The marker is still corrected, exactly as the recovery sweep does it.
    expect(db.scheduledPost.updateMany).toHaveBeenCalledWith({
      where: { id: "post-1", publishHandoff: "SHEET_PENDING", publishTransport: null },
      data: { publishHandoff: "SHEET_WRITTEN", publishHandoffAt: NOW },
    });
  });

  it("still appends exactly ONE row on a genuine first handoff", async () => {
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW]]);

    const result = await writeScheduledPostToHandoffSheet("post-1", NOW);

    expect(result.ok).toBe(true);
    expect(recorded.append).toHaveLength(1);
    expect(appendedKeys()).toEqual([handoffSheetRowKey("post-1", SLOT)]);
  });

  it("does NOT append when the identity read fails — not-knowing is not absent", async () => {
    // A failed read treated as "no row" is precisely the assumption that
    // publishes the video twice.
    fetchMock.mockImplementation(async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith("https://oauth2.googleapis.com/token")) {
        return { ok: true, status: 200, json: async () => ({ access_token: "ya29.token" }) };
      }
      if (u.includes(":append")) {
        recorded.append.push([]);
        return { ok: true, status: 200, json: async () => ({ updates: {} }) };
      }
      if ((init?.method ?? "GET") === "PUT") {
        recorded.update.push({ url: u, values: [] });
        return { ok: true, status: 200, json: async () => ({}) };
      }
      return { ok: false, status: 503, json: async () => ({ error: { message: "backend error" } }) };
    });

    const result = await writeScheduledPostToHandoffSheet("post-1", NOW);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.kind).toBe("TRANSIENT");
    expect(recorded.append).toHaveLength(0);
    expect(db.scheduledPost.updateMany).not.toHaveBeenCalled();
  });
});

describe("D2 — the superseded row is retracted before the new one is appended", () => {
  it("marks the old row's ripple_status column, then appends the new time", async () => {
    // Row A is at sheet row 2 (row 1 is the header the owner typed once).
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], sheetRow()]);
    db.scheduledPost.findUnique.mockResolvedValue(postRow(NEW_SLOT));

    const result = await writeScheduledPostToHandoffSheet("post-1", NOW);

    expect(result.ok).toBe(true);
    // The new row is appended for the new slot...
    expect(appendedKeys()).toEqual([handoffSheetRowKey("post-1", NEW_SLOT)]);
    // ...and row A carries a Ripple-owned retraction marker so staff do not
    // publish it on the old day. `ripple_status` is column P (index 15).
    expect(recorded.update).toHaveLength(1);
    expect(recorded.update[0]!.url).toContain(encodeURIComponent("Scheduled!O2"));
    expect(String(recorded.update[0]!.values[0]![0])).toMatch(/SUPERSEDED/);
    // ⛔ It must NOT be written into any STAFF column (H/K/L/M) — the
    // write-back reads `post_link` and a staff member owns `notes`/`status`/
    // `sound_url`.
    for (const letter of ["H", "K", "L", "M"]) {
      expect(recorded.update[0]!.url).not.toContain(encodeURIComponent(`Scheduled!${letter}2`));
    }
  });

  it("does NOT append when the retraction write fails — fail closed", async () => {
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], sheetRow()]);
    db.scheduledPost.findUnique.mockResolvedValue(postRow(NEW_SLOT));
    const routed = fetchMock.getMockImplementation() as (
      url: unknown,
      init?: RequestInit,
    ) => Promise<unknown>;
    fetchMock.mockImplementation(async (url: unknown, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "PUT") {
        return { ok: false, status: 500, json: async () => ({ error: { message: "boom" } }) };
      }
      return routed(url, init);
    });

    const result = await writeScheduledPostToHandoffSheet("post-1", NOW);

    expect(result.ok).toBe(false);
    expect(recorded.append).toHaveLength(0);
    expect(db.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("leaves an ALREADY-retracted row alone on a third handoff", async () => {
    const retracted = sheetRow();
    const rippleStatusIdx = HANDOFF_SHEET_HEADER_ROW.indexOf("ripple_status");
    retracted[rippleStatusIdx] = "SUPERSEDED 2026-07-31T00:00:00.000Z";
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], retracted]);
    db.scheduledPost.findUnique.mockResolvedValue(postRow(NEW_SLOT));

    await writeScheduledPostToHandoffSheet("post-1", NOW);

    expect(recorded.update).toHaveLength(0);
    expect(recorded.append).toHaveLength(1);
  });

  it("never retracts a row a STAFF MEMBER has already answered", async () => {
    const published = sheetRow();
    published[HANDOFF_SHEET_HEADER_ROW.indexOf("post_link")] = "https://tiktok.com/x";
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], published]);
    db.scheduledPost.findUnique.mockResolvedValue(postRow(NEW_SLOT));

    await writeScheduledPostToHandoffSheet("post-1", NOW);

    expect(recorded.update).toHaveLength(0);
  });

  it("never retracts ANOTHER post's row", async () => {
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow({ postId: "post-2" }),
      sheetRow({ postId: "post-3", scheduledAt: NEW_SLOT }),
    ]);
    db.scheduledPost.findUnique.mockResolvedValue(postRow(NEW_SLOT));

    await writeScheduledPostToHandoffSheet("post-1", NOW);

    expect(recorded.update).toHaveLength(0);
    expect(recorded.append).toHaveLength(1);
  });
});

describe("D3 — appendScheduledPostRow NEVER THROWS, as its docblock promises", () => {
  it("returns DB_UNAVAILABLE when the post read throws", async () => {
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW]]);
    db.scheduledPost.findUnique.mockRejectedValue(
      new Error("P1001: Can't reach database server"),
    );

    const result = await writeScheduledPostToHandoffSheet("post-1", NOW);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.kind).toBe("DB_UNAVAILABLE");
    expect(result.error).toContain("P1001");
  });

  it("returns DB_UNAVAILABLE when the confirm throws AFTER a successful append", async () => {
    // The exact D3 hole: the Sheet append landed, then the connection dropped.
    // Anything that escapes as an exception misses the ExternalSheetHandoffError
    // branch and produces a 201 with no warning and no operator alert.
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW]]);
    db.scheduledPost.updateMany.mockRejectedValue(
      new Error("P1001: Can't reach database server"),
    );

    const result = await writeScheduledPostToHandoffSheet("post-1", NOW);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.kind).toBe("DB_UNAVAILABLE");
    expect(recorded.append).toHaveLength(1);
  });
});

describe("D4 — the two readers trim identically, so a typed-in space cannot duplicate a row", () => {
  it("trims the identity cells in fetchHandoffSheetRowKeys", async () => {
    const { postDate, postTimeEt } = utcToEtCells(SLOT);
    stubGoogle([]);
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        values: [
          [...HANDOFF_SHEET_HEADER_ROW],
          HANDOFF_SHEET_HEADER_ROW.map((name) => {
            if (name === "post_date") return ` ${postDate} `;
            if (name === "post_time_et") return ` ${postTimeEt} `;
            if (name === "post_id") return " post-1 ";
            return "";
          }),
        ],
      }),
    });

    const keys = await fetchHandoffSheetRowKeys(configValue(), "ya29.token");

    expect(keys.ok).toBe(true);
    if (!keys.ok) throw new Error("unreachable");
    // The key a real post can match — not the one with the spaces still in it.
    expect(keys.value.has(handoffSheetRowKey("post-1", SLOT))).toBe(true);
    expect(keys.value.size).toBe(1);
  });

  it("suppresses the append when only the SPACES differ", async () => {
    const spaced = sheetRow();
    spaced[HANDOFF_SHEET_HEADER_ROW.indexOf("post_id")] = " post-1 ";
    const { postDate, postTimeEt } = utcToEtCells(SLOT);
    spaced[HANDOFF_SHEET_HEADER_ROW.indexOf("post_date")] = ` ${postDate} `;
    spaced[HANDOFF_SHEET_HEADER_ROW.indexOf("post_time_et")] = ` ${postTimeEt} `;
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], spaced]);

    await writeScheduledPostToHandoffSheet("post-1", NOW);

    expect(recorded.append).toHaveLength(0);
  });
});

describe("a sheet row missing the trailing handed_off cell still parses", () => {
  it("reads a SHORT row (Sheets' trailing-empty omission) without shifting a value", async () => {
    stubGoogle([]);
    const full = sheetRow();
    // Sheets omits trailing empty cells — a row whose LAST column (handed_off)
    // was somehow never written comes back one cell short.
    // handed_off is no longer the LAST column (the posting parameters sit
    // behind it), so "the trailing cells were never written" now means the row
    // ends BEFORE handed_off. Derived from the header, never a literal index.
    const short = full.slice(0, HANDOFF_SHEET_HEADER_ROW.indexOf("handed_off"));
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ values: [[...HANDOFF_SHEET_HEADER_ROW], short] }),
    });

    const rows = await fetchHandoffSheetStaffRows(configValue(), "ya29.token");

    expect(rows.ok).toBe(true);
    if (!rows.ok) throw new Error("unreachable");
    const row = rows.value.get(handoffSheetRowKey("post-1", SLOT));
    expect(row).toBeDefined();
    expect(row!.postLink).toBe("");
    expect(row!.handedOffAt).toBe("");
    expect(row!.rowNumber).toBe(2);
  });
});
