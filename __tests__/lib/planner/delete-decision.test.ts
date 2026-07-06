/**
 * Tests for lib/planner/delete-decision.ts — row-level X icon.
 *
 * The helper maps a post's (id, status, phase) to the action the UI
 * should take when the user clicks the X. Branch coverage:
 *
 *   - Placeholder ids always dismiss locally.
 *   - POSTED phase → hidden (X icon never renders).
 *   - Everything else → optimistic DELETE. PostStatus is internal
 *     pipeline state now and never user-visible, so the X always
 *     deletes regardless of SCHEDULED / PUBLISHING / etc.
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


describe("deleteActionFor — live posts hide the icon", () => {
  it("PARTIALLY_PUBLISHED + ERROR → hidden (partial live post)", () => {
    expect(
      deleteActionFor({
        postId: "real-id",
        status: "PARTIALLY_PUBLISHED",
        creativePhase: "ERROR",
      }),
    ).toBe("hidden");
  });

  it("PUBLISHED + ERROR → hidden", () => {
    expect(
      deleteActionFor({
        postId: "real-id",
        status: "PUBLISHED",
        creativePhase: "ERROR",
      }),
    ).toBe("hidden");
  });
});

describe("deleteActionFor — optimistic delete (no confirm gate)", () => {
  it("SCHEDULED + NOT_STARTED creativePhase returns delete (no confirm gate)", () => {
    expect(
      deleteActionFor({
        postId: "real-id",
        status: "SCHEDULED",
        creativePhase: "NOT_STARTED",
      }),
    ).toBe("delete");
  });

  it("SCHEDULED + FILMING returns delete (PostStatus is internal-only now)", () => {
    expect(
      deleteActionFor({
        postId: "real-id",
        status: "SCHEDULED",
        creativePhase: "FILMING",
      }),
    ).toBe("delete");
  });

  it("PUBLISHING + EDITING returns delete (no confirm — pipeline state is hidden)", () => {
    expect(
      deleteActionFor({
        postId: "real-id",
        status: "PUBLISHING",
        creativePhase: "EDITING",
      }),
    ).toBe("delete");
  });

  it("NOT_STARTED draft (PENDING_APPROVAL) → delete", () => {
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
