/**
 * Tests for lib/planner/creative-phase-picker.ts — the pure option-list
 * builder + optimistic-mutation helpers powering the planner row's
 * creative-phase dropdown.
 *
 * Picker spec:
 *   1. ALL CreativePhase values are present, in PHASE_ORDER.
 *   2. The CURRENT phase is shown disabled with a "Current phase" reason.
 *   3. There is NO transition matrix — every non-current phase is enabled.
 *   4. Keyboard navigation flattens to ENABLED options only and wraps.
 */
import { describe, it, expect } from "vitest";
import {
  applyOptimisticPhase,
  buildPickerOptions,
  flattenEnabledOptions,
  mergeWithPending,
  nextEnabledIndex,
  rollbackPhase,
  toastMessageForError,
} from "@/lib/planner/creative-phase-picker";
import {
  CREATIVE_PHASES,
  type CreativePhase,
} from "@/lib/planner/creative-phase";

describe("buildPickerOptions", () => {
  it("returns all phases in PHASE_ORDER", () => {
    const opts = buildPickerOptions("FILMING");
    expect(opts.map((o) => o.phase)).toEqual([
      "NOT_STARTED",
      "FILMING",
      "EDITING",
      "FEEDBACK",
      "ERROR",
      "POSTED",
    ]);
  });

  it("marks the current phase as current=true, enabled=false", () => {
    for (const current of CREATIVE_PHASES) {
      const opts = buildPickerOptions(current);
      const currentOpt = opts.find((o) => o.phase === current)!;
      expect(currentOpt.current).toBe(true);
      expect(currentOpt.enabled).toBe(false);
      expect(currentOpt.disabledReason).toBe("Current phase");
    }
  });

  it("every non-current phase except EDITING is enabled (no transition matrix)", () => {
    for (const current of CREATIVE_PHASES) {
      const opts = buildPickerOptions(current);
      const nonCurrent = opts.filter(
        (o) => o.phase !== current && o.phase !== "EDITING",
      );
      for (const opt of nonCurrent) {
        expect(opt.enabled).toBe(true);
        expect(opt.disabledReason).toBeUndefined();
      }
    }
  });

  /**
   * EDITING is the editor hold, not a label. Picking it by hand listed the post
   * on /editing as sent to an editor and held it from publishing forever with
   * no clips sent to anyone; the server now 409s the same move, so the option
   * must not be offered.
   */
  it("never offers EDITING as a destination", () => {
    for (const current of CREATIVE_PHASES) {
      const editing = buildPickerOptions(current).find(
        (o) => o.phase === "EDITING",
      )!;
      expect(editing.enabled).toBe(false);
      expect(editing.disabledReason).toBeTruthy();
      expect(flattenEnabledOptions(buildPickerOptions(current))).not.toContain(
        "EDITING",
      );
    }
  });
});

describe("flattenEnabledOptions", () => {
  it("excludes the current phase, keeps the rest in PHASE_ORDER", () => {
    const opts = buildPickerOptions("EDITING");
    expect(flattenEnabledOptions(opts)).toEqual([
      "NOT_STARTED",
      "FILMING",
      "FEEDBACK",
      "ERROR",
      "POSTED",
    ]);
  });
});

describe("nextEnabledIndex (arrow-key wrap)", () => {
  it("ArrowDown from -1 lands on index 0", () => {
    expect(nextEnabledIndex(-1, 1, 4)).toBe(0);
  });
  it("ArrowUp from -1 lands on last index", () => {
    expect(nextEnabledIndex(-1, -1, 4)).toBe(3);
  });
  it("ArrowDown wraps past the end", () => {
    expect(nextEnabledIndex(3, 1, 4)).toBe(0);
  });
  it("ArrowUp wraps before the start", () => {
    expect(nextEnabledIndex(0, -1, 4)).toBe(3);
  });
  it("returns -1 for an empty list", () => {
    expect(nextEnabledIndex(-1, 1, 0)).toBe(-1);
  });
});

describe("applyOptimisticPhase", () => {
  interface TPost {
    readonly id: string;
    readonly creativePhase?: string | null;
  }

  it("returns posts updated with the new phase + previous phase for rollback", () => {
    const posts: TPost[] = [
      { id: "a", creativePhase: "NOT_STARTED" },
      { id: "b", creativePhase: "FILMING" },
    ];
    const result = applyOptimisticPhase(posts, "b", "EDITING");
    expect(result.previousPhase).toBe("FILMING");
    expect(result.posts.find((p) => p.id === "b")!.creativePhase).toBe("EDITING");
    // Other row unchanged.
    expect(result.posts.find((p) => p.id === "a")!.creativePhase).toBe("NOT_STARTED");
  });

  it("no-op when next === current", () => {
    const posts: TPost[] = [{ id: "a", creativePhase: "FILMING" }];
    const result = applyOptimisticPhase(posts, "a", "FILMING");
    expect(result.previousPhase).toBeNull();
  });

  it("no-op when post id is unknown", () => {
    const posts: TPost[] = [{ id: "a", creativePhase: "FILMING" }];
    const result = applyOptimisticPhase(posts, "missing", "EDITING");
    expect(result.previousPhase).toBeNull();
  });

  it("treats missing creativePhase as NOT_STARTED", () => {
    const posts: TPost[] = [{ id: "a", creativePhase: null }];
    const result = applyOptimisticPhase(posts, "a", "FILMING");
    expect(result.previousPhase).toBe("NOT_STARTED");
  });
});

describe("rollbackPhase", () => {
  it("restores the row to the previous phase", () => {
    const posts = [
      { id: "a", creativePhase: "FILMING" },
      { id: "b", creativePhase: "EDITING" },
    ];
    const out = rollbackPhase(posts, "b", "FEEDBACK" as CreativePhase);
    expect(out.find((p) => p.id === "b")!.creativePhase).toBe("FEEDBACK");
  });
});

describe("mergeWithPending", () => {
  it("preserves LOCAL phase for rows with in-flight mutations", () => {
    const incoming = [
      { id: "a", creativePhase: "NOT_STARTED" },
      { id: "b", creativePhase: "NOT_STARTED" },
    ];
    const local = [
      { id: "a", creativePhase: "FILMING" }, // optimistic write
      { id: "b", creativePhase: "NOT_STARTED" },
    ];
    const pending = new Map<string, CreativePhase>([["a", "NOT_STARTED"]]);
    const merged = mergeWithPending(incoming, local, pending);
    expect(merged.find((p) => p.id === "a")!.creativePhase).toBe("FILMING");
    expect(merged.find((p) => p.id === "b")!.creativePhase).toBe("NOT_STARTED");
  });

  it("returns incoming verbatim when no pending mutations", () => {
    const incoming = [{ id: "a", creativePhase: "FILMING" }];
    const merged = mergeWithPending(incoming, [], new Map());
    expect(merged).toEqual(incoming);
    expect(merged).not.toBe(incoming); // new array
  });
});

describe("toastMessageForError", () => {
  it("surfaces a string error verbatim", () => {
    expect(toastMessageForError({ error: "Boom" })).toBe("Boom");
  });
  it("falls back for missing/non-string error", () => {
    expect(toastMessageForError(null)).toBe("Couldn't change phase");
    expect(toastMessageForError({})).toBe("Couldn't change phase");
    expect(toastMessageForError({ error: {} })).toBe("Couldn't change phase");
  });
});
