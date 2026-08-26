// @vitest-environment jsdom
/**
 * CreatorProgramNav · what each `relation` renders.
 *
 * The ORG is the top level: one collapsible menu per community, with a role
 * sub-heading INSIDE it per relation the viewer holds (owner: *"I should be one
 * dropdown with sub categories within"*). A lone relation renders no
 * sub-heading.
 *
 *   MEMBER (joined)      -> that community's member-view tab deep links
 *   STAFF  (helping run) -> a "Team workspace" row, dropped entirely when the
 *                           sidebar already renders that org's workspace nav
 *                           (hasLeaderNav) — the real app's normal case, so a
 *                           staffed org adds no duplicate there
 *   OWNER  (created)     -> NOTHING. An owned org is already represented by the
 *                           community WORKSPACE nav in Sidebar.tsx; a second
 *                           "Owner ·" dropdown beside it is the duplication the
 *                           owner objected to (*"owner view shuold Not be
 *                           separate. I don't know why you did that."*). The
 *                           read-only "Student view" preview that used to live
 *                           there moved to the leader dashboard header
 *                           (components/community/StudentViewLauncher.tsx) —
 *                           it was the only entry point, so it was relocated,
 *                           not deleted.
 *
 * "Never a dead link" is still the property under test: no group may offer a
 * /community-view deep link to a viewer holding no BrandMembership.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard" }));

import { CreatorProgramNav } from "@/components/layout/CreatorProgramNav";

const fetchMock = vi.fn();

function program(overrides: Record<string, unknown> = {}) {
  return {
    id: "community-1",
    name: "Creator Catalyst",
    orgType: "COMMUNITY",
    roadmapEnabled: true,
    opportunitiesEnabled: true,
    relation: "MEMBER",
    ...overrides,
  };
}

function stubPrograms(programs: unknown[]) {
  fetchMock.mockImplementation((url: RequestInfo | URL) => {
    if (String(url).includes("/api/creator/programs")) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ programs }) });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  window.localStorage.clear();
});

describe("CreatorProgramNav · relation rendering", () => {
  it("renders a JOINED community as ONE org menu with its member-view tab links", async () => {
    stubPrograms([program({ relation: "MEMBER" })]);
    render(<CreatorProgramNav />);
    expect(await screen.findByRole("button", { name: /Creator Catalyst/i })).toBeTruthy();
    expect(screen.getByText("Course").closest("a")?.getAttribute("href")).toBe(
      "/community-view/community-1?tab=course",
    );
    expect(screen.getByText("Resources").closest("a")?.getAttribute("href")).toBe(
      "/community-view/community-1?tab=resources",
    );
    expect(screen.queryByText("Members")).toBeNull();
    expect(screen.queryByText("Student view")).toBeNull();
    // One relation, so no redundant sub-heading over the whole list.
    expect(screen.queryByText("Student")).toBeNull();
  });

  it("renders NOTHING for a community the viewer only OWNS — the workspace nav already is that view", async () => {
    stubPrograms([program({ relation: "OWNER" })]);
    const { container } = render(<CreatorProgramNav />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByText(/Creator Catalyst/)).toBeNull();
    expect(screen.queryByText("Owner")).toBeNull();
    expect(screen.queryByText("Leader dashboard")).toBeNull();
    expect(screen.queryByText("Student view")).toBeNull();
    expect(container.firstChild).toBeNull();
  });

  it("an OWNER + MEMBER of the SAME org sees it ONCE, as their student menu — no duplicate owner dropdown", async () => {
    stubPrograms([program({ relation: "MEMBER", relations: ["MEMBER", "OWNER"] })]);
    render(<CreatorProgramNav />);
    // Exactly one menu for the org, not two sibling menus.
    expect(
      await screen.findAllByRole("button", { name: /Creator Catalyst/i }),
    ).toHaveLength(1);
    expect(screen.getByText("Course").closest("a")?.getAttribute("href")).toBe(
      "/community-view/community-1?tab=course",
    );
    expect(screen.queryByText("Owner")).toBeNull();
    expect(screen.queryByText("Leader dashboard")).toBeNull();
    expect(screen.queryByText("Student view")).toBeNull();
    // The owned side contributes no sub-section, so no sub-heading either.
    expect(screen.queryByText("Student")).toBeNull();
  });

  it("gives a STAFF-only community a menu with the workspace home", async () => {
    stubPrograms([program({ relation: "STAFF" })]);
    render(<CreatorProgramNav />);
    expect(await screen.findByRole("button", { name: /Creator Catalyst/i })).toBeTruthy();
    expect(
      screen.getByText("Team workspace").closest("a")?.getAttribute("href"),
    ).toBe("/community/dashboard");
    // A non-owner seat holds no BrandMembership, so no member deep link may
    // appear — it would 404.
    for (const label of ["Course", "Roadmap", "Opportunities", "Resources", "To-Dos", "Weekly Goals", "Student view"]) {
      expect(screen.queryByText(label)).toBeNull();
    }
  });

  it("HIDES a STAFF-only community when the sidebar already renders that org's workspace nav (no duplicate)", async () => {
    stubPrograms([program({ relation: "STAFF" })]);
    const { container } = render(<CreatorProgramNav hasLeaderNav />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    // The menu would have had exactly one row and that row is already on screen
    // above, so the whole org goes — never a bare heading.
    expect(screen.queryByText(/Creator Catalyst/)).toBeNull();
    expect(container.firstChild).toBeNull();
  });

  it("STAFF + MEMBER of the SAME org is ONE menu with TWO role sub-sections, not two menus", async () => {
    stubPrograms([program({ relation: "MEMBER", relations: ["MEMBER", "STAFF"] })]);
    render(<CreatorProgramNav />);
    // One org row.
    expect(
      await screen.findAllByRole("button", { name: /Creator Catalyst/i }),
    ).toHaveLength(1);
    // Two sub-headings INSIDE it, in rank order, each over its own rows.
    expect(screen.getByText("Student")).toBeTruthy();
    expect(screen.getByText("Team")).toBeTruthy();
    expect(screen.getByText("Course").closest("a")?.getAttribute("href")).toBe(
      "/community-view/community-1?tab=course",
    );
    expect(
      screen.getByText("Team workspace").closest("a")?.getAttribute("href"),
    ).toBe("/community/dashboard");
  });

  it("the hasLeaderNav dedupe still drops the Team sub-section, leaving the student menu intact", async () => {
    stubPrograms([program({ relation: "MEMBER", relations: ["MEMBER", "STAFF"] })]);
    render(<CreatorProgramNav hasLeaderNav />);
    expect(await screen.findByRole("button", { name: /Creator Catalyst/i })).toBeTruthy();
    expect(screen.queryByText("Team workspace")).toBeNull();
    expect(screen.getByText("Course")).toBeTruthy();
    // Down to one sub-section, so the sub-heading goes with it.
    expect(screen.queryByText("Team")).toBeNull();
    expect(screen.queryByText("Student")).toBeNull();
  });

  it("a person who is a member of one org and staff of another gets one menu each", async () => {
    stubPrograms([
      program({ id: "joined", name: "Joined Co", relation: "MEMBER" }),
      program({ id: "staffed", name: "Someone Elses", relation: "STAFF" }),
    ]);
    render(<CreatorProgramNav />);
    expect(await screen.findByRole("button", { name: /Joined Co/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Someone Elses/i })).toBeTruthy();
  });

  it("no menu offers a link its relation cannot open", async () => {
    stubPrograms([
      program({ relation: "MEMBER", relations: ["MEMBER", "OWNER", "STAFF"] }),
    ]);
    render(<CreatorProgramNav />);
    await screen.findByRole("button", { name: /Creator Catalyst/i });
    // The ONLY /community-view deep links on screen belong to the MEMBER
    // sub-section; owner and staff hold no membership, so they get none.
    const memberLinks = screen
      .getAllByRole("link")
      .map((a) => a.getAttribute("href") ?? "")
      .filter((h) => h.startsWith("/community-view/"));
    expect(memberLinks.length).toBeGreaterThan(0);
    expect(memberLinks.every((h) => h.startsWith("/community-view/community-1?tab="))).toBe(true);
    expect(screen.queryByText("Student view")).toBeNull();
  });

  it("keeps a duplicated relation from producing a duplicated sub-section", async () => {
    stubPrograms([program({ relation: "STAFF", relations: ["STAFF", "STAFF"] })]);
    render(<CreatorProgramNav />);
    await screen.findByRole("button", { name: /Creator Catalyst/i });
    expect(screen.getAllByText("Team workspace")).toHaveLength(1);
  });

  it("drops BRAND-orgType rows (no member-facing surface exists for them)", async () => {
    stubPrograms([program({ orgType: "BRAND", relation: "MEMBER", name: "Axle" })]);
    render(<CreatorProgramNav />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByText(/Axle/)).toBeNull();
  });

  it("fails CLOSED on an unrecognized relation (never renders it as a member row)", async () => {
    stubPrograms([program({ relation: "SOMETHING_NEW" })]);
    render(<CreatorProgramNav />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByText(/Creator Catalyst/)).toBeNull();
  });

  it("drops an unrecognized entry from `relations` while keeping the valid ones", async () => {
    stubPrograms([
      program({ relation: "MEMBER", relations: ["MEMBER", "SOMETHING_NEW"] }),
    ]);
    render(<CreatorProgramNav />);
    expect(await screen.findByRole("button", { name: /Creator Catalyst/i })).toBeTruthy();
    expect(screen.queryByText(/SOMETHING_NEW/)).toBeNull();
    expect(screen.getAllByRole("button", { name: /Creator Catalyst/i })).toHaveLength(1);
  });

  it("omits tabs the org has switched off, for a joined community", async () => {
    stubPrograms([
      program({ relation: "MEMBER", roadmapEnabled: false, opportunitiesEnabled: false }),
    ]);
    render(<CreatorProgramNav />);
    await screen.findByRole("button", { name: /Creator Catalyst/i });
    expect(screen.queryByText("Roadmap")).toBeNull();
    expect(screen.queryByText("Opportunities")).toBeNull();
    expect(screen.queryByText("Members")).toBeNull();
    expect(screen.getByText("Course")).toBeTruthy();
    expect(screen.getByText("Resources")).toBeTruthy();
  });

  it("renders nothing at all when the fetch fails (fail-silent empty)", async () => {
    fetchMock.mockRejectedValue(new Error("network"));
    const { container } = render(<CreatorProgramNav />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });
});
