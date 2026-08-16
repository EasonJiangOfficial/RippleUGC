// @vitest-environment jsdom
/**
 * CreatorProgramNav — the creator sidebar's per-program collapsible group
 * (leader-UX item 5, "creator program dropdown"). Fetches
 * GET /api/creator/programs on mount and renders one collapsible group per
 * COMMUNITY-orgType program (there is no member-facing surface for a brand
 * program yet — see the component/route docstrings), deep-linking into
 * /community-view/[communityId]?tab=... and omitting any tab the org
 * disabled via its roadmapEnabled/opportunitiesEnabled master toggle.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
}));

import { CreatorProgramNav } from "@/components/layout/CreatorProgramNav";

const fetchMock = vi.fn();

function stubPrograms(
  programs: Array<{
    id: string;
    name: string;
    orgType: string | null;
    roadmapEnabled: boolean;
    opportunitiesEnabled: boolean;
    /**
     * Added by the own-community sidebar fix: the route now tags every row
     * MEMBER | OWNER | STAFF. Every fixture in THIS file is a community the
     * creator JOINED, so it defaults to "MEMBER" here and each assertion below
     * is unchanged. Owner/staff rendering is covered separately in
     * CreatorProgramNav.relations.test.tsx.
     */
    relation?: string;
    /**
     * Per-block member visibility (owner, 2026-08-08). The route resolves the
     * Course block server-side and reports it as this boolean. Optional here so
     * every pre-existing fixture keeps meaning "nothing hidden" — the component
     * treats an absent value as enabled (fail open), so those assertions are
     * unchanged.
     */
    courseEnabled?: boolean;
    /**
     * Org-wide To-Dos + Weekly Goals MASTER toggle (owner, 2026-08-09).
     * Optional so every pre-existing fixture keeps meaning "enabled" — the
     * component treats an absent value as ON (fail open, and ON is the
     * requested default).
     */
    todosAndWeeklyGoalsEnabled?: boolean;
    membersEnabled?: boolean;
  }>,
) {
  const rows = programs.map((p) => ({ relation: "MEMBER", ...p }));
  fetchMock.mockImplementation((url: RequestInfo | URL) => {
    if (String(url).includes("/api/creator/programs")) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ programs: rows }),
      });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

