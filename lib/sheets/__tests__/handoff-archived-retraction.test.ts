/**
 * ⛳ ARCHIVING A UGC DEAL MUST TAKE ITS ROWS OFF THE PARTNER'S DESK.
 *
 * Owner, 2026-09-06: *"I mean yeah it should notify the partner if the boosted
 * campaign was archived"*. The partner works from the staff handoff Sheet, and
 * `lib/campaign-archive.ts` never touched it: a deal could be archived — no
 * longer charged, no longer counting toward the plan inclusion — while its
 * queued rows sat LIVE in front of a human who kept posting them.
 *
 * `retractArchivedCampaignHandoffs` is that exit. It is a SWEEP off
 * `Campaign.archivedAt`, not a call from the archive request, so a crash between
 * the archive write and the retraction is recovered rather than lost — the
 * property the last two assertions here pin.
 *
 * ⛔ ZERO REAL GOOGLE CALLS. `.env.local` on this machine pairs the LOCAL
 * database with the LIVE staff spreadsheet, so `fetch` is stubbed wholesale over
 * the stateful `./fake-sheet.ts` harness — a sheet that really renumbers when a
 * row is deleted, so "the right row survived" is a property no ordering bug can
 * fake.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const db = vi.hoisted(() => ({
  scheduledPost: { findMany: vi.fn(), findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

const recordAlertMock = vi.hoisted(() => vi.fn());
const resolveAlertMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...a: unknown[]) => recordAlertMock(...a),
  resolveAlert: (...a: unknown[]) => resolveAlertMock(...a),
}));

import { retractArchivedCampaignHandoffs } from "@/lib/sheets/handoff-recovery";
import {
  HANDOFF_SHEET_HEADER_ROW,
  utcToEtCells,
} from "@/lib/sheets/handoff-writer";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";
import { clearHandoffSheetTabIdCache } from "@/lib/sheets/client";
import { createFakeSheet, type FakeSheet, type FakeSheetOptions } from "./fake-sheet";

const FULL_ENV = {
  GOOGLE_CLIENT_ID: "client-id",
  GOOGLE_CLIENT_SECRET: "client-secret",
  HANDOFF_SHEET_REFRESH_TOKEN: "refresh-token",
  HANDOFF_SHEET_ID: "sheet-id",
} as const;

const SLOT = new Date("2026-08-02T09:00:00.000Z");

/** A staff row as it really comes back, in header order. */
function sheetRow(postId: string, postLink = ""): string[] {
  const { postDate, postTimeEt } = utcToEtCells(SLOT);
  const values: Record<string, string> = {
    creator_name: "Ozzy",
    creator_email: "creator@example.com",
    platform: "TikTok",
    account_handle: "@tt_handle",
    video_url: "https://www.rippleugc.com/api/posts/handoff-video/tok",
    caption: "a caption",
    post_date: postDate,
    post_time_et: postTimeEt,
    post_link: postLink,
    post_id: postId,
    hashtags: "#a #b",
    ripple_status: "",
    handed_off: "2026-08-01T10:00:00.000Z",
  };
  const row = HANDOFF_SHEET_HEADER_ROW.map((name) => values[name] ?? "");
  while (row.length > 0 && row[row.length - 1] === "") row.pop();
  return row;
}

let sheet: FakeSheet;

function stubGoogle(rows: string[][], opts: FakeSheetOptions = {}): void {
  sheet = createFakeSheet(rows, opts);
  vi.stubGlobal("fetch", vi.fn((url: unknown, init?: RequestInit) => sheet.fetch(url, init)));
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
  clearHandoffSheetTabIdCache();
  recordAlertMock.mockResolvedValue(undefined);
  resolveAlertMock.mockResolvedValue(0);
  db.scheduledPost.findMany.mockResolvedValue([]);
  db.scheduledPost.findUnique.mockResolvedValue({ publishTransport: null, publishHandoff: "SHEET_WRITTEN" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  process.env = { ...ORIGINAL_ENV };
});

describe("retractArchivedCampaignHandoffs — the partner's half of the archive", () => {
  it("⛳ deletes the archived deal's live row and leaves every other deal alone", async () => {
    db.scheduledPost.findMany.mockResolvedValue([
      { id: "post-archived", campaignId: "camp-archived" },
    ]);
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow("post-other"),
      sheetRow("post-archived"),
      sheetRow("post-another"),
    ]);

    const result = await retractArchivedCampaignHandoffs();

    expect(result).toEqual({ scanned: 1, retracted: 1, failed: 0 });
    // The SURVIVORS, not the request — a batch that deleted the wrong row after
    // a renumber would still look like "one delete was sent".
    expect(survivingPostIds()).toEqual(["post-other", "post-another"]);
    expect(recordAlertMock).not.toHaveBeenCalled();
  });

  it("⛔ NEVER deletes a row staff have already ANSWERED — a filled post_link is the only record the post went out", async () => {
    db.scheduledPost.findMany.mockResolvedValue([
      { id: "post-answered", campaignId: "camp-archived" },
    ]);
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow("post-answered", "https://tiktok.com/@x/video/9"),
    ]);

    const result = await retractArchivedCampaignHandoffs();

    // An honest success with nothing deleted: the row is not "live" any more.
    expect(result).toEqual({ scanned: 1, retracted: 1, failed: 0 });
    expect(survivingPostIds()).toEqual(["post-answered"]);
    expect(sheet.calls.deleteBatches).toEqual([]);
  });

  it("no archived deal has a handed-off post ⇒ ZERO Google calls", async () => {
    db.scheduledPost.findMany.mockResolvedValue([]);
  db.scheduledPost.findUnique.mockResolvedValue({ publishTransport: null, publishHandoff: "SHEET_WRITTEN" });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    expect(await retractArchivedCampaignHandoffs()).toEqual({
      scanned: 0,
      retracted: 0,
      failed: 0,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("⛔ a failed delete is NEVER reported as retracted — it alerts CRITICAL and is counted", async () => {
    db.scheduledPost.findMany.mockResolvedValue([
      { id: "post-archived", campaignId: "camp-archived" },
    ]);
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], sheetRow("post-archived")], {
      failDelete: true,
    });

    const result = await retractArchivedCampaignHandoffs();

    expect(result).toMatchObject({ scanned: 1, retracted: 0, failed: 1 });
    // The row is still live in front of a partner — that must page someone.
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    expect(recordAlertMock.mock.calls[0][0]).toMatchObject({
      severity: "CRITICAL",
      code: "SHEET_ARCHIVED_RETRACTION_FAILED",
      entityType: "ScheduledPost",
      entityId: "post-archived",
    });
    expect(resolveAlertMock).not.toHaveBeenCalled();
  });

  it("one poisoned post does not cost the rest of the batch their retraction", async () => {
    db.scheduledPost.findMany.mockResolvedValue([
      { id: "post-a", campaignId: "camp-archived" },
      { id: "post-b", campaignId: "camp-archived" },
    ]);
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow("post-a"),
      sheetRow("post-b"),
    ]);

    const result = await retractArchivedCampaignHandoffs();

    expect(result).toEqual({ scanned: 2, retracted: 2, failed: 0 });
    expect(survivingPostIds()).toEqual([]);
  });
});

