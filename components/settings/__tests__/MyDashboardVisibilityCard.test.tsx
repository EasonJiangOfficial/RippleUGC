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
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MyDashboardVisibilityCard } from "../MyDashboardVisibilityCard";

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
        "Couldn't update your dashboard preference — please try again.",
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId("show-my-dashboard-todos-toggle")).toHaveAttribute(
        "aria-checked",
        "true",
      );
    });
  });
});
