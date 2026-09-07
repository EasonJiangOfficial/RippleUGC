/**
 * `lib/editing/jobs-list.ts` — the shared vocabulary behind BOTH editing jobs
 * surfaces. Pure, so every label and every ordering rule is pinned here without
 * a DOM, and the two pages inherit the guarantee rather than each re-testing it.
 *
 * The cases that matter most are the ones about the VIEWER, because a single
 * component serving two audiences is exactly the shape this repo keeps breaking:
 * a predicate written for one caller, later read by two.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, it, expect } from "vitest";
import {
  CREATOR_EDITING_STATES,
  CREATOR_EDITING_STATE_META,
} from "@/components/creator-editing/editing-queue-format";
import {
  DEFAULT_JOB_SORT,
  countNeedsViewer,
  durationLabel,
  jobProgress,
  jobStepLabel,
  showJobProgress,
  jobTint,
  liveStateLine,
  matchesFilter,
  needsViewer,
  sortJobs,
  submittedLabel,
  type EditingJobRow,
} from "@/lib/editing/jobs-list";
import type { CreatorEditingState } from "@/components/creator-editing/editing-queue-format";

const NOW = Date.parse("2026-08-23T12:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(NOW - ms).toISOString();

function job(over: Partial<EditingJobRow> = {}): EditingJobRow {
  return {
    id: "p1",
    state: "AWAITING_EDITOR",
    counterpartName: "Acme",
    counterpartImage: null,
    headline: "A video",
    clipCount: 0,
    refCount: 0,
    submittedAt: ago(DAY),
    editStartedAt: null,
    editorDeliveredAt: null,
    editClaimDueAt: null,
    editDeliveryDueAt: null,
    paused: false,
    href: "/posts/p1",
    ...over,
  };
}

describe("whose turn is it", () => {
  it("is NOT the inverse of the creator's flag", () => {
    // Three states need nobody on the editor's side. Writing `!needsYou` would
    // have parked every finished job at the top of the editor's list under a
    // heading that says it needs them.
    for (const state of ["READY_TO_SEND", "IN_USE", "EDITOR_FINISHED"] as const) {
      expect(needsViewer(state, "EDITOR")).toBe(false);
    }
    expect(needsViewer("READY_TO_SEND", "CREATOR")).toBe(true);
  });

  it("inverts on the one state both sides care about", () => {
    expect(needsViewer("DELIVERED", "CREATOR")).toBe(true);
    expect(needsViewer("DELIVERED", "EDITOR")).toBe(false);
    expect(needsViewer("AWAITING_EDITOR", "CREATOR")).toBe(false);
    expect(needsViewer("AWAITING_EDITOR", "EDITOR")).toBe(true);
  });

  it("counts only the viewer's own rows", () => {
    const rows = [job({ state: "DELIVERED" }), job({ state: "AWAITING_EDITOR" })];
    expect(countNeedsViewer(rows, "CREATOR")).toBe(1);
    expect(countNeedsViewer(rows, "EDITOR")).toBe(1);
  });
});

describe("plain time", () => {
  it("keeps the second unit, because 1d and 1d 23h are a day apart", () => {
    expect(durationLabel(DAY + 12 * HOUR)).toBe("1d 12h");
    expect(durationLabel(DAY)).toBe("1d");
    expect(durationLabel(5 * HOUR + 30 * 60_000)).toBe("5h 30m");
    expect(durationLabel(90_000)).toBe("1m");
    expect(durationLabel(1_000)).toBe("just now");
    expect(durationLabel(-5_000)).toBe("just now");
  });

  it("prints a fixed short date, with no locale drift", () => {
    expect(submittedLabel("2026-08-17T09:00:00.000Z")).toBe("Sent Aug 17");
    expect(submittedLabel(null)).toBeNull();
    expect(submittedLabel("not a date")).toBeNull();
  });
});

describe("the live state line", () => {
  it("names a lateness only when a real deadline column is past", () => {
    const late = liveStateLine(
      job({ state: "AWAITING_EDITOR", editClaimDueAt: ago(DAY + 5 * HOUR) }),
      "CREATOR",
      NOW,
    );
    expect(late).toEqual({ text: "Start overdue 1d 5h", overdue: true });
  });

  it("says a neutral waiting line when the clock column is NULL", () => {
    // Every row predating lib/editor/deadlines.ts carries null. Printing
    // "overdue" there would be a lateness nothing measured.
    const row = job({ state: "AWAITING_EDITOR", editClaimDueAt: null });
    expect(liveStateLine(row, "CREATOR", NOW)).toEqual({
      text: "Waiting for your editor 1d",
      overdue: false,
    });
    expect(liveStateLine(row, "EDITOR", NOW)).toEqual({
      text: "Waiting on you 1d",
      overdue: false,
    });
  });

  it("marks a paused edit without pretending pausing is a state", () => {
    expect(
      liveStateLine(
        job({ state: "EDITOR_WORKING", editStartedAt: ago(DAY + 12 * HOUR), paused: true }),
        "EDITOR",
        NOW,
      ),
    ).toEqual({ text: "Editing for 1d 12h (paused)", overdue: false });
  });

  it("reads the delivered row from both sides of the handshake", () => {
    const row = job({ state: "DELIVERED", editorDeliveredAt: ago(3 * DAY + 9 * HOUR) });
    expect(liveStateLine(row, "CREATOR", NOW)?.text).toBe("Waiting on you 3d 9h");
    expect(liveStateLine(row, "EDITOR", NOW)?.text).toBe("With the creator 3d 9h");
  });

  it("says nothing at all once the job is finished", () => {
    expect(liveStateLine(job({ state: "IN_USE" }), "CREATOR", NOW)).toBeNull();
    expect(liveStateLine(job({ state: "EDITOR_FINISHED" }), "EDITOR", NOW)).toBeNull();
  });
});

describe("filters", () => {
  it("delegates Active and Done to the owner's publish-hold boundary", () => {
    const cases: [CreatorEditingState, boolean][] = [
      ["READY_TO_SEND", true],
      ["AWAITING_EDITOR", true],
      ["EDITOR_WORKING", true],
      ["REVISING", true],
      ["DELIVERED", true],
      ["IN_USE", false],
      ["EDITOR_FINISHED", false],
    ];
    for (const [state, active] of cases) {
      expect(matchesFilter(job({ state }), "ACTIVE", "CREATOR")).toBe(active);
      expect(matchesFilter(job({ state }), "DONE", "CREATOR")).toBe(!active);
      expect(matchesFilter(job({ state }), "ALL", "CREATOR")).toBe(true);
    }
  });

  it("scopes Ready to review to the delivered cut", () => {
    expect(matchesFilter(job({ state: "DELIVERED" }), "REVIEW", "CREATOR")).toBe(true);
    expect(matchesFilter(job({ state: "EDITOR_WORKING" }), "REVIEW", "CREATOR")).toBe(
      false,
    );
  });
});

describe("needs-you-first ordering", () => {
  it("is the default", () => {
    expect(DEFAULT_JOB_SORT).toBe("NEEDS_YOU");
  });

  it("puts overdue-and-yours above yours above everyone else, oldest first", () => {
    const rows = [
      job({ id: "idle", state: "EDITOR_WORKING", submittedAt: ago(10 * DAY) }),
      job({ id: "yours-new", state: "DELIVERED", submittedAt: ago(HOUR) }),
      job({ id: "yours-old", state: "DELIVERED", submittedAt: ago(5 * DAY) }),
    ];
    expect(sortJobs(rows, "NEEDS_YOU", "CREATOR", NOW).map((r) => r.id)).toEqual([
      "yours-old",
      "yours-new",
      "idle",
    ]);
  });

  it("keeps a blown deadline above a job that finished long ago", () => {
    // The regression that produced the five bands: with "not your move" as one
    // band, a delivery 7h overdue sorted BELOW a job finished last month,
    // because the finished one was older.
    const rows = [
      job({ id: "finished", state: "IN_USE", submittedAt: ago(40 * DAY) }),
      job({ id: "in-flight", state: "EDITOR_WORKING", submittedAt: ago(20 * DAY) }),
      job({
        id: "overdue-theirs",
        state: "EDITOR_WORKING",
        submittedAt: ago(HOUR),
        editDeliveryDueAt: ago(7 * HOUR),
      }),
      job({ id: "yours", state: "DELIVERED", submittedAt: ago(2 * DAY) }),
    ];
    expect(sortJobs(rows, "NEEDS_YOU", "CREATOR", NOW).map((r) => r.id)).toEqual([
      "yours",
      "overdue-theirs",
      "in-flight",
      "finished",
    ]);
  });

  it("floats a blown deadline to the very top on the editor's side", () => {
    const rows = [
      job({ id: "ontime", state: "AWAITING_EDITOR", submittedAt: ago(10 * DAY) }),
      job({
        id: "overdue",
        state: "AWAITING_EDITOR",
        submittedAt: ago(HOUR),
        editClaimDueAt: ago(HOUR),
      }),
    ];
    expect(sortJobs(rows, "NEEDS_YOU", "EDITOR", NOW).map((r) => r.id)).toEqual([
      "overdue",
      "ontime",
    ]);
  });

  it("re-orders for the OTHER viewer from the same array", () => {
    // The single-component guarantee, stated as a test: one list, two answers.
    const rows = [
      job({ id: "editors-move", state: "AWAITING_EDITOR", submittedAt: ago(DAY) }),
      job({ id: "creators-move", state: "DELIVERED", submittedAt: ago(DAY) }),
    ];
    expect(sortJobs(rows, "NEEDS_YOU", "CREATOR", NOW)[0].id).toBe("creators-move");
    expect(sortJobs(rows, "NEEDS_YOU", "EDITOR", NOW)[0].id).toBe("editors-move");
  });

  it("does not mutate the array it was given", () => {
    const rows = [job({ id: "a" }), job({ id: "b", state: "DELIVERED" })];
    sortJobs(rows, "NEEDS_YOU", "CREATOR", NOW);
    expect(rows.map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("sorts by date when asked, in both directions", () => {
    const rows = [
      job({ id: "old", submittedAt: ago(5 * DAY) }),
      job({ id: "new", submittedAt: ago(HOUR) }),
    ];
    expect(sortJobs(rows, "NEWEST", "CREATOR", NOW).map((r) => r.id)).toEqual([
      "new",
      "old",
    ]);
    expect(sortJobs(rows, "OLDEST", "CREATOR", NOW).map((r) => r.id)).toEqual([
      "old",
      "new",
    ]);
  });
});

describe("tint and progress", () => {
  it("never tints a finished job, and always tints an overdue one", () => {
    expect(jobTint(job({ state: "IN_USE" }), "CREATOR", NOW)).toBe("none");
    expect(
      jobTint(
        job({ state: "AWAITING_EDITOR", editClaimDueAt: ago(HOUR) }),
        "EDITOR",
        NOW,
      ),
    ).toBe("active");
  });

  it("tints the row only for the person who has to act on it", () => {
    const row = job({ state: "DELIVERED", editorDeliveredAt: ago(HOUR) });
    // ⚠️ WAS `"review"`, A GREEN RAIL, UNTIL 2026-09-01. The creator's
    // DELIVERED badge moved to amber that day and the green rail under it made
    // the row say "settled" in the signal a reader takes in FIRST. There is no
    // green tint any more; see the JobTint doc in lib/editing/jobs-list.ts.
    expect(jobTint(row, "CREATOR", NOW)).toBe("active");
    expect(jobTint(row, "EDITOR", NOW)).toBe("none");
  });

  /**
   * THE RAIL FOLLOWS THE BADGE, AND NOTHING MAY SEPARATE THEM AGAIN.
   *
   * This is the drift the repo keeps rediscovering: two modules decide one
   * row's appearance — `CREATOR_EDITING_STATE_META` picks the word and its
   * hue, `jobTint` picks the rail — and a change to either alone desynced
   * them. So the rule is asserted across both rather than inside one.
   *
   * The rule: amber badge ⇒ tinted row; green badge ⇒ no tint, because a
   * settled row needs no rail at all and green is now reserved for settled.
   */
  it("pins every creator badge hue to the rail under it", () => {
    for (const state of CREATOR_EDITING_STATES) {
      const tone = CREATOR_EDITING_STATE_META[state].tone;
      const tint = jobTint(job({ state }), "CREATOR", NOW);
      if (tone.includes("--color-warning")) {
        expect.soft(`${state}:${tint}`).toBe(`${state}:active`);
      }
      if (tone.includes("--color-success")) {
        expect.soft(`${state}:${tint}`).toBe(`${state}:none`);
      }
    }
  });

  it("leaves no green token in the tint table the component draws from", () => {
    // `JobTint` no longer HAS a green member, so this catches the other half:
    // somebody quietly repainting the surviving `active` row/rail green.
    const src = readFileSync(
      join(process.cwd(), "components/editing/EditingJobsList.tsx"),
      "utf8",
    );
    const table = src.slice(
      src.indexOf("const TINT: Record<JobTint"),
      src.indexOf("const CHIP_BASE"),
    );
    expect(table).toContain("--color-warning");
    expect(table).not.toContain("--color-success");
  });

  it("walks the four real steps of one round trip", () => {
    expect(jobProgress("READY_TO_SEND")).toBe(0);
    expect(jobProgress("AWAITING_EDITOR")).toBe(1);
    // A revision sends it back to the editor, so the bar goes back with it.
    expect(jobProgress("REVISING")).toBe(1);
    expect(jobProgress("EDITOR_WORKING")).toBe(2);
    expect(jobProgress("DELIVERED")).toBe(3);
    expect(jobProgress("IN_USE")).toBe(4);
    expect(jobProgress("EDITOR_FINISHED")).toBe(4);
  });

  /**
   * Owner, 2026-08-24: *"what does 4/4 done mean"*. It meant the badge, said
   * again as a number, next to a line of clip counts it looked like it should
   * agree with. A finished job gets no progress element at all now, and the
   * live ones name the step instead of counting.
   */
  it("shows no progress once the round trip is over", () => {
    expect(showJobProgress("IN_USE")).toBe(false);
    expect(showJobProgress("EDITOR_FINISHED")).toBe(false);
    expect(showJobProgress("READY_TO_SEND")).toBe(true);
    expect(showJobProgress("AWAITING_EDITOR")).toBe(true);
    expect(showJobProgress("EDITOR_WORKING")).toBe(true);
    expect(showJobProgress("REVISING")).toBe(true);
    expect(showJobProgress("DELIVERED")).toBe(true);
  });

  it("names the step the job is AT, never the one after it", () => {
    expect(jobStepLabel("AWAITING_EDITOR")).toBe("Step 1 of 4: Sent");
    expect(jobStepLabel("REVISING")).toBe("Step 1 of 4: Sent");
    expect(jobStepLabel("EDITOR_WORKING")).toBe("Step 2 of 4: Editing");
    expect(jobStepLabel("DELIVERED")).toBe("Step 3 of 4: Delivered");
    expect(jobStepLabel("IN_USE")).toBe("Step 4 of 4: Accepted");
    expect(jobStepLabel("READY_TO_SEND")).toBe(
      "Not started. Step 1 of 4 is Sent",
    );
  });
});