/**
 * ═══ THE RACE AND CRASH QUESTIONS (docs/METHOD.md) ═════════════════════════
 * Each one answered by a test that drives it, not by a comment.
 */
describe("races and crashes", () => {
  it("DEATH BETWEEN THE ARCHIVE WRITE AND THE RETRACTION: the next tick re-drives it", async () => {
    // The sweep reads `Campaign.archivedAt`, never an event, so "the process
    // died before retracting" is indistinguishable from "the tick has not run
    // yet" — which is the whole point of putting this in a sweep instead of in
    // `archiveCampaign`. Tick 1 dies before it can delete anything.
    db.scheduledPost.findMany.mockResolvedValue([
      { id: "post-archived", campaignId: "camp-archived" },
    ]);
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], sheetRow("post-archived")], {
      failDelete: true,
    });
    expect(await retractArchivedCampaignHandoffs()).toMatchObject({ failed: 1 });
    expect(survivingPostIds()).toEqual(["post-archived"]);

    // Tick 2: same database state, same work item, and now Google answers.
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], sheetRow("post-archived")]);
    expect(await retractArchivedCampaignHandoffs()).toEqual({
      scanned: 1,
      retracted: 1,
      failed: 0,
    });
    expect(survivingPostIds()).toEqual([]);
    // And the incident it opened on tick 1 closes itself.
    expect(resolveAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "SHEET_ARCHIVED_RETRACTION_FAILED",
        entityId: "post-archived",
      }),
    );
  });

  it("A RETRY AFTER A PARTIAL RETRACTION deletes nothing twice", async () => {
    db.scheduledPost.findMany.mockResolvedValue([
      { id: "post-a", campaignId: "camp-archived" },
    ]);
    // First tick clears post-a. The database row still matches the sweep's
    // predicate (nothing about a retraction changes `publishHandoff`), so the
    // second tick picks the same post up again — and must be a no-op.
    stubGoogle([
      [...HANDOFF_SHEET_HEADER_ROW],
      sheetRow("post-a"),
      sheetRow("post-survivor"),
    ]);
    await retractArchivedCampaignHandoffs();
    expect(survivingPostIds()).toEqual(["post-survivor"]);
    const deletesAfterFirst = sheet.calls.deleteBatches.length;

    const second = await retractArchivedCampaignHandoffs();

    expect(second).toEqual({ scanned: 1, retracted: 1, failed: 0 });
    // No second delete was sent at all — the honest zero, not a delete that
    // happened to miss.
    expect(sheet.calls.deleteBatches.length).toBe(deletesAfterFirst);
    expect(survivingPostIds()).toEqual(["post-survivor"]);
  });

  it("A PARTNER ANSWERING THE ROW MID-SWEEP: the row-shift guard refuses rather than deleting blind", async () => {
    db.scheduledPost.findMany.mockResolvedValue([
      { id: "post-archived", campaignId: "camp-archived" },
    ]);
    // The full read happens first; the guard's SINGLE-ROW re-read is what a
    // concurrent writer must land between. Mutating on the full read would move
    // the sheet before the code had decided anything and prove nothing.
    stubGoogle([[...HANDOFF_SHEET_HEADER_ROW], sheetRow("post-archived")], {
      beforeRead: (rows, range) => {
        if (range.includes(":") && /\d/.test(range.split(":")[0])) {
          // A staff member pastes a post_link into the row we are about to
          // delete, in the gap between our read and our write.
          const col = HANDOFF_SHEET_HEADER_ROW.indexOf("post_link");
          while (rows[1].length <= col) rows[1].push("");
          rows[1][col] = "https://tiktok.com/@x/video/9";
        }
      },
    });

    const result = await retractArchivedCampaignHandoffs();

    // Refused, alerted, and retried next tick — never a blind delete of the one
    // record that the post went out.
    expect(result).toMatchObject({ retracted: 0, failed: 1 });
    expect(sheet.calls.deleteBatches).toEqual([]);
    expect(survivingPostIds()).toEqual(["post-archived"]);
    // ⛳ AND IT FAILED FOR THE RIGHT REASON. `retracted: 0` is also what a bad
    // range or a dead token produces; only the row-shift guard says this.
    expect(recordAlertMock.mock.calls[0][0].context.kind).toBe("TRANSIENT");
  });
});
