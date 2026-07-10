// @vitest-environment jsdom
/**
 * Toast context — the split that keeps the ACTIONS object reference-stable.
 *
 * `useToast()` returns `{ success, error, warning, info, dismiss }`; that object
 * must keep ONE identity for the life of the provider, so the ~39 consumers that
 * list it in a `useCallback`/`useEffect` dependency array never re-run just
 * because a toast appeared or auto-dismissed. The live queue lives in a separate
 * `useToastList()` context consumed only by the renderer.
 *
 * The identity tests below go RED against the pre-split code (a single object
 * literal rebuilt every render): capturing the actions object, firing a toast,
 * and asserting reference-equality both immediately after the add AND after the
 * 4s auto-dismiss. Renderer + invariant behaviour is covered alongside.
 *
 * Deterministic: fake timers for the 4s auto-dismiss (no real-timer waitFor).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act, within } from "@testing-library/react";
import {
  ToastProvider,
  useToast,
  useToastList,
  type ToastActions,
} from "@/lib/toast-context";
import { ToastContainer } from "@/components/ui/Toast";

// framer-motion passthrough so the renderer's AnimatePresence exit animation
// never holds a removed toast in the DOM — removal from state is removal from
// the tree, which is what these assertions read.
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

// ── Identity: the whole point of the split ──────────────────────────────────

describe("useToast() actions identity is stable across toast lifecycle", () => {
  let firstActions: ToastActions | null;
  let latestActions: ToastActions | null;
  let renderCount: number;

  function IdentityProbe() {
    const actions = useToast();
    // Subscribe to the list too, so this probe DOES re-render on every add and
    // every auto-dismiss — making the `toBe` assertions non-vacuous.
    useToastList();
    renderCount += 1;
    if (firstActions === null) firstActions = actions;
    latestActions = actions;
    return null;
  }

  beforeEach(() => {
    firstActions = null;
    latestActions = null;
    renderCount = 0;
  });

  it("keeps the same actions object immediately after a toast is added", () => {
    render(
      <ToastProvider>
        <IdentityProbe />
      </ToastProvider>,
    );
    const original = firstActions;
    expect(original).not.toBeNull();
    expect(latestActions).toBe(original);
    const rendersBeforeFire = renderCount;

    act(() => {
      original!.success("unrelated toast");
    });

    // The probe genuinely re-rendered (list changed) — proves the next
    // reference-equality check actually exercised a fresh render.
    expect(renderCount).toBeGreaterThan(rendersBeforeFire);
    expect(latestActions).toBe(original);
  });

  it("keeps the same actions object after the 4s auto-dismiss fires", () => {
    render(
      <ToastProvider>
        <IdentityProbe />
      </ToastProvider>,
    );
    const original = firstActions;
    act(() => {
      original!.info("expires in 4s");
    });
    const rendersAfterAdd = renderCount;
    expect(latestActions).toBe(original);

    act(() => {
      vi.advanceTimersByTime(4000);
    });

    // The auto-dismiss removed the toast → list changed → probe re-rendered
    // again; the actions reference is STILL the original.
    expect(renderCount).toBeGreaterThan(rendersAfterAdd);
    expect(latestActions).toBe(original);
  });

  it("keeps the same identity across many toasts and dismisses", () => {
    render(
      <ToastProvider>
        <IdentityProbe />
      </ToastProvider>,
    );
    const original = firstActions;
    act(() => {
      original!.success("a");
      original!.error("b");
      original!.warning("c");
    });
    expect(latestActions).toBe(original);
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(latestActions).toBe(original);
  });
});

// ── Provider invariant: both hooks throw the SAME documented error ──────────

describe("useToast / useToastList outside a provider", () => {
  function CallToast() {
    useToast();
    return null;
  }
  function CallToastList() {
    useToastList();
    return null;
  }

  it("useToast throws the documented error", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<CallToast />)).toThrow(
      "useToast must be used within a ToastProvider",
    );
    spy.mockRestore();
  });

  it("useToastList throws the SAME documented error", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<CallToastList />)).toThrow(
      "useToast must be used within a ToastProvider",
    );
    spy.mockRestore();
  });
});

// ── Renderer behaviour (ToastContainer via the list + dismiss action) ───────

function Controls() {
  const { success, error } = useToast();
  return (
    <>
      <button onClick={() => success("Alpha saved")}>fire-alpha</button>
      <button onClick={() => error("Beta failed")}>fire-beta</button>
    </>
  );
}

function renderWithRenderer() {
  return render(
    <ToastProvider>
      <ToastContainer />
      <Controls />
    </ToastProvider>,
  );
}

describe("ToastContainer renderer", () => {
  it("renders a queued toast's message", () => {
    renderWithRenderer();
    act(() => {
      fireEvent.click(screen.getByText("fire-alpha"));
    });
    expect(screen.getByText("Alpha saved")).toBeInTheDocument();
  });

  it("auto-dismisses a toast after 4 seconds", () => {
    renderWithRenderer();
    act(() => {
      fireEvent.click(screen.getByText("fire-alpha"));
    });
    expect(screen.getByText("Alpha saved")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(3999);
    });
    // One ms short of 4s: still present (guards an off-by-one on the timeout).
    expect(screen.getByText("Alpha saved")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText("Alpha saved")).toBeNull();
  });

  it("the dismiss button removes its own toast before the timer", () => {
    renderWithRenderer();
    act(() => {
      fireEvent.click(screen.getByText("fire-alpha"));
    });
    const toastEl = screen.getByText("Alpha saved").closest("div");
    expect(toastEl).not.toBeNull();
    const dismissBtn = within(toastEl as HTMLElement).getByRole("button");

    act(() => {
      fireEvent.click(dismissBtn);
    });
    expect(screen.queryByText("Alpha saved")).toBeNull();
  });

  it("stacks multiple toasts and dismisses one independently of the other", () => {
    renderWithRenderer();
    act(() => {
      fireEvent.click(screen.getByText("fire-alpha"));
      fireEvent.click(screen.getByText("fire-beta"));
    });
    expect(screen.getByText("Alpha saved")).toBeInTheDocument();
    expect(screen.getByText("Beta failed")).toBeInTheDocument();

    // Dismiss only Alpha via its own button — Beta must remain.
    const alphaEl = screen.getByText("Alpha saved").closest("div");
    const alphaBtn = within(alphaEl as HTMLElement).getByRole("button");
    act(() => {
      fireEvent.click(alphaBtn);
    });
    expect(screen.queryByText("Alpha saved")).toBeNull();
    expect(screen.getByText("Beta failed")).toBeInTheDocument();
  });

  it("each toast clears on its OWN 4s timer, not a shared one", () => {
    renderWithRenderer();
    act(() => {
      fireEvent.click(screen.getByText("fire-alpha"));
    });
    // Alpha is now 2s old; add Beta.
    act(() => {
      vi.advanceTimersByTime(2000);
      fireEvent.click(screen.getByText("fire-beta"));
    });
    expect(screen.getByText("Alpha saved")).toBeInTheDocument();
    expect(screen.getByText("Beta failed")).toBeInTheDocument();

    // +2s: Alpha hits 4s and clears; Beta (2s old) survives.
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.queryByText("Alpha saved")).toBeNull();
    expect(screen.getByText("Beta failed")).toBeInTheDocument();

    // +2s more: Beta hits its own 4s and clears.
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.queryByText("Beta failed")).toBeNull();
  });
});
