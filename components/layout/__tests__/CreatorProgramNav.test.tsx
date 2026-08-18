// @vitest-environment jsdom
/**
 * CreatorProgramNav — the creator sidebar's per-program SECTIONS. Fetches
 * GET /api/creator/programs on mount and renders one labelled section per
 * COMMUNITY-orgType program (there is no member-facing surface for a brand
 * program yet — see the component/route docstrings), deep-linking into
 * /community-view/[communityId]?tab=... and omitting any tab the org
 * disabled via its roadmapEnabled/opportunitiesEnabled master toggle.
 *
 * It used to be a "Communities" super-header over per-program collapsible
 * dropdowns — a visible second nav bar under the real one. The super-header is
 * gone and the groups now use the sidebar's own heading pattern, led by the hat
 * ("Student · Acme" / "Owner · Acme"). The per-program COLLAPSE stays: each
 * heading is a real button with aria-expanded, the FIRST group is open by
 * default, the group owning the current route is always open, and the choice
 * persists under "ripple:program-nav-open".
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

let pathname = "/dashboard";
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
}));

/** Fold a group open/closed by clicking its heading button. */
function toggleGroup(heading: string) {
  screen.getByRole("button", { name: new RegExp(heading, "i") }).click();
}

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
  pathname = "/dashboard";
  window.localStorage.clear();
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

describe("CreatorProgramNav · section headings", () => {
  it("labels a joined program with the STUDENT hat and the org name, and adds no 'Communities' super-header", async () => {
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

    expect(await screen.findByText("Student · Creator Catalyst")).toBeTruthy();
    expect(screen.queryByText("Communities")).toBeNull();
  });

  it("gives each community its OWN labelled section, with no shared super-header", async () => {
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

    await screen.findByText("Student · Creator Catalyst");
    expect(screen.getByText("Student · Ripple Collective")).toBeTruthy();
    expect(screen.queryByText("Communities")).toBeNull();
  });

  it("renders NO heading at all when the creator has zero memberships (section hidden entirely)", async () => {
    stubPrograms([]);
    const { container } = render(<CreatorProgramNav />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByText(/Student ·/)).toBeNull();
    expect(container.firstChild).toBeNull();
  });
});

