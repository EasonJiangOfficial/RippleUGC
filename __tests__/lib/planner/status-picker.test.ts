/**
 * Tests for the Notion-style status picker option builder.
 *
 * The picker UI is intentionally dumb — it renders whatever
 * `buildPickerOptions(current)` returns. These tests assert the rules the
 * picker spec calls out:
 *
 *   1. ALL 8 PostStatus values are present in the result. The picker never
 *      hides a status, it only disables non-permitted ones.
 *   2. The CURRENT status is shown disabled with a "current" reason.
 *   3. PUBLISHING / PUBLISHED / PARTIALLY_PUBLISHED are ALWAYS disabled
 *      (worker-controlled, regardless of `current`).
 *   4. The user-transition matrix from lib/posts/status-transitions.ts is
 *      the source of truth for which options are enabled.
 *   5. REJECTED is disabled at the picker level (API doesn't accept it via
 *      the generic PATCH route — use the dedicated /reject endpoint).
 *   6. Group order matches the spec: To-do, In progress, Complete,
 *      Failed/cancelled.
 *   7. Keyboard navigation flattens to ENABLED options only and wraps.
 */
import { describe, it, expect } from "vitest";
import {
  applyOptimisticStatus,
  buildPickerOptions,
  disabledReasonFor,
  flattenEnabledOptions,
  mergeWithPending,
  needsFullEditFlow,
  nextEnabledIndex,
  rollbackStatus,
  STATUS_GROUPS,
  toastMessageForError,
} from "@/lib/planner/status-picker";
import {
  POST_STATUSES,
  type PostStatus,
} from "@/lib/posts/status-transitions";

// ─── Shared helpers ────────────────────────────────────────────────────────

function allOptions(current: PostStatus) {
  return buildPickerOptions(current).flatMap((g) => g.options);
}

function enabledStatuses(current: PostStatus): PostStatus[] {
  return allOptions(current)
    .filter((o) => o.enabled)
    .map((o) => o.status);
}

function findOption(current: PostStatus, target: PostStatus) {
  const opt = allOptions(current).find((o) => o.status === target);
  if (!opt) throw new Error(`no option for ${target} from ${current}`);
  return opt;
}

// ─── Group structure ───────────────────────────────────────────────────────

describe("buildPickerOptions — group structure", () => {
  it("renders all 8 PostStatus values exactly once", () => {
    const opts = allOptions("SCHEDULED").map((o) => o.status).sort();
    const allSorted = [...POST_STATUSES].sort();
    expect(opts).toEqual(allSorted);
  });

  it("renders the spec-defined group order", () => {
    const groups = buildPickerOptions("SCHEDULED");
    expect(groups.map((g) => g.id)).toEqual([
      "todo",
      "in-progress",
      "complete",
      "failed",
    ]);
  });

  it("STATUS_GROUPS membership is exhaustive (no PostStatus is orphaned)", () => {
    const seen = new Set<PostStatus>();
    for (const g of STATUS_GROUPS) {
      for (const s of g.statuses) seen.add(s);
    }
    expect([...seen].sort()).toEqual([...POST_STATUSES].sort());
  });

  it("STATUS_GROUPS membership is non-overlapping (every status in one group)", () => {
    const counts = new Map<PostStatus, number>();
    for (const g of STATUS_GROUPS) {
      for (const s of g.statuses) {
        counts.set(s, (counts.get(s) ?? 0) + 1);
      }
    }
    for (const [, n] of counts) expect(n).toBe(1);
  });
});

// ─── Current status ────────────────────────────────────────────────────────

describe("buildPickerOptions — current status flag", () => {
  it("marks the current status as `current: true` and disables it", () => {
    const opt = findOption("SCHEDULED", "SCHEDULED");
    expect(opt.current).toBe(true);
    expect(opt.enabled).toBe(false);
    expect(opt.disabledReason).toBe("Current status");
  });

  it("only one option is flagged current per build", () => {
    const opts = allOptions("PENDING_APPROVAL");
    expect(opts.filter((o) => o.current)).toHaveLength(1);
  });
});

// ─── Worker-controlled statuses ────────────────────────────────────────────

