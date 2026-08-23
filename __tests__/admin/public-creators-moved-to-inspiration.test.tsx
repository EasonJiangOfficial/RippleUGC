// @vitest-environment jsdom
/**
 * "Public Creators" lives on the Inspiration tab, not the Stats tab.
 *
 * Owner, 2026-08-20: "why is this on stats page on admin panel it should be
 * combined into the inspiration page". This pins BOTH halves of that move —
 * the block arrives on Inspiration AND leaves Stats — because a half-done
 * move (rendered twice, or rendered nowhere) is the failure mode, and neither
 * half is visible from the other file.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import AdminInspirationTab from "@/app/admin/components/AdminInspirationTab";
import AdminStatsTab from "@/app/admin/components/AdminStatsTab";

const INSPIRATION = {
  stats: {
    totalCreators: 639,
    totalVideos: 22786,
    recentlyScraped: 412,
    withErrors: 187,
    igCreators: 326,
    ttCreators: 195,
    campaignsUsingInspiration: 221,
  },
  creators: [],
};

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/admin/inspiration")) {
        return new Response(JSON.stringify(INSPIRATION), { status: 200 });
      }
      // Every other admin probe this tab makes: empty but well-formed.
      return new Response(JSON.stringify({}), { status: 200 });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Public Creators placement", () => {
  it("renders on the Inspiration tab, with its authoring tools", async () => {
    render(<AdminInspirationTab />);
    expect(await screen.findByText("Public Creators")).toBeInTheDocument();
    expect(screen.getByText("Add Public Creator")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Refresh All Creators/i }),
    ).toBeInTheDocument();
    // The corpus counters came across too, not just the form.
    await waitFor(() => expect(screen.getByText("639")).toBeInTheDocument());
    expect(screen.getByText("22786")).toBeInTheDocument();
  });

  it("is gone from the Stats tab, and leaves no hole behind", () => {
    const { container } = render(
      <AdminStatsTab
        stats={null}
        usageData={null}
        usageRange="30"
        usageLoading={false}
        deletingId={null}
        togglingPlanId={null}
        togglingAdminRoleId={null}
        togglingOnboardingId={null}
        currentUserId={null}
        onSetUsageRange={() => {}}
        onDeleteBrand={() => {}}
        onTogglePlan={() => {}}
        onToggleAdminRole={() => {}}
        onToggleOnboarding={() => {}}
      />,
    );
    expect(screen.queryByText("Add Public Creator")).toBeNull();
    expect(screen.queryByText(/Refresh All Creators/i)).toBeNull();
    expect(screen.queryByText(/Public Creators/i)).toBeNull();
    // "No hole": the tab still renders its own content rather than an empty
    // shell where the block used to be.
    expect(container.textContent).toMatch(/Service & API Usage/i);
  });
});