describe("CreatorProgramNav · empty states", () => {
  it("renders nothing while loading and nothing after resolving to no programs (self-hides, no empty header)", async () => {
    stubPrograms([]);
    const { container } = render(<CreatorProgramNav />);
    expect(container.firstChild).toBeNull();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });

  it("renders nothing on a fetch failure (fail-silent empty)", async () => {
    fetchMock.mockRejectedValue(new Error("network"));
    const { container } = render(<CreatorProgramNav />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });
});

describe("CreatorProgramNav · Communities section header", () => {
  it("renders a 'Communities' section header above the per-community dropdowns", async () => {
    stubPrograms([
      {
        id: "community-1",
        name: "Creator Catalyst",
        orgType: "COMMUNITY",
        roadmapEnabled: true,
        opportunitiesEnabled: true,
      },
    ]);
    render(<CreatorProgramNav />);

    expect(await screen.findByText("Communities")).toBeTruthy();
    expect(screen.getByText("Creator Catalyst")).toBeTruthy();
  });

  it("renders exactly one 'Communities' header even with multiple community memberships", async () => {
    stubPrograms([
      {
        id: "community-1",
        name: "Creator Catalyst",
        orgType: "COMMUNITY",
        roadmapEnabled: true,
        opportunitiesEnabled: true,
      },
      {
        id: "community-2",
        name: "Ripple Collective",
        orgType: "COMMUNITY",
        roadmapEnabled: true,
        opportunitiesEnabled: true,
      },
    ]);
    render(<CreatorProgramNav />);

    await screen.findByText("Communities");
    expect(screen.getAllByText("Communities")).toHaveLength(1);
    expect(screen.getByText("Creator Catalyst")).toBeTruthy();
    expect(screen.getByText("Ripple Collective")).toBeTruthy();
  });

  it("renders NO 'Communities' header when the creator has zero memberships (section hidden entirely)", async () => {
    stubPrograms([]);
    const { container } = render(<CreatorProgramNav />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByText("Communities")).toBeNull();
    expect(container.firstChild).toBeNull();
  });
});

describe("CreatorProgramNav · community programs", () => {
  it("renders a collapsible group labeled with the org's name, expanded by default with its tab links", async () => {
    stubPrograms([
      {
        id: "community-1",
        name: "Creator Catalyst",
        orgType: "COMMUNITY",
        roadmapEnabled: true,
        opportunitiesEnabled: true,
      },
    ]);
    render(<CreatorProgramNav />);

    expect(await screen.findByText("Creator Catalyst")).toBeTruthy();
    const membersLink = screen.getByRole("link", { name: /members/i });
    expect(membersLink.getAttribute("href")).toBe(
      "/community-view/community-1?tab=members",
    );
    expect(screen.getByRole("link", { name: /course/i }).getAttribute("href")).toBe(
      "/community-view/community-1?tab=course",
    );
    expect(screen.getByRole("link", { name: /roadmap/i }).getAttribute("href")).toBe(
      "/community-view/community-1?tab=roadmap",
    );
    expect(
      screen.getByRole("link", { name: /opportunities/i }).getAttribute("href"),
    ).toBe("/community-view/community-1?tab=opportunities");
    // To-Dos + Weekly Goals are ON BY DEFAULT (owner, 2026-08-09) — this
    // fixture omits `todosAndWeeklyGoalsEnabled` entirely, which is the
    // fail-open path an older/cached /api/creator/programs payload takes, so
    // both deep links must be present. INVERTED, not deleted: these two lines
    // previously pinned the temporary 2026-08-08 hide. The OFF direction is
    // just below, and all four surfaces are covered in
    // components/community/__tests__/todos-weekly-goals-setting.test.tsx.
    expect(screen.getByRole("link", { name: /to-dos/i }).getAttribute("href")).toBe(
      "/community-view/community-1?tab=todos",
    );
    expect(
      screen.getByRole("link", { name: /weekly goals/i }).getAttribute("href"),
    ).toBe("/community-view/community-1?tab=weekly-goals");
  });

  it("omits BOTH the To-Dos and Weekly Goals tabs when the org's todosAndWeeklyGoalsEnabled master toggle is off", async () => {
    stubPrograms([
      {
        id: "community-1",
        name: "Creator Catalyst",
        orgType: "COMMUNITY",
        roadmapEnabled: true,
        opportunitiesEnabled: true,
        todosAndWeeklyGoalsEnabled: false,
      },
    ]);
    render(<CreatorProgramNav />);

    await screen.findByText("Creator Catalyst");
    await waitFor(() =>
      expect(screen.getByRole("link", { name: /members/i })).toBeTruthy(),
    );
    expect(screen.queryByRole("link", { name: /to-dos/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /weekly goals/i })).toBeNull();
    // Scoped: the tabs this setting does not govern stay.
    expect(screen.getByRole("link", { name: /roadmap/i })).toBeTruthy();
  });

  it("omits the Roadmap tab when the org's roadmapEnabled master toggle is off", async () => {
    stubPrograms([
      {
        id: "community-1",
        name: "Creator Catalyst",
        orgType: "COMMUNITY",
        roadmapEnabled: false,
        opportunitiesEnabled: true,
      },
    ]);
    render(<CreatorProgramNav />);

    await screen.findByText("Creator Catalyst");
    expect(screen.queryByRole("link", { name: /roadmap/i })).toBeNull();
    expect(screen.getByRole("link", { name: /members/i })).toBeTruthy();
  });

  it("omits the Opportunities tab when the org's opportunitiesEnabled master toggle is off", async () => {
    stubPrograms([
      {
        id: "community-1",
        name: "Creator Catalyst",
        orgType: "COMMUNITY",
        roadmapEnabled: true,
        opportunitiesEnabled: false,
      },
    ]);
    render(<CreatorProgramNav />);

    await screen.findByText("Creator Catalyst");
    expect(screen.queryByRole("link", { name: /opportunities/i })).toBeNull();
  });

  it("omits the Members tab when the org hid community analytics (membersEnabled=false)", async () => {
    stubPrograms([
      {
        id: "community-1",
        name: "Creator Catalyst",
        orgType: "COMMUNITY",
        roadmapEnabled: true,
        opportunitiesEnabled: true,
        membersEnabled: false,
      },
    ]);
    render(<CreatorProgramNav />);

    await screen.findByText("Creator Catalyst");
    expect(screen.queryByRole("link", { name: /members/i })).toBeNull();
    expect(screen.getByRole("link", { name: /course/i })).toBeTruthy();
  });

  it("omits the Course tab when the org hid the Course member BLOCK", async () => {
    stubPrograms([
      {
        id: "community-1",
        name: "Creator Catalyst",
        orgType: "COMMUNITY",
        roadmapEnabled: true,
        opportunitiesEnabled: true,
        courseEnabled: false,
      },
    ]);
    render(<CreatorProgramNav />);

    await screen.findByText("Creator Catalyst");
    // The deep link goes with the tab — otherwise the sidebar would keep
    // pointing `?tab=course` at a tab bar that no longer has it.
    expect(screen.queryByRole("link", { name: /course/i })).toBeNull();
    expect(screen.getByRole("link", { name: /members/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /roadmap/i })).toBeTruthy();
  });

  it("courseEnabled ABSENT (older payload) keeps the Course tab — fail open", async () => {
    stubPrograms([
      {
        id: "community-1",
        name: "Creator Catalyst",
        orgType: "COMMUNITY",
        roadmapEnabled: true,
        opportunitiesEnabled: true,
      },
    ]);
    render(<CreatorProgramNav />);

    await screen.findByText("Creator Catalyst");
    expect(screen.getByRole("link", { name: /course/i })).toBeTruthy();
  });

  it("renders one collapsible group per program, each with its own tab links", async () => {
    stubPrograms([
      {
        id: "community-1",
        name: "Creator Catalyst",
        orgType: "COMMUNITY",
        roadmapEnabled: true,
        opportunitiesEnabled: true,
      },
      {
        id: "community-2",
        name: "Ripple Collective",
        orgType: "COMMUNITY",
        roadmapEnabled: true,
        opportunitiesEnabled: true,
      },
    ]);
    render(<CreatorProgramNav />);

    await screen.findByText("Creator Catalyst");
    expect(screen.getByText("Ripple Collective")).toBeTruthy();
    const memberLinks = screen.getAllByRole("link", { name: /members/i });
    expect(memberLinks.map((l) => l.getAttribute("href")).sort()).toEqual([
      "/community-view/community-1?tab=members",
      "/community-view/community-2?tab=members",
    ]);
  });

  it("collapsing a program's header hides its tab links; expanding again shows them", async () => {
    stubPrograms([
      {
        id: "community-1",
        name: "Creator Catalyst",
        orgType: "COMMUNITY",
        roadmapEnabled: true,
        opportunitiesEnabled: true,
      },
    ]);
    render(<CreatorProgramNav />);

    await screen.findByText("Creator Catalyst");
    expect(screen.getByRole("link", { name: /members/i })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /creator catalyst/i }));
    expect(screen.queryByRole("link", { name: /members/i })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /creator catalyst/i }));
    expect(screen.getByRole("link", { name: /members/i })).toBeTruthy();
  });
});