describe("buildPickerOptions — worker-controlled statuses", () => {
  it.each<PostStatus>(["PUBLISHING", "PUBLISHED", "PARTIALLY_PUBLISHED"])(
    "%s is ALWAYS disabled with a worker-controlled tooltip",
    (status) => {
      // Probe from several distinct source states.
      for (const from of ["SCHEDULED", "PENDING_APPROVAL", "FAILED"] as const) {
        const opt = findOption(from, status);
        expect(opt.enabled).toBe(false);
        expect(opt.disabledReason).toBeTruthy();
      }
    },
  );

  it("PUBLISHING tooltip says 'Worker-controlled'", () => {
    const opt = findOption("SCHEDULED", "PUBLISHING");
    expect(opt.disabledReason).toMatch(/worker/i);
  });

  it("PUBLISHED tooltip mentions 'Final'", () => {
    const opt = findOption("SCHEDULED", "PUBLISHED");
    expect(opt.disabledReason).toMatch(/final/i);
  });
});

// ─── REJECTED is API-blocked ───────────────────────────────────────────────

describe("buildPickerOptions — REJECTED is API-blocked", () => {
  it("REJECTED is disabled even from PENDING_APPROVAL (matrix permits, API doesn't)", () => {
    // The user matrix DOES permit PENDING_APPROVAL → REJECTED, but the
    // planner's generic PATCH /api/posts/[id] route doesn't accept REJECTED
    // at the zod schema layer. The picker must therefore disable it.
    const opt = findOption("PENDING_APPROVAL", "REJECTED");
    expect(opt.enabled).toBe(false);
    expect(opt.disabledReason).toBeTruthy();
    // Tooltip should point at the dedicated reject flow.
    expect(opt.disabledReason).toMatch(/reject/i);
  });

  it("REJECTED is disabled from SCHEDULED (matrix-blocked AND API-blocked)", () => {
    const opt = findOption("SCHEDULED", "REJECTED");
    expect(opt.enabled).toBe(false);
  });
});

// ─── User matrix transitions ───────────────────────────────────────────────

describe("buildPickerOptions — matrix-driven enablement", () => {
  it("from PENDING_APPROVAL only CANCELLED is enabled (SCHEDULED goes via /approve)", () => {
    expect(enabledStatuses("PENDING_APPROVAL")).toEqual(["CANCELLED"]);
  });

  it("from SCHEDULED → PENDING_APPROVAL and CANCELLED are enabled", () => {
    expect(enabledStatuses("SCHEDULED").sort()).toEqual(
      ["CANCELLED", "PENDING_APPROVAL"].sort(),
    );
  });

  it("from FAILED only CANCELLED is enabled (SCHEDULED needs scheduledAt via slideout)", () => {
    expect(enabledStatuses("FAILED")).toEqual(["CANCELLED"]);
  });

  it("from REJECTED only PENDING_APPROVAL is enabled (SCHEDULED goes via slideout)", () => {
    expect(enabledStatuses("REJECTED")).toEqual(["PENDING_APPROVAL"]);
  });

  it("from PUBLISHED → no options are enabled (terminal)", () => {
    expect(enabledStatuses("PUBLISHED")).toEqual([]);
  });

  it("from PUBLISHING → no options are enabled (worker owns it)", () => {
    expect(enabledStatuses("PUBLISHING")).toEqual([]);
  });

  it("from CANCELLED → no options are enabled (terminal)", () => {
    expect(enabledStatuses("CANCELLED")).toEqual([]);
  });

  it("from PARTIALLY_PUBLISHED → no options are enabled (user must retry-target)", () => {
    expect(enabledStatuses("PARTIALLY_PUBLISHED")).toEqual([]);
  });
});

// ─── disabledReasonFor messaging ───────────────────────────────────────────

describe("disabledReasonFor", () => {
  it("returns 'Current status' when status === current", () => {
    const reason = disabledReasonFor(
      "SCHEDULED",
      "SCHEDULED",
      new Set(["PENDING_APPROVAL"]),
    );
    expect(reason).toBe("Current status");
  });

  it("returns the matrix-blocked copy when the source state forbids the move", () => {
    // From SCHEDULED, FAILED is matrix-blocked (only worker writes FAILED).
    // It's also API_BLOCKED so we get the worker-controlled reason.
    const reason = disabledReasonFor(
      "FAILED",
      "SCHEDULED",
      new Set(["PENDING_APPROVAL", "CANCELLED"]),
    );
    expect(reason).toBeTruthy();
  });

  it("returns undefined for a permitted, non-current, non-blocked status", () => {
    // From SCHEDULED, PENDING_APPROVAL is permitted by the matrix.
    const reason = disabledReasonFor(
      "PENDING_APPROVAL",
      "SCHEDULED",
      new Set(["PENDING_APPROVAL", "CANCELLED"]),
    );
    expect(reason).toBeUndefined();
  });
});

