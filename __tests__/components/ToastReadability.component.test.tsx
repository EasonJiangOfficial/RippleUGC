// @vitest-environment jsdom
/**
 * Toast readability (owner report, 2026-07-16): "the toast is almost
 * transparent and unreadable" — a red error toast with a heavily
 * translucent/blurred background over page content.
 *
 * Root cause: components/ui/Toast.tsx rendered every variant with
 * `bg-{color}-500/10` (10% opacity) + `backdrop-blur-xl` and no solid
 * background underneath — the toast was ~10% opaque over whatever content
 * sat behind it, in BOTH themes, for ALL FOUR variants (success/error/
 * warning/info shared the same low-alpha pattern).
 *
 * Fix: the toast container now uses the app's opaque `--surface` design
 * token (`bg-[var(--surface)]`, the same solid-card background used by
 * dropdowns/modals/sidebar) with a solid `border-l-{color}-500` accent bar
 * per variant, instead of a translucent colored fill. These tests pin the
 * solid-surface classes, assert the transparent/blur classes are gone, and
 * assert each variant keeps its semantic accent + accessible role.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act, within } from "@testing-library/react";
import { ToastProvider, useToast } from "@/lib/toast-context";
import { ToastContainer } from "@/components/ui/Toast";

// Same framer-motion passthrough as ToastContextStableActions.component.test.tsx
// — AnimatePresence renders synchronously so removal from state is removal
// from the tree, and motion.* props land as plain DOM attributes/className.
vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        function Motion({ children, ...props }: Record<string, unknown>) {
          const {
            initial: _i,
            animate: _a,
            exit: _e,
            transition: _t,
            whileHover: _wh,
            whileTap: _wt,
            layout: _l,
            ...rest
          } = props as Record<string, unknown>;
          return React.createElement(tag, rest, children as never);
        },
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy(
      {},
      { get: (_target, key: string) => passthrough(String(key)) },
    ),
  };
});

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
});

function Controls() {
  const { success, error, warning, info } = useToast();
  return (
    <>
      <button onClick={() => success("Saved successfully")}>fire-success</button>
      <button onClick={() => error("Something went wrong")}>fire-error</button>
      <button onClick={() => warning("Delivery delayed")}>fire-warning</button>
      <button onClick={() => info("Heads up")}>fire-info</button>
    </>
  );
}

function renderToasts() {
  return render(
    <ToastProvider>
      <ToastContainer />
      <Controls />
    </ToastProvider>,
  );
}

function fire(buttonLabel: string) {
  act(() => {
    fireEvent.click(screen.getByText(buttonLabel));
  });
}

describe("toast readability — solid surface background", () => {
  it("error toast carries the solid --surface background class, not a low-opacity tint", () => {
    renderToasts();
    fire("fire-error");

    const toastEl = screen.getByRole("alert");

    // Solid surface token — the fix.
    expect(toastEl.className).toContain("bg-[var(--surface)]");

    // The removed low-opacity + blur classes that caused the bug must be gone.
    expect(toastEl.className).not.toContain("bg-red-500/10");
    expect(toastEl.className).not.toContain("backdrop-blur");
  });

  it("every variant uses the solid surface background, none keep a translucent fill", () => {
    renderToasts();
    fire("fire-success");
    fire("fire-warning");
    fire("fire-info");

    const successEl = screen.getByText("Saved successfully").closest('[role]');
    const warningEl = screen.getByText("Delivery delayed").closest('[role]');
    const infoEl = screen.getByText("Heads up").closest('[role]');

    for (const el of [successEl, warningEl, infoEl]) {
      expect(el).not.toBeNull();
      expect((el as HTMLElement).className).toContain("bg-[var(--surface)]");
      expect((el as HTMLElement).className).not.toMatch(/bg-(emerald|red|amber|blue)-500\/10/);
      expect((el as HTMLElement).className).not.toContain("backdrop-blur");
    }
  });

  it("error toast keeps its semantic red accent (left border) and renders icon + message", () => {
    renderToasts();
    fire("fire-error");

    const toastEl = screen.getByRole("alert");
    expect(toastEl.className).toContain("border-l-red-500");

    // Icon present (lucide renders an <svg>).
    expect(toastEl.querySelector("svg")).not.toBeNull();
    // Message text visible.
    expect(within(toastEl).getByText("Something went wrong")).toBeInTheDocument();
  });

  it("error variant is role=alert; success/warning/info are role=status", () => {
    renderToasts();
    fire("fire-error");
    fire("fire-success");
    fire("fire-warning");
    fire("fire-info");

    expect(screen.getByRole("alert")).toHaveTextContent("Something went wrong");

    const statusEls = screen.getAllByRole("status");
    const statusText = statusEls.map((el) => el.textContent).join(" | ");
    expect(statusText).toContain("Saved successfully");
    expect(statusText).toContain("Delivery delayed");
    expect(statusText).toContain("Heads up");
  });

  it("each variant keeps a distinct solid semantic accent border", () => {
    renderToasts();
    fire("fire-success");
    fire("fire-warning");
    fire("fire-info");

    const successEl = screen.getByText("Saved successfully").closest('[role]') as HTMLElement;
    const warningEl = screen.getByText("Delivery delayed").closest('[role]') as HTMLElement;
    const infoEl = screen.getByText("Heads up").closest('[role]') as HTMLElement;

    expect(successEl.className).toContain("border-l-emerald-500");
    expect(warningEl.className).toContain("border-l-amber-500");
    expect(infoEl.className).toContain("border-l-blue-500");
  });
});
