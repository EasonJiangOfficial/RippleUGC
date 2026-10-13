/**
 * listRemovableRows — ⛔ THE LINE THE AGENT MAY NOT CROSS.
 *
 * This is the whole safety surface of "get rid of some". Everything the removal
 * card can ever offer comes out of this one query, so every rule that keeps the
 * agent away from a creator's work lives here and is pinned here:
 *
 *   1. ⛳ DELETE NEVER DESTROYS FOOTAGE. Empty rows (videoId null) may be
 *      removed. Rows with a reference may be detached even if they have
 *      footage. Rows with footage and no reference are not listed.
 *   2. PUBLISHED / PARTIALLY_PUBLISHED / PUBLISHING never appear. The delete
 *      door already refuses them — offering them anyway would be a promise the
 *      door breaks.
 *   3. PAST EMPTY ROWS STILL SHOW ON THE PLANNER, so they stay listed.
 *   4. A ROW OUT AT AN EDITOR IS SOMEBODY ELSE'S WORK IN FLIGHT, and the
 *      predicate that says so is IMPORTED from lib/posts/editor-hold.ts rather
 *      than restated — which this file proves by feeding it the real shapes.
 *   5. ANOTHER USER'S ROWS ARE NOT REACHABLE, ever.
 *   6. NO ROW ID IS EVER PRINTED FOR THE MODEL. It gets a position and a date.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const findManyMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { scheduledPost: { findMany: findManyMock } },
}));

import {
  listRemovableRows,
  formatPlannerRowBlock,
  formatPlannerRowsNote,
  hasStagedFootage,
  REMOVABLE_POST_STATUSES,
} from "@/lib/inspiration/ask-planner-rows";
import { MAX_ASK_PROPOSAL_ROWS } from "@/lib/inspiration/ask-proposal";
import { editorHoldReason } from "@/lib/posts/editor-hold";

const NOW = new Date("2026-08-22T12:00:00.000Z");

function row(over: Record<string, unknown> = {}) {
  return {
    id: "p1",
    scheduledAt: new Date("2026-08-25T09:00:00.000Z"),
    description: "film the phrasly hook",
    referenceVideoId: null,
    campaignId: null,
    campaignName: null,
    creativePhase: "NOT_STARTED",
    videoId: null,
    editedVideoId: null,
    // The real query selects this; the mapping reads it WITHOUT a fallback on
    // purpose, so dropping the select from the query reddens these tests
    // instead of silently zeroing the staged-clip count and weakening the
    // delete guard that depends on it.
    _count: { editAssets: 0 },
    ...over,
  };
}

/** The `where` clause the one query was built with. */
function whereClause(): Record<string, any> {
  return findManyMock.mock.calls.at(-1)![0].where;
}

beforeEach(() => {
  findManyMock.mockReset().mockResolvedValue([]);
});

describe("the query itself — rules the database enforces", () => {
  it("⛳ lists empty rows OR rows with a reference, never footage-only rows", async () => {
    await listRemovableRows("u1", MAX_ASK_PROPOSAL_ROWS, NOW);
    expect(whereClause().OR).toEqual([
      { videoId: null },
      { referenceVideoId: { not: null } },
    ]);
    expect(whereClause().videoId).toBeUndefined();
  });

  it("admits ONLY SCHEDULED and PENDING_APPROVAL", async () => {
    await listRemovableRows("u1", MAX_ASK_PROPOSAL_ROWS, NOW);
    expect(whereClause().status).toEqual({
      in: ["SCHEDULED", "PENDING_APPROVAL"],
    });
    // Named so the assertion above and the module agree by construction.
    expect([...REMOVABLE_POST_STATUSES]).toEqual([
      "SCHEDULED",
      "PENDING_APPROVAL",
    ]);
    for (const live of ["PUBLISHING", "PUBLISHED", "PARTIALLY_PUBLISHED"]) {
      expect(whereClause().status.in).not.toContain(live);
    }
  });

  it("does NOT require scheduledAt in the future — today's passed empty slots still show", async () => {
    await listRemovableRows("u1", MAX_ASK_PROPOSAL_ROWS, NOW);
    expect(whereClause().scheduledAt).toBeUndefined();
  });

  it("scopes to a named UGC Deal when campaignIds are passed", async () => {
    await listRemovableRows("u1", MAX_ASK_PROPOSAL_ROWS, NOW, ["camp-phrasly"]);
    expect(whereClause().campaignId).toEqual({ in: ["camp-phrasly"] });
  });

  it("does not filter by deal when campaignIds are omitted", async () => {
    await listRemovableRows("u1", MAX_ASK_PROPOSAL_ROWS, NOW);
    expect(whereClause().campaignId).toBeUndefined();
  });

  it("scopes to the asker, so another creator's rows are unreachable", async () => {
    await listRemovableRows("u1", MAX_ASK_PROPOSAL_ROWS, NOW);
    expect(whereClause().userId).toBe("u1");
  });

  it("asks for the soonest rows first", async () => {
    await listRemovableRows("u1", MAX_ASK_PROPOSAL_ROWS, NOW);
    expect(findManyMock.mock.calls.at(-1)![0].orderBy).toEqual({
      scheduledAt: "asc",
    });
  });
});

