/**
 * Which planner rows get the hover calendar on their DATE cell.
 *
 * The list here has to stay in lockstep with `editableStatuses` in
 * `app/api/posts/[id]/route.ts` — the last case asserts exactly that, by
 * reading the route source, so a widened or narrowed route can't silently
 * leave the UI drawing a control whose write would 409.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  canRescheduleInline,
  INLINE_RESCHEDULABLE_STATUSES,
} from "@/lib/planner/inline-reschedule";

describe("canRescheduleInline", () => {
  it.each(["SCHEDULED", "FAILED", "PENDING_APPROVAL", "REJECTED"])(
    "allows an inline reschedule on a %s row",
    (status) => {
      expect(canRescheduleInline({ status })).toBe(true);
    },
  );

  it.each(["PUBLISHED", "PUBLISHING", "CANCELLED", "DRAFT", "POSTED"])(
    "offers NO control on a %s row — the PATCH would be refused",
    (status) => {
      expect(canRescheduleInline({ status })).toBe(false);
    },
  );

  it("never offers it on a synthetic placeholder — there is no post to PATCH", () => {
    expect(
      canRescheduleInline({ status: "SCHEDULED", isPlaceholder: true }),
    ).toBe(false);
  });

  it("never offers it on a tutorial row — the route 403s every edit to one", () => {
    expect(
      canRescheduleInline({
        status: "SCHEDULED",
        description: "[Tutorial] your first post",
      }),
    ).toBe(false);
    // A description that merely MENTIONS the word is a normal post.
    expect(
      canRescheduleInline({
        status: "SCHEDULED",
        description: "a tutorial on cold brew",
      }),
    ).toBe(true);
  });

  it("tolerates a null/absent description", () => {
    expect(canRescheduleInline({ status: "SCHEDULED", description: null })).toBe(
      true,
    );
  });

  it("mirrors the PATCH route's editableStatuses exactly", () => {
    const source = readFileSync(
      join(process.cwd(), "app/api/posts/[id]/route.ts"),
      "utf8",
    );
    const match = source.match(/const editableStatuses = \[([^\]]*)\]/);
    expect(match).toBeTruthy();
    const routeStatuses = match![1]
      .split(",")
      .map((s) => s.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean);
    expect([...routeStatuses].sort()).toEqual(
      [...INLINE_RESCHEDULABLE_STATUSES].sort(),
    );
  });
});
