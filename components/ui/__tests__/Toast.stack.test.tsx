// @vitest-environment jsdom
/**
 * The toast stack's placement (2026-11-05 review of the coach Refresh
 * captures): at 375 a toast ran 16px off the left edge and lost its rounded
 * corner. `end-4` + an unprefixed `w-full` made the stack as wide as the
 * viewport and then pushed it 16px in from the end. On a phone it is now
 * pinned to both sides inside a 16px gutter (or the safe-area inset); from
 * `sm` up the placement is the old top-4 / end-4 / max-w-sm.
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { ToastProvider } from "@/lib/toast-context";
import { ToastContainer } from "@/components/ui/Toast";

function classes(): string[] {
  render(
    <ToastProvider>
      <ToastContainer />
    </ToastProvider>,
  );
  return screen.getByTestId("toast-stack").className.split(/\s+/);
}

describe("ToastContainer — the stack's placement", () => {
  it("a phone: both sides inside a 16px gutter that grows to the safe area, and the top too", () => {
    const c = classes();
    const side = "[max(1rem,env(safe-area-inset-left),env(safe-area-inset-right))]";
    expect(c).toContain(`start-${side}`);
    expect(c).toContain(`end-${side}`);
    expect(c).toContain("top-[max(1rem,env(safe-area-inset-top))]");
    // The cause of the clip: a full-viewport width at phone sizes.
    expect(c).not.toContain("w-full");
  });

  it("from sm up: the old placement, top-4 end-4 max-w-sm", () => {
    const c = classes();
    for (const k of ["sm:top-4", "sm:start-auto", "sm:end-4", "sm:w-full", "sm:max-w-sm"]) expect(c).toContain(k);
    expect(c).toEqual(expect.arrayContaining(["fixed", "z-[9999]", "pointer-events-none"]));
  });
});