describe("CreatorProgramNav · community programs", () => {
  it("renders a labelled section for the org with every tab link visible, no expand click needed", async () => {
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

    expect(await screen.findByText("Student · Creator Catalyst")).toBeTruthy();
    expect(screen.getByRole("link", { name: /course/i }).getAttribute("href")).toBe(
      "/community-view/community-1?tab=course",
    );
    expect(
      screen.getByRole("link", { name: /opportunities/i }).getAttribute("href"),
    ).toBe("/community-view/community-1?tab=opportunities");
    expect(
      screen.getByRole("link", { name: /resources/i }).getAttribute("href"),
    ).toBe("/community-view/community-1?tab=resources");
    expect(screen.queryByRole("link", { name: /members/i })).toBeNull();
    expect(screen.getByRole("link", { name: /roadmap/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /to-dos/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /weekly goals/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /dashboard/i })).toBeTruthy();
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

    await screen.findByText("Student · Creator Catalyst");
    await waitFor(() =>
      expect(screen.getByRole("link", { name: /resources/i })).toBeTruthy(),
    );
    expect(screen.queryByRole("link", { name: /to-dos/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /weekly goals/i })).toBeNull();
    expect(screen.getByRole("link", { name: /roadmap/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /course/i })).toBeTruthy();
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

    await screen.findByText("Student · Creator Catalyst");
    expect(screen.queryByRole("link", { name: /roadmap/i })).toBeNull();
    expect(screen.getByRole("link", { name: /resources/i })).toBeTruthy();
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

    await screen.findByText("Student · Creator Catalyst");
    expect(screen.queryByRole("link", { name: /opportunities/i })).toBeNull();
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

    await screen.findByText("Student · Creator Catalyst");
    // The deep link goes with the tab — otherwise the sidebar would keep
    // pointing `?tab=course` at a tab bar that no longer has it.
    expect(screen.queryByRole("link", { name: /course/i })).toBeNull();
    expect(screen.getByRole("link", { name: /resources/i })).toBeTruthy();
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

    await screen.findByText("Student · Creator Catalyst");
    expect(screen.getByRole("link", { name: /course/i })).toBeTruthy();
  });

  it("renders one section per program, each with its own tab links", async () => {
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

    await screen.findByText("Student · Creator Catalyst");
    expect(screen.getByText("Student · Ripple Collective")).toBeTruthy();
    // Only the first group is open by default — expand the second so both
    // programs' own tab links are on screen at once.
    toggleGroup("Student · Ripple Collective");
    await waitFor(() =>
      expect(screen.getAllByRole("link", { name: /resources/i })).toHaveLength(2),
    );
    const resourceLinks = screen.getAllByRole("link", { name: /resources/i });
    expect(resourceLinks.map((l) => l.getAttribute("href")).sort()).toEqual([
      "/community-view/community-1?tab=resources",
      "/community-view/community-2?tab=resources",
    ]);
  });

  it("owner directive: each group folds — the heading is a real button with aria-expanded", async () => {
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

    await screen.findByText("Student · Creator Catalyst");
    const toggle = screen.getByRole("button", { name: /creator catalyst/i });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("link", { name: /resources/i })).toBeTruthy();

    toggle.click();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /creator catalyst/i }).getAttribute("aria-expanded")).toBe("false"),
    );
    // Folded: the heading survives, the ten tab rows do not.
    expect(screen.queryByRole("link", { name: /resources/i })).toBeNull();
    expect(screen.getByText("Student · Creator Catalyst")).toBeTruthy();
  });

  it("only the FIRST group is open by default — several orgs are not one flat wall", async () => {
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

    await screen.findByText("Student · Creator Catalyst");
    expect(
      screen.getByRole("button", { name: /creator catalyst/i }).getAttribute("aria-expanded"),
    ).toBe("true");
    expect(
      screen.getByRole("button", { name: /ripple collective/i }).getAttribute("aria-expanded"),
    ).toBe("false");
    // One org's rows, not two orgs' rows.
    expect(screen.getAllByRole("link", { name: /resources/i })).toHaveLength(1);
  });

  it("the group owning the CURRENT route is open even when it is not the first", async () => {
    pathname = "/community-view/community-2";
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

    await screen.findByText("Student · Ripple Collective");
    expect(
      screen.getByRole("button", { name: /ripple collective/i }).getAttribute("aria-expanded"),
    ).toBe("true");
    // Its own tab links are on screen, not folded away.
    expect(
      screen
        .getAllByRole("link", { name: /resources/i })
        .map((l) => l.getAttribute("href")),
    ).toContain("/community-view/community-2?tab=resources");
  });

  it("keeps the active group open even when the persisted state says it is closed", async () => {
    pathname = "/community-view/community-2";
    window.localStorage.setItem("ripple:program-nav-open", JSON.stringify([]));
    stubPrograms([
      {
        id: "community-2",
        name: "Ripple Collective",
        orgType: "COMMUNITY",
        roadmapEnabled: true,
        opportunitiesEnabled: true,
      },
    ]);
    render(<CreatorProgramNav />);

    await screen.findByText("Student · Ripple Collective");
    expect(screen.getByRole("link", { name: /resources/i })).toBeTruthy();
  });

  it("restores the persisted open groups instead of the default", async () => {
    window.localStorage.setItem(
      "ripple:program-nav-open",
      JSON.stringify(["community-2:MEMBER"]),
    );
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

    await screen.findByText("Student · Creator Catalyst");
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /ripple collective/i }).getAttribute("aria-expanded"),
      ).toBe("true"),
    );
    expect(
      screen.getByRole("button", { name: /creator catalyst/i }).getAttribute("aria-expanded"),
    ).toBe("false");
  });

  it("writes the open groups to localStorage so the fold survives a reload", async () => {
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

    await screen.findByText("Student · Creator Catalyst");
    toggleGroup("Student · Creator Catalyst");
    await waitFor(() =>
      expect(window.localStorage.getItem("ripple:program-nav-open")).toBe("[]"),
    );
  });

  it("icon rail (collapsed): items stay, labels go sr-only, the heading becomes a plain rule", async () => {
    stubPrograms([
      {
        id: "community-1",
        name: "Creator Catalyst",
        orgType: "COMMUNITY",
        roadmapEnabled: true,
        opportunitiesEnabled: true,
      },
    ]);
    render(<CreatorProgramNav collapsed />);

    // The links survive the rail (they are icon rows with an aria-label), so
    // the program nav collapses WITH the sidebar instead of vanishing.
    // The rail names the ORG in the accessible name — several orgs stack the
    // same seven icons, so "Resources" alone would be ambiguous.
    const resources = await screen.findByRole("link", {
      name: "Resources · Creator Catalyst",
    });
    expect(resources.getAttribute("href")).toBe(
      "/community-view/community-1?tab=resources",
    );
    expect(screen.queryByText("Student · Creator Catalyst")).toBeNull();
    // No heading in a 64px rail means no chevron and nothing to fold — every
    // item stays reachable as an icon row.
    expect(screen.queryByRole("button", { name: /creator catalyst/i })).toBeNull();
    expect(screen.getByRole("link", { name: "Course · Creator Catalyst" })).toBeTruthy();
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
    await screen.findByText("Student · Creator Catalyst");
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
    expect(await screen.findByText("Student · Newly Joined Co")).toBeTruthy();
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
