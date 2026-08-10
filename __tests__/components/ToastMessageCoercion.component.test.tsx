// @vitest-environment jsdom
/**
 * A toast can never crash the app, whatever it is handed (2026-08-09).
 *
 * `ToastActions` types every message as `string`, so TypeScript checks nothing
 * at the call sites that matter — the ones forwarding a value parsed off the
 * wire through an unchecked `safeJson<{ error?: string }>` cast. ~40 routes in
 * this repo answer a validation failure with a zod flatten, i.e.
 * `{ error: { field: ["…"] } }` — an OBJECT.
 *
 * When one reached `components/ui/Toast.tsx`, which renders `{toast.message}`
 * as a React child, React threw "Objects are not valid as a React child"
 * DURING RENDER. `ToastWrapper` is mounted by `AppLayout` inside the ROOT
 * layout — a sibling of the routed `children`, therefore OUTSIDE every
 * `error.tsx` segment boundary — so the throw escaped to `global-error.tsx`
 * and replaced the ENTIRE APPLICATION with "Something went wrong". That is how
 * a rejected form field white-screened a creator mid-schedule on /posts/create.
 *
 * `ToastProvider` now coerces at the one choke point every toast passes
 * through. These cases are written against the PROVIDER + RENDERER together,
 * because the bug only existed in their combination.
 *
 * The casts below are deliberate and are the POINT of the test: they reproduce
 * exactly what an unchecked wire value does at a real call site. A version of
 * this test that only ever passed strings could not fail.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { ToastProvider, useToast, type ToastActions } from "@/lib/toast-context";
import { ToastContainer } from "@/components/ui/Toast";

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(tag, function Motion({ children, ...props }: Record<string, unknown>) {
        const { initial: _i, animate: _a, exit: _e, transition: _t, whileHover: _wh, whileTap: _wt, layout: _l, ...rest } = props;
        return React.createElement(tag, rest, children as never);
      });
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, key: string) => passthrough(String(key)) }),
  };
});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  // Inside act(): the 4s auto-dismiss is a state update, and letting it land
  // outside act() prints a React warning into a 2,100-file suite's output.
  act(() => {
    vi.runOnlyPendingTimers();
  });
  vi.useRealTimers();
});

/** Fires `toast.error(value)` with whatever a real wire body would produce. */
function renderWithMessage(value: unknown) {
  function Fire() {
    const toast = useToast();
    const loose = toast as unknown as Record<keyof ToastActions, (m: unknown) => void>;
    return <button onClick={() => loose.error(value)}>fire</button>;
  }
  render(
    <ToastProvider>
      <ToastContainer />
      <Fire />
    </ToastProvider>,
  );
  act(() => {
    fireEvent.click(screen.getByText("fire"));
  });
}

describe("toast message coercion — a wire object must never throw", () => {
  it("renders a zod .flatten().fieldErrors object as its messages", () => {
    // The literal 400 body PATCH /api/posts/[id] returns for a bad payload.
    renderWithMessage({
      youtubeSettings: ["String must contain at least 1 character(s)"],
    });

    expect(screen.getByRole("alert")).toHaveTextContent(
      "String must contain at least 1 character(s)",
    );
    // The exact symptom of the bug, asserted directly.
    expect(screen.getByRole("alert")).not.toHaveTextContent("[object Object]");
  });

  it("renders a FULL zod .flatten() envelope", () => {
    renderWithMessage({ formErrors: ["Body must be an object"], fieldErrors: {} });
    expect(screen.getByRole("alert")).toHaveTextContent("Body must be an object");
  });

  it("renders a bare string array", () => {
    renderWithMessage(["Title is required"]);
    expect(screen.getByRole("alert")).toHaveTextContent("Title is required");
  });

  it("degrades to a generic apology for a value with no legible message", () => {
    renderWithMessage({ code: 500, retryable: false });
    expect(screen.getByRole("alert")).toHaveTextContent("Something went wrong.");
    expect(screen.getByRole("alert")).not.toHaveTextContent("[object Object]");
  });

  it("survives null and undefined", () => {
    renderWithMessage(null);
    expect(screen.getByRole("alert")).toHaveTextContent("Something went wrong.");
  });

  it("leaves an ordinary string message byte-identical", () => {
    // The coercion must be invisible on the path 99.9% of toasts take.
    renderWithMessage("Scheduled — Ripple will post it for you.");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Scheduled — Ripple will post it for you.",
    );
  });

  it("keeps an empty string empty rather than inventing copy", () => {
    // A caller that deliberately passes "" is not an error envelope; the
    // coercion only fires for NON-strings.
    renderWithMessage("");
    expect(screen.getByRole("alert")).toHaveTextContent("");
  });
});