describe("the editor hold — rule 4, on the removal path", () => {
  it("⛔ drops a row that is OUT AT AN EDITOR", async () => {
    // Held = a named job clock (2026-10-13), never the Editing column alone.
    const held = row({ id: "held", creativePhase: "EDITING", editClaimDueAt: new Date("2099-01-01T00:00:00Z") });
    // The imported predicate agrees this row is held — the test is not carrying
    // its own copy of the rule.
    expect(editorHoldReason(held)).not.toBeNull();
    findManyMock.mockResolvedValue([held, row({ id: "free" })]);
    const rows = await listRemovableRows("u1", MAX_ASK_PROPOSAL_ROWS, NOW);
    expect(rows.map((r) => r.id)).toEqual(["free"]);
  });

  it("keeps a row the creator only dragged into Editing (no job)", async () => {
    const label = row({ id: "label", creativePhase: "EDITING" });
    expect(editorHoldReason(label)).toBeNull();
    findManyMock.mockResolvedValue([label]);
    const rows = await listRemovableRows("u1", MAX_ASK_PROPOSAL_ROWS, NOW);
    expect(rows.map((r) => r.id)).toEqual(["label"]);
  });

  it("⛔ drops a row with an UNACCEPTED editor cut waiting on it", async () => {
    const held = row({ id: "held", editedVideoId: "edit-1" });
    expect(editorHoldReason(held)).not.toBeNull();
    findManyMock.mockResolvedValue([held, row({ id: "free" })]);
    const rows = await listRemovableRows("u1", MAX_ASK_PROPOSAL_ROWS, NOW);
    expect(rows.map((r) => r.id)).toEqual(["free"]);
  });

  it("keeps an ordinary unfilmed row", async () => {
    findManyMock.mockResolvedValue([row({ id: "free" })]);
    expect(
      (await listRemovableRows("u1", MAX_ASK_PROPOSAL_ROWS, NOW)).map(
        (r) => r.id,
      ),
    ).toEqual(["free"]);
  });

  it("keeps a row with footage IF it has a reference (detach-only)", async () => {
    findManyMock.mockResolvedValue([
      row({ id: "filmed-ref", videoId: "vid-1", referenceVideoId: "trend-1" }),
    ]);
    const rows = await listRemovableRows("u1", MAX_ASK_PROPOSAL_ROWS, NOW);
    expect(rows.map((r) => r.id)).toEqual(["filmed-ref"]);
  });
});

describe("the cap", () => {
  it("returns at most MAX_ASK_PROPOSAL_ROWS even when the database has more", async () => {
    findManyMock.mockResolvedValue(
      Array.from({ length: MAX_ASK_PROPOSAL_ROWS * 2 }, (_, i) =>
        row({ id: `p${i}` }),
      ),
    );
    const rows = await listRemovableRows("u1", MAX_ASK_PROPOSAL_ROWS, NOW);
    expect(rows).toHaveLength(MAX_ASK_PROPOSAL_ROWS);
  });

  it("over-fetches so held rows do not silently eat the whole allowance", async () => {
    await listRemovableRows("u1", 5, NOW);
    expect(findManyMock.mock.calls.at(-1)![0].take).toBeGreaterThan(5);
  });
});

describe("what the model is shown", () => {
  it("⛔ prints a POSITION and a date, never a row id", () => {
    const block = formatPlannerRowBlock(
      {
        scheduledAt: new Date("2026-08-25T09:00:00.000Z"),
        description: "film the phrasly hook",
        referenceVideoId: "trend-9",
      },
      3,
    );
    expect(block).toContain("[Planner row 3]");
    expect(block).toContain("2026-08-25T09:00:00.000Z");
    expect(block).toContain("reference video attached");
    expect(block).not.toContain("p1");
    expect(block).not.toContain("trend-9");
  });

  it("says so plainly when a row has no reference and no caption", () => {
    const block = formatPlannerRowBlock(
      {
        scheduledAt: new Date("2026-08-25T09:00:00.000Z"),
        description: "   ",
        referenceVideoId: null,
      },
      1,
    );
    expect(block).toContain("no caption yet");
    expect(block).toContain("no reference video");
  });

  it("still names the unplan tool when the list is empty, so the model cannot claim add-only", () => {
    const note = formatPlannerRowsNote([]);
    expect(note).toContain("unplan_planner_rows");
    expect(note).toMatch(/only propose new rows/i);
    expect(note).toMatch(/no matching rows/i);
  });

  it("tells the model add is not the only planner write, and names the confirm card", () => {
    const note = formatPlannerRowsNote([row() as never]);
    expect(note).toContain("[Planner row 1]");
    expect(note).toContain("unplan_planner_rows");
    expect(note).toMatch(/Confirm/);
    expect(note).toMatch(/Add is not the only planner write/);
  });

  it("prints the UGC Deal name, never a campaign id", () => {
    const block = formatPlannerRowBlock(
      {
        scheduledAt: new Date("2026-08-25T09:00:00.000Z"),
        description: "hook",
        referenceVideoId: "trend-9",
        campaignName: "Phrasly",
        videoId: null,
      },
      1,
    );
    expect(block).toContain("UGC Deal: Phrasly");
    expect(block).not.toContain("camp-");
  });
});