describe("CreatorProgramNav · brand-org programs (no member surface yet)", () => {
  it("excludes a BRAND-orgType program from render entirely — community-only for now", async () => {
    stubPrograms([
      {
        id: "brand-1",
        name: "Axle",
        orgType: "BRAND",
        roadmapEnabled: true,
        opportunitiesEnabled: true,
      },
    ]);
    const { container } = render(<CreatorProgramNav />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByText("Axle")).toBeNull();
    expect(container.firstChild).toBeNull();
  });

  it("renders only the community program when the list is mixed brand+community", async () => {
    stubPrograms([
      {
        id: "brand-1",
        name: "Axle",
        orgType: "BRAND",
        roadmapEnabled: true,
        opportunitiesEnabled: true,
      },
      {
        id: "community-1",
        name: "Creator Catalyst",
        orgType: "COMMUNITY",
        roadmapEnabled: true,
        opportunitiesEnabled: true,
      },
    ]);
    render(<CreatorProgramNav />);
    await screen.findByText("Creator Catalyst");
    expect(screen.queryByText("Axle")).toBeNull();
  });
});

describe("CreatorProgramNav · refetch on ripple:creator-programs-refresh", () => {
  it("refetches /api/creator/programs and shows a newly-joined community without remounting (Sidebar persists across client navigation)", async () => {
    let call = 0;
    fetchMock.mockImplementation((url: RequestInfo | URL) => {
      if (!String(url).includes("/api/creator/programs")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
      }
      call += 1;
      // First mount: zero memberships. After the refresh event fires (e.g. an
      // invite-code join on the campaigns page), the endpoint now returns the
      // newly-joined community.
      const programs =
        call === 1
          ? []
          : [
              {
                id: "community-new",
                name: "Newly Joined Co",
                orgType: "COMMUNITY",
                roadmapEnabled: true,
                opportunitiesEnabled: true,
                relation: "MEMBER",
              },
            ];
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ programs }) });
    });

    const { container } = render(<CreatorProgramNav />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(container.firstChild).toBeNull();

    window.dispatchEvent(new CustomEvent("ripple:creator-programs-refresh"));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Newly Joined Co")).toBeTruthy();
    expect(screen.getByText("Communities")).toBeTruthy();
  });

  it("stops listening after unmount (no refetch, no state-update-on-unmounted-component warning path)", async () => {
    stubPrograms([]);
    const { unmount } = render(<CreatorProgramNav />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    unmount();
    window.dispatchEvent(new CustomEvent("ripple:creator-programs-refresh"));

    // Give any errant async work a tick, then confirm no second fetch fired.
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