// ─── Keyboard navigation helpers ───────────────────────────────────────────

describe("flattenEnabledOptions", () => {
  it("returns ENABLED statuses in spec group order (To-do -> Failed)", () => {
    const flat = flattenEnabledOptions(buildPickerOptions("SCHEDULED"));
    expect(flat).toEqual(["PENDING_APPROVAL", "CANCELLED"]);
  });

  it("returns empty when no options are enabled", () => {
    expect(flattenEnabledOptions(buildPickerOptions("PUBLISHED"))).toEqual(
      [],
    );
  });
});

describe("nextEnabledIndex", () => {
  it("returns 0 when current === -1 and delta === +1 (initial ArrowDown)", () => {
    expect(nextEnabledIndex(-1, 1, 3)).toBe(0);
  });

  it("returns total-1 when current === -1 and delta === -1 (initial ArrowUp)", () => {
    expect(nextEnabledIndex(-1, -1, 3)).toBe(2);
  });

  it("wraps forward from the last to the first index", () => {
    expect(nextEnabledIndex(2, 1, 3)).toBe(0);
  });

  it("wraps backward from the first to the last index", () => {
    expect(nextEnabledIndex(0, -1, 3)).toBe(2);
  });

  it("returns -1 when the option list is empty", () => {
    expect(nextEnabledIndex(0, 1, 0)).toBe(-1);
    expect(nextEnabledIndex(-1, -1, 0)).toBe(-1);
  });
});


// ─── PATCH_INSUFFICIENT (codex-review-2) ───────────────────────────────────

describe("needsFullEditFlow — PATCH-insufficient transitions", () => {
  it.each<[PostStatus, PostStatus]>([
    ["PENDING_APPROVAL", "SCHEDULED"],
    ["REJECTED", "SCHEDULED"],
    ["FAILED", "SCHEDULED"],
  ])(
    "%s -> %s needs the full edit flow (slideout / approve / reschedule)",
    (from, to) => {
      expect(needsFullEditFlow(from, to)).toBe(true);
    },
  );

  it("SCHEDULED -> PENDING_APPROVAL is a pure status flip", () => {
    expect(needsFullEditFlow("SCHEDULED", "PENDING_APPROVAL")).toBe(false);
  });

  it("PENDING_APPROVAL -> CANCELLED is a pure status flip", () => {
    expect(needsFullEditFlow("PENDING_APPROVAL", "CANCELLED")).toBe(false);
  });

  it("FAILED -> CANCELLED is a pure status flip", () => {
    expect(needsFullEditFlow("FAILED", "CANCELLED")).toBe(false);
  });

  it("REJECTED -> PENDING_APPROVAL is a pure status flip", () => {
    expect(needsFullEditFlow("REJECTED", "PENDING_APPROVAL")).toBe(false);
  });
});

describe("buildPickerOptions — PATCH-insufficient transitions are disabled", () => {
  it.each<PostStatus>(["PENDING_APPROVAL", "REJECTED", "FAILED"])(
    "from %s the SCHEDULED option is disabled with an 'open the post' tooltip",
    (from) => {
      const opts = buildPickerOptions(from).flatMap((g) => g.options);
      const opt = opts.find((o) => o.status === "SCHEDULED");
      expect(opt).toBeDefined();
      expect(opt!.enabled).toBe(false);
      expect(opt!.disabledReason).toMatch(/open|schedule|approve/i);
    },
  );
});


// ─── Optimistic-mutation reducer (extracted helpers) ───────────────────────

interface SimplePost {
  readonly id: string;
  readonly status: string;
}

const seedPosts: SimplePost[] = [
  { id: "p1", status: "SCHEDULED" },
  { id: "p2", status: "PENDING_APPROVAL" },
];

