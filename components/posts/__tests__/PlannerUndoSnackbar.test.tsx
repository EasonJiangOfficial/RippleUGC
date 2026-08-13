// @vitest-environment jsdom
/**
 * Owner, 2026-08-13: reposition the planner undo snackbar to bottom-center
 * with an eased slide-in / slide-out. Three things pinned here:
 *
 *  1. The stack container is centered, not right-aligned.
 *  2. A dismissed card is NOT ripped out of the DOM instantly — it gets a
 *     "leaving" beat to play its exit transition, then is actually removed.
 *     (This is the part with real logic: the parent drops the id from
 *     `pending` immediately on undo/expiry, so PlannerUndoSnackbar has to
 *     hold local state one beat behind the prop to animate the exit at all.)
 *  3. The reduced-motion path is CSS-only (`motion-reduce:` utility classes
 *     baked into the same markup for every user, never a JS branch that
 *     renders a different tree) — so it can't repeat the hydration-mismatch
 *     class of bug where a reduced-motion user got a stuck, invisible
 *     component. We assert the guard classes ship, and that show/dismiss
 *     behavior (which is identical regardless of the OS preference, by
 *     construction) still works.
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

import { PlannerUndoSnackbar } from "@/components/posts/PlannerUndoSnackbar";
import type { DeferredDeleteItem } from "@/lib/planner/deferred-delete";

function item(id: string, title: string, startedAt = Date.now()): DeferredDeleteItem {
  return { id, title, startedAt };
}

describe("PlannerUndoSnackbar placement", () => {
  it("centers the stack at the bottom instead of pinning it to the right", () => {
    render(
      <PlannerUndoSnackbar pending={[item("1", "Post A")]} onUndo={vi.fn()} durationMs={5000} />,
    );
    const stack = screen.getByTestId("planner-undo-stack");
    expect(stack.className).toMatch(/inset-x-0/);
    expect(stack.className).toMatch(/items-center/);
    expect(stack.className).not.toMatch(/right-4/);
  });
});

describe("PlannerUndoSnackbar exit animation", () => {
  it("keeps the card mounted through its exit transition, then removes it", async () => {
    const { rerender } = render(
      <PlannerUndoSnackbar pending={[item("1", "Post A")]} onUndo={vi.fn()} durationMs={5000} />,
    );

    expect(screen.getByTestId("planner-undo-card")).not.toBeNull();

    // Parent drops the id (undo clicked, or the deferred delete fired) —
    // simulate the prop change a real parent would make.
    rerender(<PlannerUndoSnackbar pending={[]} onUndo={vi.fn()} durationMs={5000} />);

    // Not ripped out instantly: still mounted, now marked as leaving.
    const leavingCard = screen.getByTestId("planner-undo-card");
    expect(leavingCard).not.toBeNull();
    expect(leavingCard).toHaveAttribute("data-state", "leaving");

    // ...and eventually actually gone — proves the node doesn't strand.
    await waitFor(() => expect(screen.queryByTestId("planner-undo-card")).toBeNull());
    expect(screen.queryByTestId("planner-undo-stack")).toBeNull();
  });

  it("flips a freshly-entered card from entering to visible", async () => {
    render(
      <PlannerUndoSnackbar pending={[item("1", "Post A")]} onUndo={vi.fn()} durationMs={5000} />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("planner-undo-card")).toHaveAttribute("data-state", "visible"),
    );
  });
});

describe("PlannerUndoSnackbar stacking", () => {
  it("stacks multiple pending deletes, most recent first", () => {
    render(
      <PlannerUndoSnackbar
        pending={[item("3", "Post C"), item("2", "Post B"), item("1", "Post A")]}
        onUndo={vi.fn()}
        durationMs={5000}
      />,
    );
    const cards = screen.getAllByTestId("planner-undo-card");
    expect(cards).toHaveLength(3);
    expect(cards[0]).toHaveTextContent("Post C");
    expect(cards[2]).toHaveTextContent("Post A");
  });
});

describe("PlannerUndoSnackbar reduced motion", () => {
  it("ships the motion-reduce CSS guard on both the collapse wrapper and the card", () => {
    render(
      <PlannerUndoSnackbar pending={[item("1", "Post A")]} onUndo={vi.fn()} durationMs={5000} />,
    );
    const card = screen.getByTestId("planner-undo-card");
    expect(card.className).toMatch(/motion-reduce:transition-none/);
    const wrapper = card.parentElement?.parentElement;
    expect(wrapper?.className).toMatch(/motion-reduce:transition-none/);
  });

  it("still renders a visible snackbar and still removes it on dismiss (same DOM regardless of the OS preference)", async () => {
    const { rerender } = render(
      <PlannerUndoSnackbar pending={[item("1", "Post A")]} onUndo={vi.fn()} durationMs={5000} />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("planner-undo-card")).toHaveAttribute("data-state", "visible"),
    );

    rerender(<PlannerUndoSnackbar pending={[]} onUndo={vi.fn()} durationMs={5000} />);
    await waitFor(() => expect(screen.queryByTestId("planner-undo-card")).toBeNull());
  });
});