// ─── staged clips are footage ─────────────────────────────────────────────────
//
// A row can carry up to MAX_EDIT_ASSET_TOTAL_BYTES of creator clips with
// `videoId` still null: ClipsHandoffPanel uploads PostEditAsset rows and only
// sets `videoId` at hand-off. Four places asked "is this row empty?" and all
// four tested `videoId` alone, so the agent offered a clip-bearing row as
// "empty (no footage)" and Confirm cascade-deleted the clips.

describe("hasStagedFootage — the one definition of footage", () => {
  it("counts an attached video", () => {
    expect(hasStagedFootage({ videoId: "vid-1", editAssetCount: 0 })).toBe(true);
  });

  it("counts staged clips even when videoId is null", () => {
    expect(hasStagedFootage({ videoId: null, editAssetCount: 6 })).toBe(true);
  });

  it("is false only when there is neither", () => {
    expect(hasStagedFootage({ videoId: null, editAssetCount: 0 })).toBe(false);
  });
});

describe("the prompt block never calls a clip-bearing row empty", () => {
  it("says 'has footage' for a row with staged clips and no video", () => {
    const block = formatPlannerRowBlock(
      {
        scheduledAt: new Date("2026-08-25T09:00:00.000Z"),
        description: "six clips staged, never handed off",
        referenceVideoId: null,
        videoId: null,
        editAssetCount: 6,
      },
      1,
    );
    expect(block).toContain("has footage");
    expect(block).not.toContain("empty (no footage)");
  });

  it("still says empty for a genuinely empty row", () => {
    const block = formatPlannerRowBlock(
      {
        scheduledAt: new Date("2026-08-25T09:00:00.000Z"),
        description: "nothing on this one",
        referenceVideoId: null,
        videoId: null,
        editAssetCount: 0,
      },
      1,
    );
    expect(block).toContain("empty (no footage)");
  });
});

describe("listRemovableRows carries the staged-clip count", () => {
  it("maps _count.editAssets onto the row so callers can judge", async () => {
    findManyMock.mockResolvedValue([row({ _count: { editAssets: 3 } })]);
    const rows = await listRemovableRows("u1", 10, NOW);
    expect(rows[0].editAssetCount).toBe(3);
    expect(hasStagedFootage(rows[0])).toBe(true);
  });
});

// ─── re-reading specific rows, not another top-N ──────────────────────────────
//
// The post-LLM re-check asks "are THESE rows still removable?". It used to ask
// by taking a second top-N with no campaign scope, which is a DIFFERENT set
// from the scoped, limited list the model was shown — so a legitimately picked
// row could be missing from the answer, and the caller drops any pick it cannot
// find. The creator's "clear the empty rows on this deal" then silently did
// nothing, with no error.

describe("listRemovableRows — re-reading by id", () => {
  it("narrows the query to the ids it was given", async () => {
    findManyMock.mockResolvedValue([row({ id: "p2" })]);

    await listRemovableRows("u1", 2, NOW, undefined, ["p2", "p7"]);

    expect(whereClause().id).toEqual({ in: ["p2", "p7"] });
  });

  it("adds no id filter when none are given, so existing callers are unchanged", async () => {
    await listRemovableRows("u1", 10, NOW);
    expect(whereClause().id).toBeUndefined();
  });

  it("still applies the campaign scope alongside ids", async () => {
    await listRemovableRows("u1", 5, NOW, ["camp-1"], ["p3"]);
    const w = whereClause();
    expect(w.id).toEqual({ in: ["p3"] });
    expect(w.campaignId).toEqual({ in: ["camp-1"] });
  });

  // The staleness guard must survive: these rows are still READ FRESH, so a
  // row that gained footage since the model saw it is still caught.
  it("returns the fresh database state for those ids, not the caller's copy", async () => {
    findManyMock.mockResolvedValue([
      row({ id: "p2", videoId: "vid-now-filmed" }),
    ]);

    const rows = await listRemovableRows("u1", 1, NOW, undefined, ["p2"]);

    expect(rows[0].videoId).toBe("vid-now-filmed");
    expect(hasStagedFootage(rows[0])).toBe(true);
  });
});
