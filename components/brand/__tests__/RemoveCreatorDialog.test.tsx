// @vitest-environment jsdom
/**
 * Component tests for RemoveCreatorDialog — the shared confirm dialog gating the
 * destructive "remove creator/member from roster" action.
 *
 * Covers: closed → renders nothing; the warning copy mentions detach + undo;
 * confirm fires onConfirm; cancel fires onClose (NOT onConfirm) — i.e. the
 * action is GATED behind the confirm; the in-flight state spins the Remove
 * button and disables Cancel.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { RemoveCreatorDialog } from "@/components/brand/RemoveCreatorDialog";

// framer-motion → passthrough so the real dialog logic runs.
vi.mock("framer-motion", () => {
  const React = require("react");
  const passthrough = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const { initial, animate, exit, transition, whileTap, ...rest } = props;
      return React.createElement(tag, { ...rest, ref });
    });
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

const onConfirm = vi.fn();
const onClose = vi.fn();

function setup(over: Partial<Parameters<typeof RemoveCreatorDialog>[0]> = {}) {
  return render(
    <RemoveCreatorDialog
      open
      creatorName="Alice"
      isRemoving={false}
      onConfirm={onConfirm}
      onClose={onClose}
      {...over}
    />,
  );
}

describe("RemoveCreatorDialog", () => {
  beforeEach(() => vi.clearAllMocks());

  it("renders nothing when closed", () => {
    render(
      <RemoveCreatorDialog
        open={false}
        creatorName="Alice"
        isRemoving={false}
        onConfirm={onConfirm}
        onClose={onClose}
      />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: /^remove$/i })).toBeNull();
  });

  it("shows the creator name + detach/undo warning copy", () => {
    setup();
    expect(screen.getByText("Alice")).toBeTruthy();
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toMatch(/detached/i);
    expect(dialog.textContent).toMatch(/re-?invit/i); // "re-inviting"
  });

  it("GATES the action: clicking Remove fires onConfirm, NOT onClose", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: /^remove$/i }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("GATES the action: clicking Cancel fires onClose and never onConfirm", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("uses the provided noun in the title (e.g. 'member' for community)", () => {
    setup({ noun: "member" });
    expect(screen.getByText(/remove member\?/i)).toBeTruthy();
  });

  it("spins the Remove button and disables Cancel while removing", () => {
    setup({ isRemoving: true });
    expect(screen.getByRole("button", { name: /cancel/i })).toBeDisabled();
    // The Remove button shows its loading spinner (isLoading also disables it).
    expect(screen.getByRole("button", { name: /^remove$/i })).toBeDisabled();
  });
});
