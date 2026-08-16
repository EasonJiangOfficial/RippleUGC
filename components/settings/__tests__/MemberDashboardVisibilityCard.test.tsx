// @vitest-environment jsdom
/**
 * MemberDashboardVisibilityCard — the org-level member-dashboard toggles.
 *
 * Pins the THIRD toggle added for community-wide analytics visibility
 * (`showMemberCommunityAnalytics`) alongside the existing roadmap/to-dos
 * toggles:
 *   - GET-on-mount hydrates ALL THREE toggles;
 *   - Save PATCHes all three, including showMemberCommunityAnalytics;
 *   - default is ON (analytics shown) when the field is absent.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemberDashboardVisibilityCard } from "../MemberDashboardVisibilityCard";

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: toastSuccess,
    error: toastError,
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

const ENDPOINT = "/api/community/settings";

function bodyOf(init?: RequestInit): Record<string, unknown> {
  return init?.body ? JSON.parse(init.body as string) : {};
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("MemberDashboardVisibilityCard — community analytics toggle", () => {
  it("hydrates all three toggles from GET (analytics OFF here)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        // The card reads GET via safeJson (res.text()); provide both.
        text: async () =>
          JSON.stringify({
            showMemberDashboardRoadmap: true,
            showMemberDashboardTodos: false,
            showMemberCommunityAnalytics: false,
          }),
        json: async () => ({
          showMemberDashboardRoadmap: true,
          showMemberDashboardTodos: false,
          showMemberCommunityAnalytics: false,
        }),
      })),
    );

    render(<MemberDashboardVisibilityCard endpoint={ENDPOINT} />);

    await waitFor(() =>
      expect(
        screen.getByTestId("show-member-community-analytics-toggle"),
      ).toHaveAttribute("aria-checked", "false"),
    );
    expect(
      screen.getByTestId("show-member-dashboard-roadmap-toggle"),
    ).toHaveAttribute("aria-checked", "true");
    expect(
      screen.getByTestId("show-member-dashboard-todos-toggle"),
    ).toHaveAttribute("aria-checked", "false");
  });

  it("lays description-heavy toggles in a single-column list, never 3-col", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        text: async () => JSON.stringify({}),
        json: async () => ({}),
      })),
    );
    render(<MemberDashboardVisibilityCard endpoint={ENDPOINT} />);
    await waitFor(() =>
      expect(screen.getByTestId("settings-toggle-grid")).toBeTruthy(),
    );
    const grid = screen.getByTestId("settings-toggle-grid");
    expect(grid.className).toContain("grid-cols-1");
    expect(grid.className).not.toContain("grid-cols-2");
    expect(grid.className).not.toContain("grid-cols-3");
  });

  it("defaults analytics ON when the field is absent (legacy payload)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        text: async () =>
          JSON.stringify({
            showMemberDashboardRoadmap: true,
            showMemberDashboardTodos: true,
          }),
      })),
    );

    render(<MemberDashboardVisibilityCard endpoint={ENDPOINT} />);
    await waitFor(() =>
      expect(
        screen.getByTestId("show-member-community-analytics-toggle"),
      ).toHaveAttribute("aria-checked", "true"),
    );
  });

  it("Save PATCHes showMemberCommunityAnalytics along with the other two", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        // PATCH response is read via res.json() directly.
        return { ok: true, json: async () => bodyOf(init) };
      }
      // GET is read via safeJson (res.text()).
      return {
        ok: true,
        text: async () =>
          JSON.stringify({
            showMemberDashboardRoadmap: true,
            showMemberDashboardTodos: true,
            showMemberCommunityAnalytics: true,
          }),
      };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<MemberDashboardVisibilityCard endpoint={ENDPOINT} />);
    await waitFor(() =>
      expect(
        screen.getByTestId("show-member-community-analytics-toggle"),
      ).toHaveAttribute("aria-checked", "true"),
    );

    // Turn analytics OFF, then Save.
    await userEvent.click(
      screen.getByTestId("show-member-community-analytics-toggle"),
    );
    await userEvent.click(screen.getByRole("button", { name: /save/i }));

    await waitFor(() => {
      const patch = fetchMock.mock.calls.find(
        ([, init]) => (init as RequestInit | undefined)?.method === "PATCH",
      );
      expect(patch).toBeTruthy();
      const sent = bodyOf(patch![1] as RequestInit);
      expect(sent).toHaveProperty("showMemberCommunityAnalytics", false);
      expect(sent).toHaveProperty("showMemberDashboardRoadmap");
      expect(sent).toHaveProperty("showMemberDashboardTodos");
    });
  });
});

describe("MemberDashboardVisibilityCard · disabled (owner-only, authorization-UX fix 2026-07-22)", () => {
  // All three fields are OWNER-only server-side on BOTH surfaces (the whole
  // brand route, and the community route's explicit owner-only allowlist).
  function stubGet() {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        text: async () =>
          JSON.stringify({
            showMemberDashboardRoadmap: true,
            showMemberDashboardTodos: true,
            showMemberCommunityAnalytics: true,
          }),
      })),
    );
  }

  it("owner (default): every toggle + Save enabled, no badge", async () => {
    stubGet();
    render(<MemberDashboardVisibilityCard endpoint={ENDPOINT} />);
    await waitFor(() =>
      expect(
        screen.getByTestId("show-member-dashboard-roadmap-toggle"),
      ).toHaveAttribute("aria-checked", "true"),
    );
    expect(
      screen.getByTestId("show-member-dashboard-roadmap-toggle"),
    ).not.toHaveAttribute("disabled");
    expect(screen.getByRole("button", { name: /save/i })).not.toBeDisabled();
    expect(screen.queryByText(/owner only/i)).toBeNull();
  });

  it("manager (disabled): every toggle + Save disabled, badge shown", async () => {
    stubGet();
    render(<MemberDashboardVisibilityCard endpoint={ENDPOINT} disabled />);
    await waitFor(() =>
      expect(
        screen.getByTestId("show-member-dashboard-roadmap-toggle"),
      ).toHaveAttribute("aria-checked", "true"),
    );
    expect(
      screen.getByTestId("show-member-dashboard-roadmap-toggle"),
    ).toBeDisabled();
    expect(
      screen.getByTestId("show-member-dashboard-todos-toggle"),
    ).toBeDisabled();
    expect(
      screen.getByTestId("show-member-community-analytics-toggle"),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: /save/i })).toBeDisabled();
    expect(screen.getByText(/owner only/i)).toBeTruthy();
  });

  it("manager: never issues a PATCH even if Save is force-clicked", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      text: async () =>
        JSON.stringify({
          showMemberDashboardRoadmap: true,
          showMemberDashboardTodos: true,
          showMemberCommunityAnalytics: true,
        }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    render(<MemberDashboardVisibilityCard endpoint={ENDPOINT} disabled />);
    await waitFor(() =>
      expect(
        screen.getByTestId("show-member-dashboard-roadmap-toggle"),
      ).toHaveAttribute("aria-checked", "true"),
    );
    fetchMock.mockClear();

    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
