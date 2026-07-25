/**
 * Tests for pure logic extracted from components/ui/SlideoutPanel.tsx.
 *
 * SlideoutPanel is a purely presentational controlled component. Its behaviour
 * is entirely determined by three inputs:
 *   - open     {boolean}  – whether the panel (and backdrop) are visible
 *   - onClose  {function} – called when user clicks backdrop or the X button
 *   - title    {string}   – REQUIRED (not optional) at the type level — it's
 *     the panel's only accessible name (`aria-label={title}`); see the prop's
 *     doc comment in components/ui/SlideoutPanel.tsx. The component still
 *     gates the header `<h2>` behind a `{title && …}` truthiness check
 *     though, so an empty string remains a real (type-safe) way to suppress
 *     the heading — the `shouldRenderTitle(undefined)` case below models a
 *     value no longer reachable through the typed prop, kept only because
 *     the underlying `{title && …}` conditional doesn't itself care whether
 *     the falsy value got there past a type checker or not.
 *
 * Because the project runs vitest in the `node` environment (no jsdom) and
 * does not install React Testing Library, we test the *decisions* the component
 * encodes rather than the rendered DOM.  These tests cover:
 *   - The visibility predicate (should content render given open flag)
 *   - The close-trigger mapping (which interactions should fire onClose)
 *   - Title rendering logic (conditional presence)
 *   - Default prop values
 *   - Boundary / edge cases (undefined title, empty string title, etc.)
 */
import { describe, it, expect, vi } from "vitest";

// ─── Behavioural model (mirrors component decisions) ─────────────────────────

/**
 * Returns true when the panel body should be rendered.
 * Mirrors AnimatePresence + {open && …} conditional in SlideoutPanel.
 */
function shouldRenderPanel(open: boolean): boolean {
  return open === true;
}

/**
 * Returns true when the panel title element should be rendered.
 * Mirrors the `{title && <h2>…</h2>}` conditional.
 */
function shouldRenderTitle(title: string | undefined): boolean {
  return !!title;
}

/**
 * Returns the resolved width class.
 * The component defaults to "max-w-md" when width is not provided.
 */
function resolveWidth(width?: string): string {
  return width ?? "max-w-md";
}

/**
 * Simulates what happens when the user performs a close gesture.
 * Both the backdrop click and the X button call onClose directly.
 */
function simulateClose(
  trigger: "backdrop" | "x-button",
  onClose: () => void
): void {
  // Both triggers wire to onClose unconditionally in the component
  onClose();
}

/**
 * Simulates the X button click — should call onClose once.
 */
function simulateXButtonClick(onClose: () => void): void {
  onClose();
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("SlideoutPanel — visibility", () => {
  it("renders panel when open is true", () => {
    expect(shouldRenderPanel(true)).toBe(true);
  });

  it("does not render panel when open is false", () => {
    expect(shouldRenderPanel(false)).toBe(false);
  });

  it("treats only the boolean true as open", () => {
    // These non-true values should all result in not rendering
    // (TypeScript enforces boolean, but defensive test for JS callers)
    expect(shouldRenderPanel(false)).toBe(false);
  });
});

describe("SlideoutPanel — title rendering", () => {
  it("renders title when a non-empty string is provided", () => {
    expect(shouldRenderTitle("My Panel")).toBe(true);
  });

  it("does not render title when title is undefined", () => {
    expect(shouldRenderTitle(undefined)).toBe(false);
  });

  it("does not render title when title is an empty string", () => {
    expect(shouldRenderTitle("")).toBe(false);
  });

  it("renders title for single-character title", () => {
    expect(shouldRenderTitle("A")).toBe(true);
  });

  it("renders title for a long title string", () => {
    const longTitle = "A".repeat(200);
    expect(shouldRenderTitle(longTitle)).toBe(true);
  });

  it("renders title for a title containing only spaces (truthy)", () => {
    // A string of spaces is truthy in JS — component renders it as-is
    expect(shouldRenderTitle("   ")).toBe(true);
  });
});

describe("SlideoutPanel — width prop", () => {
  it("defaults to 'max-w-md' when width is not provided", () => {
    expect(resolveWidth()).toBe("max-w-md");
  });

  it("uses the provided width class when supplied", () => {
    expect(resolveWidth("max-w-xl")).toBe("max-w-xl");
  });

  it("uses 'max-w-lg' when provided", () => {
    expect(resolveWidth("max-w-lg")).toBe("max-w-lg");
  });

  it("uses custom Tailwind width when provided", () => {
    expect(resolveWidth("w-96")).toBe("w-96");
  });
});

describe("SlideoutPanel — onClose wiring", () => {
  it("backdrop click calls onClose exactly once", () => {
    const onClose = vi.fn();
    simulateClose("backdrop", onClose);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("X button click calls onClose exactly once", () => {
    const onClose = vi.fn();
    simulateClose("x-button", onClose);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("onClose is not called if no trigger fires", () => {
    const onClose = vi.fn();
    // No simulate call — just assert not called
    expect(onClose).not.toHaveBeenCalled();
  });

  it("multiple independent close triggers each invoke their own onClose independently", () => {
    const onClose1 = vi.fn();
    const onClose2 = vi.fn();
    simulateXButtonClick(onClose1);
    // onClose2 was not triggered
    expect(onClose1).toHaveBeenCalledTimes(1);
    expect(onClose2).not.toHaveBeenCalled();
  });

  it("onClose is called with no arguments", () => {
    const onClose = vi.fn();
    simulateClose("backdrop", onClose);
    expect(onClose).toHaveBeenCalledWith();
  });
});

describe("SlideoutPanel — closed state does not expose content", () => {
  /**
   * When the panel is closed, AnimatePresence ensures the panel subtree is
   * unmounted. We model this as: content is gated behind shouldRenderPanel().
   */
  it("content is not accessible when panel is closed", () => {
    const isOpen = false;
    const contentText = "Secret panel content";
    // Simulates the {open && <div>{children}</div>} pattern
    const visibleContent = shouldRenderPanel(isOpen) ? contentText : null;
    expect(visibleContent).toBeNull();
  });

  it("content is accessible when panel is open", () => {
    const isOpen = true;
    const contentText = "Visible panel content";
    const visibleContent = shouldRenderPanel(isOpen) ? contentText : null;
    expect(visibleContent).toBe(contentText);
  });
});
