// @vitest-environment jsdom
/**
 * Tests for MyDashboardVisibilityCard — the REVERSIBLE creator self-service
 * toggles that un-hide the /dashboard blocks. Pins:
 *   - a "Show …" toggle is CHECKED when the block is NOT hidden;
 *   - toggling OFF persists `hide = true`; toggling a hidden block ON persists
 *     `hide = false` (the un-hide path the one-way affordance lacked);
 *   - a failed save rolls the toggle back and surfaces an error toast (no
 *     silent "saved" that didn't persist).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MyDashboardVisibilityCard } from "../MyDashboardVisibilityCard";

/** Minimal fetch-Response shape the card actually reads. */
type ResponseLike = { ok: boolean; status?: number; json: () => Promise<unknown> };

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

/** A promise whose settlement we control, to hold a PATCH "in flight". */
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: toastError,
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

function bodyOf(init?: RequestInit): unknown {
  return init?.body ? JSON.parse(init.body as string) : undefined;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("MyDashboardVisibilityCard", () => {
  it("reflects current hidden state: not-hidden → 'Show' toggle is checked; hidden → unchecked", () => {
    const { rerender } = render(
      <MyDashboardVisibilityCard hideRoadmap={false} hideTodos={true} />,
    );
    expect(screen.getByTestId("show-my-dashboard-roadmap-toggle")).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByTestId("show-my-dashboard-todos-toggle")).toHaveAttribute(
      "aria-checked",
      "false",
    );

    // Parent re-fetches profile with a new value → the card resyncs.
    rerender(<MyDashboardVisibilityCard hideRoadmap={true} hideTodos={false} />);
    expect(screen.getByTestId("show-my-dashboard-roadmap-toggle")).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(screen.getByTestId("show-my-dashboard-todos-toggle")).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("turning a shown block OFF PATCHes hide=true and optimistically unchecks", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({
      ok: true,
      json: async () => ({}),
    }));
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    const user = userEvent.setup();
    render(<MyDashboardVisibilityCard hideRoadmap={false} hideTodos={false} />);

    await user.click(screen.getByTestId("show-my-dashboard-roadmap-toggle"));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/user/profile",
        expect.objectContaining({ method: "PATCH" }),
      );
    });
    expect(bodyOf(fetchMock.mock.calls[0][1])).toEqual({ hideDashboardRoadmap: true });
    expect(screen.getByTestId("show-my-dashboard-roadmap-toggle")).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("turning a HIDDEN block ON PATCHes hide=false — the reversible un-hide path", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({
      ok: true,
      json: async () => ({}),
    }));
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    const user = userEvent.setup();
    render(<MyDashboardVisibilityCard hideRoadmap={false} hideTodos={true} />);

    // Todos block starts hidden (unchecked); clicking un-hides it.
    await user.click(screen.getByTestId("show-my-dashboard-todos-toggle"));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    expect(bodyOf(fetchMock.mock.calls[0][1])).toEqual({ hideDashboardTodos: false });
    expect(screen.getByTestId("show-my-dashboard-todos-toggle")).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("a NON-2xx save rolls the toggle back and surfaces an error toast", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 500,
      json: async () => ({ error: "Server said no" }),
    }));
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    const user = userEvent.setup();
    render(<MyDashboardVisibilityCard hideRoadmap={false} hideTodos={false} />);

    const toggle = screen.getByTestId("show-my-dashboard-roadmap-toggle");
    expect(toggle).toHaveAttribute("aria-checked", "true");
    await user.click(toggle);

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith("Server said no");
    });
    // Rolled BACK to the persisted (shown) state — never leaves a false "saved".
    await waitFor(() => {
      expect(screen.getByTestId("show-my-dashboard-roadmap-toggle")).toHaveAttribute(
        "aria-checked",
        "true",
      );
    });
  });

  it("a NETWORK REJECT rolls back and surfaces an error toast (no unhandled rejection)", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("network down");
    });
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    const user = userEvent.setup();
    render(<MyDashboardVisibilityCard hideRoadmap={false} hideTodos={false} />);

    const toggle = screen.getByTestId("show-my-dashboard-todos-toggle");
    await user.click(toggle);

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "Couldn't update your planner preference. Please try again.",
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId("show-my-dashboard-todos-toggle")).toHaveAttribute(
        "aria-checked",
        "true",
      );
    });
  });

  it("auto daily rows: undefined reads ON; turning it OFF PATCHes exactly { autoDailyRowsEnabled: false }", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({
      ok: true,
      json: async () => ({}),
    }));
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    const user = userEvent.setup();
    render(<MyDashboardVisibilityCard hideRoadmap={false} hideTodos={false} />);
    const toggle = screen.getByTestId("auto-daily-rows-toggle");
    expect(toggle).toHaveAttribute("aria-checked", "true");

    await user.click(toggle);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/user/profile");
    expect(bodyOf(fetchMock.mock.calls[0][1])).toEqual({ autoDailyRowsEnabled: false });
    expect(toggle).toHaveAttribute("aria-checked", "false");
  });

  it("auto daily rows: turning it back ON PATCHes true; a failed PATCH reverts it", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({
      ok: false,
      status: 500,
      json: async () => ({}),
    }));
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    const user = userEvent.setup();
    render(
      <MyDashboardVisibilityCard
        hideRoadmap={false}
        hideTodos={false}
        autoDailyRowsEnabled={false}
      />,
    );
    const toggle = screen.getByTestId("auto-daily-rows-toggle");
    expect(toggle).toHaveAttribute("aria-checked", "false");

    await user.click(toggle);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(bodyOf(fetchMock.mock.calls[0][1])).toEqual({ autoDailyRowsEnabled: true });
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "Couldn't update your planner preference. Please try again.",
      ),
    );
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"));
  });

  // ── Per-field in-flight isolation (the scalar→Set fix) ──────────────────
  // A scalar `savingField` meant toggling the SECOND row while the FIRST was
  // still saving overwrote the marker, re-enabled the first control mid-flight,
  // and let either request's `finally` clear the other's marker — so two
  // PATCHes for the SAME field could race and the older one persist last.

  it("(a) toggle A then B while A's PATCH is pending → both disabled independently, each PATCHes once, final UI matches both responses", async () => {
    const calls: { body: unknown; d: Deferred<ResponseLike> }[] = [];
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      const d = deferred<ResponseLike>();
      calls.push({ body: bodyOf(init), d });
      return d.promise;
    });
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    const user = userEvent.setup();
    render(<MyDashboardVisibilityCard hideRoadmap={false} hideTodos={false} />);
    const roadmap = screen.getByTestId("show-my-dashboard-roadmap-toggle");
    const todos = screen.getByTestId("show-my-dashboard-todos-toggle");

    // Toggle A (roadmap) OFF → PATCH hide=true, held pending.
    await user.click(roadmap);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    // A is disabled while pending; B stays independently usable.
    expect(roadmap).toBeDisabled();
    expect(todos).not.toBeDisabled();

    // Toggle B (todos) OFF while A is still in flight → its own PATCH fires.
    await user.click(todos);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(todos).toBeDisabled();
    // A must STILL be disabled — a scalar marker would have been overwritten
    // by B and re-enabled A's control mid-flight.
    expect(roadmap).toBeDisabled();

    // Resolve both PATCHes.
    await act(async () => {
      calls[0].d.resolve({ ok: true, json: async () => ({}) });
      calls[1].d.resolve({ ok: true, json: async () => ({}) });
    });

    // Both markers cleared → both re-enabled; UI reflects both responses (hidden).
    await waitFor(() => {
      expect(roadmap).not.toBeDisabled();
      expect(todos).not.toBeDisabled();
    });
    expect(roadmap).toHaveAttribute("aria-checked", "false");
    expect(todos).toHaveAttribute("aria-checked", "false");
    // Exactly one PATCH per field, with the correct body each.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(calls[0].body).toEqual({ hideDashboardRoadmap: true });
    expect(calls[1].body).toEqual({ hideDashboardTodos: true });
  });

  it("(b) rapid double-toggle of the SAME field is a no-op while pending → exactly one PATCH", async () => {
    const calls: Deferred<ResponseLike>[] = [];
    const fetchMock = vi.fn((_url: string, _init?: RequestInit) => {
      const d = deferred<ResponseLike>();
      calls.push(d);
      return d.promise;
    });
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    const user = userEvent.setup();
    render(<MyDashboardVisibilityCard hideRoadmap={false} hideTodos={false} />);
    const roadmap = screen.getByTestId("show-my-dashboard-roadmap-toggle");

    await user.click(roadmap);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(roadmap).toBeDisabled();

    // Second click while the first PATCH is still pending → ignored.
    await user.click(roadmap);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Resolve → re-enabled and toggle-able again (a fresh toggle fires anew).
    await act(async () => {
      calls[0].resolve({ ok: true, json: async () => ({}) });
    });
    await waitFor(() => expect(roadmap).not.toBeDisabled());
    await user.click(roadmap);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });

  it("(c) A's failure while B is pending → A's error surfaces + A reverts, B unaffected", async () => {
    const byField: { a?: Deferred<ResponseLike>; b?: Deferred<ResponseLike> } = {};
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      const body = bodyOf(init) as Record<string, boolean>;
      const d = deferred<ResponseLike>();
      if (body.hideDashboardRoadmap !== undefined) byField.a = d;
      else byField.b = d;
      return d.promise;
    });
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    const user = userEvent.setup();
    render(<MyDashboardVisibilityCard hideRoadmap={false} hideTodos={false} />);
    const roadmap = screen.getByTestId("show-my-dashboard-roadmap-toggle");
    const todos = screen.getByTestId("show-my-dashboard-todos-toggle");

    await user.click(roadmap); // A OFF, pending
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await user.click(todos); // B OFF, pending
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    // Both optimistically OFF (unchecked).
    expect(roadmap).toHaveAttribute("aria-checked", "false");
    expect(todos).toHaveAttribute("aria-checked", "false");

    // A fails with a non-2xx.
    await act(async () => {
      byField.a?.resolve({
        ok: false,
        status: 500,
        json: async () => ({ error: "A failed" }),
      });
    });

    // A's error toast fires and A reverts to shown + re-enables.
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("A failed"));
    await waitFor(() =>
      expect(roadmap).toHaveAttribute("aria-checked", "true"),
    );
    expect(roadmap).not.toBeDisabled();

    // B is UNAFFECTED by A's failure: still pending, still disabled, still OFF.
    expect(todos).toBeDisabled();
    expect(todos).toHaveAttribute("aria-checked", "false");
    expect(toastError).toHaveBeenCalledTimes(1);

    // Resolve B success → B stays OFF and re-enables; still just one error.
    await act(async () => {
      byField.b?.resolve({ ok: true, json: async () => ({}) });
    });
    await waitFor(() => expect(todos).not.toBeDisabled());
    expect(todos).toHaveAttribute("aria-checked", "false");
    expect(toastError).toHaveBeenCalledTimes(1);
  });
});
