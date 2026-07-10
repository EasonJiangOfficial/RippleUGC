// @vitest-environment jsdom
/**
 * Brand Payments page — an UNRELATED toast must not trash the settings form.
 *
 * The live bug (fixed by splitting the toast context): every toast, and its 4s
 * auto-dismiss, gave `useToast()` a new object identity, invalidating
 * `fetchPaymentSettings`'s memo and RE-RUNNING the mount effect — which
 * unconditionally overwrites the local settings form with server state. A user
 * mid-edit lost unsaved input the moment an unrelated toast expired, and every
 * toast fired a 4-request refetch cascade.
 *
 * These two tests pin the fixed behaviour and go RED against the pre-split
 * context: type into the "Base Pay per Video" field, fire an unrelated toast
 * from a sibling, advance fake timers past the 4s auto-dismiss, and assert
 * (a) the typed value survives and (b) ZERO refetches fired.
 *
 * Deterministic: all network stubbed; fake timers for the auto-dismiss.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { ToastProvider, useToast, useToastList } from "@/lib/toast-context";
import BrandPaymentsPage from "@/app/brand/payments/page";

// framer-motion passthrough — cached per tag so re-renders never remount the
// subtree and wipe controlled input state.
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

interface RecordedCall {
  url: string;
  method: string;
}

let fetchCalls: RecordedCall[];

function stubFetch() {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";
    fetchCalls.push({ url, method });
    const json = (body: unknown) =>
      ({ ok: true, json: async () => body }) as unknown as Response;

    if (url.startsWith("/api/brand/campaigns")) return json([]);
    if (url.startsWith("/api/brand/campaign")) return json({}); // empty settings
    if (url.startsWith("/api/brand/payments")) {
      return json({
        payments: [],
        summary: { totalPaid: 0, totalPending: 0, totalFailed: 0 },
      });
    }
    if (url.startsWith("/api/brand/pay-cycles")) return json([]);
    if (url.startsWith("/api/brand/creators")) return json({ creators: [] });
    return json({});
  });
}

/** Fires a toast unrelated to the payments form (e.g. a save elsewhere). */
function FireUnrelatedToast() {
  const { error } = useToast();
  return (
    <button onClick={() => error("Something happened elsewhere")}>
      fire-unrelated-toast
    </button>
  );
}

/** Observes the live queue so we can prove the toast really added + expired. */
function ToastCountProbe() {
  const list = useToastList();
  return <div data-testid="toast-count">{list.length}</div>;
}

function renderPage() {
  return render(
    <ToastProvider>
      <ToastCountProbe />
      <FireUnrelatedToast />
      <BrandPaymentsPage />
    </ToastProvider>,
  );
}

/** Drain the mount fetch chain (fetch -> json -> setState) under fake timers. */
async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  fetchCalls = [];
  vi.stubGlobal("fetch", stubFetch());
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("BrandPaymentsPage — unrelated toast does not trash the settings form", () => {
  it("preserves an unsaved edit when an unrelated toast appears and auto-dismisses", async () => {
    renderPage();
    await settle();

    const baseInput = screen.getByPlaceholderText("0.00") as HTMLInputElement;
    fireEvent.change(baseInput, { target: { value: "42" } });
    expect((screen.getByPlaceholderText("0.00") as HTMLInputElement).value).toBe(
      "42",
    );

    // An unrelated toast appears (a save/copy elsewhere on the app shell).
    act(() => {
      fireEvent.click(screen.getByText("fire-unrelated-toast"));
    });
    expect(screen.getByTestId("toast-count").textContent).toBe("1");

    // ...and 4s later it auto-dismisses. Under the pre-split context each of
    // these two toast-state changes re-ran fetchPaymentSettings and wiped the
    // field back to the server value ("").
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(screen.getByTestId("toast-count").textContent).toBe("0");

    // The user's unsaved "42" is still there.
    expect((screen.getByPlaceholderText("0.00") as HTMLInputElement).value).toBe(
      "42",
    );
  });

  it("fires ZERO refetches when an unrelated toast appears and auto-dismisses", async () => {
    renderPage();
    await settle();

    // Everything the mount loaded is done; snapshot the exact call count.
    const baseline = fetchCalls.length;
    expect(baseline).toBeGreaterThan(0); // sanity: mount really did fetch

    act(() => {
      fireEvent.click(screen.getByText("fire-unrelated-toast"));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(screen.getByTestId("toast-count").textContent).toBe("0");

    // Not "<= 1" — EXACTLY zero new network calls from the toast + its dismiss.
    expect(fetchCalls.length).toBe(baseline);
  });
});
