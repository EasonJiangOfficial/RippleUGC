/**
 * Tests for lib/planner/delete-decision.ts — FIX 2 row-level X icon.
 *
 * The helper maps a post's (id, status, phase) to the action the UI
 * should take when the user clicks the X. Branch coverage:
 *
 *   - Placeholder ids always dismiss locally.
 *   - POSTED phase → hidden (X icon never renders).
 *   - SCHEDULED / PUBLISHING → confirm dialog.
 *   - Everything else (NOT_STARTED / FILMING / EDITING / FEEDBACK with
 *     non-SCHEDULED status) → optimistic DELETE.
 */
import { describe, it, expect } from "vitest";
import { deleteActionFor } from "@/lib/planner/delete-decision";
import { makePlaceholderId } from "@/lib/planner/placeholder-rows";

describe("deleteActionFor — placeholder rows", () => {
  it("returns 'dismiss' for any placeholder id", () => {
    const id = makePlaceholderId("cmp-1", "2026-05-23", 0);
    expect(
      deleteActionFor({
        postId: id,
        status: "SCHEDULED",
        creativePhase: "NOT_STARTED",
      }),
    ).toBe("dismiss");
  });

  it("placeholder dismissal wins even when status/phase look 'real'", () => {
    const id = makePlaceholderId("cmp-1", "2026-05-23", 0);
    expect(
      deleteActionFor({
        postId: id,
        status: "PUBLISHING",
        creativePhase: "POSTED",
      }),
    ).toBe("dismiss");
  });
});

describe("deleteActionFor — POSTED rows hide the icon", () => {
  it("POSTED → hidden, regardless of status", () => {
    for (const status of [
      "PUBLISHED",
      "PARTIALLY_PUBLISHED",
      "SCHEDULED",
      "FAILED",
    ]) {
      expect(
        deleteActionFor({
          postId: "real-id",
          status,
          creativePhase: "POSTED",
        }),
      ).toBe("hidden");
    }
  });
});

describe("deleteActionFor — confirm before destruction", () => {
  it("SCHEDULED early-phase rows → confirm", () => {
    expect(
      deleteActionFor({
        postId: "real-id",
        status: "SCHEDULED",
        creativePhase: "NOT_STARTED",
      }),
    ).toBe("confirm");
    expect(
      deleteActionFor({
        postId: "real-id",
        status: "SCHEDULED",
        creativePhase: "FILMING",
      }),
    ).toBe("confirm");
  });

  it("PUBLISHING rows → confirm (don't trash a post mid-publish)", () => {
    expect(
      deleteActionFor({
        postId: "real-id",
        status: "PUBLISHING",
        creativePhase: "EDITING",
      }),
    ).toBe("confirm");
  });
});

describe("deleteActionFor — optimistic delete", () => {
  it("NOT_STARTED draft (no status) → delete", () => {
    expect(
      deleteActionFor({
        postId: "real-id",
        status: "PENDING_APPROVAL",
        creativePhase: "NOT_STARTED",
      }),
    ).toBe("delete");
  });

  it("FILMING + FAILED → delete (no worker work to abort)", () => {
    expect(
      deleteActionFor({
        postId: "real-id",
        status: "FAILED",
        creativePhase: "FILMING",
      }),
    ).toBe("delete");
  });

  it("FEEDBACK + REJECTED → delete (user shedding rejected attempt)", () => {
    expect(
      deleteActionFor({
        postId: "real-id",
        status: "REJECTED",
        creativePhase: "FEEDBACK",
      }),
    ).toBe("delete");
  });

  it("EDITING + CANCELLED → delete (already cancelled, just shed the row)", () => {
    expect(
      deleteActionFor({
        postId: "real-id",
        status: "CANCELLED",
        creativePhase: "EDITING",
      }),
    ).toBe("delete");
  });
});