describe("applyOptimisticStatus", () => {
  it("returns a NEW posts array with the row's status updated", () => {
    const { posts, previousStatus } = applyOptimisticStatus(
      seedPosts,
      "p1",
      "CANCELLED",
    );
    expect(posts).not.toBe(seedPosts);
    expect(posts.find((p) => p.id === "p1")?.status).toBe("CANCELLED");
    expect(previousStatus).toBe("SCHEDULED");
  });

  it("returns previousStatus=null when post doesn't exist", () => {
    const { previousStatus } = applyOptimisticStatus(seedPosts, "nope", "CANCELLED");
    expect(previousStatus).toBeNull();
  });

  it("returns previousStatus=null for a no-op (next === current)", () => {
    const { previousStatus } = applyOptimisticStatus(seedPosts, "p1", "SCHEDULED");
    expect(previousStatus).toBeNull();
  });

  it("does not mutate the input array", () => {
    const before = seedPosts.map((p) => ({ ...p }));
    applyOptimisticStatus(seedPosts, "p1", "CANCELLED");
    expect(seedPosts).toEqual(before);
  });

  it("does not affect rows other than the target", () => {
    const { posts } = applyOptimisticStatus(seedPosts, "p1", "CANCELLED");
    expect(posts.find((p) => p.id === "p2")?.status).toBe("PENDING_APPROVAL");
  });
});

describe("rollbackStatus", () => {
  it("restores the row's status to the snapshot value", () => {
    const optimistic = [
      { id: "p1", status: "CANCELLED" },
      { id: "p2", status: "PENDING_APPROVAL" },
    ];
    const rolled = rollbackStatus(optimistic, "p1", "SCHEDULED");
    expect(rolled.find((p) => p.id === "p1")?.status).toBe("SCHEDULED");
    expect(rolled.find((p) => p.id === "p2")?.status).toBe("PENDING_APPROVAL");
  });

  it("no-ops cleanly when the post id isn't found", () => {
    const rolled = rollbackStatus(seedPosts, "nope", "SCHEDULED");
    expect(rolled).toEqual(seedPosts);
  });
});

describe("mergeWithPending — polling-race fix", () => {
  it("returns incoming as-is when no rows are pending", () => {
    const incoming = [{ id: "p1", status: "SCHEDULED" }];
    const local = [{ id: "p1", status: "CANCELLED" }];
    const merged = mergeWithPending(incoming, local, new Map());
    expect(merged).toEqual(incoming);
  });

  it("preserves the local optimistic status for rows with a pending mutation", () => {
    const incoming = [
      { id: "p1", status: "SCHEDULED" },
      { id: "p2", status: "PENDING_APPROVAL" },
    ];
    const local = [
      { id: "p1", status: "CANCELLED" },
      { id: "p2", status: "PENDING_APPROVAL" },
    ];
    const pending = new Map<string, PostStatus>([["p1", "SCHEDULED"]]);
    const merged = mergeWithPending(incoming, local, pending);
    expect(merged.find((p) => p.id === "p1")?.status).toBe("CANCELLED");
    expect(merged.find((p) => p.id === "p2")?.status).toBe("PENDING_APPROVAL");
  });

  it("uses server data for non-pending rows", () => {
    const incoming = [{ id: "p2", status: "SCHEDULED" }];
    const local = [{ id: "p2", status: "PENDING_APPROVAL" }];
    const merged = mergeWithPending(incoming, local, new Map());
    expect(merged.find((p) => p.id === "p2")?.status).toBe("SCHEDULED");
  });

  it("preserves order of `incoming`", () => {
    const incoming = [
      { id: "p1", status: "SCHEDULED" },
      { id: "p2", status: "PENDING_APPROVAL" },
      { id: "p3", status: "CANCELLED" },
    ];
    const merged = mergeWithPending(incoming, incoming, new Map());
    expect(merged.map((p) => p.id)).toEqual(["p1", "p2", "p3"]);
  });
});

describe("toastMessageForError", () => {
  it("returns the server's string error when present", () => {
    expect(
      toastMessageForError({
        error: "Cannot move post from SCHEDULED to PUBLISHED",
      }),
    ).toMatch(/SCHEDULED to PUBLISHED/);
  });

  it("falls back to a generic message for object errors (zod fieldErrors)", () => {
    const msg = toastMessageForError({ error: { status: ["Invalid"] } });
    expect(msg).toBeTruthy();
    expect(msg).not.toMatch(/Invalid/);
  });

  it("falls back for null / undefined / non-object bodies", () => {
    expect(toastMessageForError(null)).toBeTruthy();
    expect(toastMessageForError(undefined)).toBeTruthy();
    expect(toastMessageForError("hello")).toBeTruthy();
  });

  it("falls back for an empty / whitespace error string", () => {
    expect(toastMessageForError({ error: "" })).toBeTruthy();
    expect(toastMessageForError({ error: "   " })).toBeTruthy();
  });
});
