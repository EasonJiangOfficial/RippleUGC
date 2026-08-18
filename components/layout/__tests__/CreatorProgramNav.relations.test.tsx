// @vitest-environment jsdom
/**
 * CreatorProgramNav · what each `relation` renders.
 *
 * The owner's rule, verbatim: *"I should be able to [see my own community],
 * whereas as a part of the team I shouldn't see it on the sidebar."*
 *
 *   MEMBER (joined) -> a "Student · <name>" group of tab deep links
 *   OWNER  (created) -> an "Owner · <name>" group: Leader dashboard +
 *                       Student view (the dashboard link drops when the
 *                       sidebar already renders that org's leader nav)
 *   STAFF  (helping run) -> a "Team · <name>" group with the workspace home,
 *                       dropped entirely when the sidebar already renders that
 *                       org's workspace nav (hasLeaderNav) — which is the real
 *                       app's normal case, so a staffed org still adds no
 *                       duplicate there.
 *
 * A person can hold SEVERAL of these to one org at once, and each gets its own
 * group (owner: "if im an owner and student I should be able to see both views
 * ... or team member or student").
 *
 * The OWNER row deliberately does NOT get the tab deep links: a founder holds no
 * BrandMembership in their own community, so /community-view/[id]?tab=… would
 * 404 for them. "Never a dead link" is the property under test.
 *
 * Each group is collapsible and the FIRST one is open by default, so the
 * single-program fixtures below render their items without a click. Fold
 * behaviour itself is covered in CreatorProgramNav.test.tsx.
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
  it("renders a JOINED community with its member-view tab links under a Student heading", async () => {
    stubPrograms([program({ relation: "MEMBER" })]);
    render(<CreatorProgramNav />);
    expect(await screen.findByText("Student · Creator Catalyst")).toBeTruthy();
    const course = screen.getByText("Course").closest("a");
    expect(course?.getAttribute("href")).toBe("/community-view/community-1?tab=course");
    expect(screen.getByText("Resources").closest("a")?.getAttribute("href")).toBe(
      "/community-view/community-1?tab=resources",
    );
    expect(screen.queryByText("Members")).toBeNull();
    expect(screen.queryByText("Student view")).toBeNull();
    expect(screen.queryByText("Owner · Creator Catalyst")).toBeNull();
  });

  it("renders an OWNED community under an Owner heading, with the leader dashboard and Student view", async () => {
    stubPrograms([program({ relation: "OWNER" })]);
    render(<CreatorProgramNav />);
    expect(await screen.findByText("Owner · Creator Catalyst")).toBeTruthy();
    expect(
      screen.getByText("Leader dashboard").closest("a")?.getAttribute("href"),
    ).toBe("/community/dashboard");
    expect(screen.getByText("Student view")).toBeTruthy();
  });

  it("drops the OWNED community's Leader dashboard when the sidebar already renders that leader nav (no duplicate row)", async () => {
    stubPrograms([program({ relation: "OWNER" })]);
    render(<CreatorProgramNav hasLeaderNav />);
    expect(await screen.findByText("Owner · Creator Catalyst")).toBeTruthy();
    expect(screen.queryByText("Leader dashboard")).toBeNull();
    // Student view is the entry the leader nav does NOT already carry.
    expect(screen.getByText("Student view")).toBeTruthy();
  });

  it("a person who is BOTH a member and an owner of DIFFERENT orgs gets one labelled section per hat", async () => {
    stubPrograms([
      program({ id: "joined", name: "Joined Co", relation: "MEMBER" }),
      program({ id: "owned", name: "My Community", relation: "OWNER" }),
    ]);
    render(<CreatorProgramNav />);
    expect(await screen.findByText("Student · Joined Co")).toBeTruthy();
    expect(screen.getByText("Owner · My Community")).toBeTruthy();
  });

  it("does NOT give an OWNED community the member tab deep links (they would 404 — no membership)", async () => {
    stubPrograms([program({ relation: "OWNER" })]);
    render(<CreatorProgramNav />);
    await screen.findByText("Owner · Creator Catalyst");
    for (const label of ["Members", "Course", "Roadmap", "Opportunities", "Resources", "To-Dos", "Weekly Goals"]) {
      expect(screen.queryByText(label)).toBeNull();
    }
  });

  it("gives a STAFF-only community a Team group with the workspace home", async () => {
    stubPrograms([program({ relation: "STAFF" })]);
    render(<CreatorProgramNav />);
    expect(await screen.findByText("Team · Creator Catalyst")).toBeTruthy();
    expect(
      screen.getByText("Team workspace").closest("a")?.getAttribute("href"),
    ).toBe("/community/dashboard");
    // A non-owner seat holds no BrandMembership, so no member deep link may
    // appear — it would 404 exactly as it would for an owner.
    for (const label of ["Course", "Roadmap", "Opportunities", "Resources", "To-Dos", "Weekly Goals", "Student view"]) {
      expect(screen.queryByText(label)).toBeNull();
    }
  });

  it("HIDES a STAFF-only community when the sidebar already renders that org's workspace nav (no duplicate)", async () => {
    stubPrograms([program({ relation: "STAFF" })]);
    const { container } = render(<CreatorProgramNav hasLeaderNav />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    // The group would have had exactly one row and that row is already on
    // screen above, so the whole group goes — never a bare heading.
    expect(screen.queryByText(/Creator Catalyst/)).toBeNull();
    expect(container.firstChild).toBeNull();
  });

  it("shows owned + joined + staffed together, one group each", async () => {
    stubPrograms([
      program({ id: "joined", name: "Joined Co", relation: "MEMBER" }),
      program({ id: "owned", name: "My Community", relation: "OWNER" }),
      program({ id: "staffed", name: "Someone Elses", relation: "STAFF" }),
    ]);
    render(<CreatorProgramNav />);
    expect(await screen.findByText("Student · Joined Co")).toBeTruthy();
    expect(screen.getByText("Owner · My Community")).toBeTruthy();
    expect(screen.getByText("Team · Someone Elses")).toBeTruthy();
  });

  it("OWNER + MEMBER of the SAME org gets BOTH groups, each with its own rows", async () => {
    stubPrograms([
      program({ relation: "MEMBER", relations: ["MEMBER", "OWNER"] }),
    ]);
    render(<CreatorProgramNav />);
    // Student group first (rank order), open by default, with its tab links.
    expect(await screen.findByText("Student · Creator Catalyst")).toBeTruthy();
    expect(screen.getByText("Owner · Creator Catalyst")).toBeTruthy();
    expect(
      screen.getByText("Course").closest("a")?.getAttribute("href"),
    ).toBe("/community-view/community-1?tab=course");
    // The owner group is folded by default; open it and check ITS rows.
    screen.getByRole("button", { name: /Owner · Creator Catalyst/i }).click();
    await waitFor(() => expect(screen.getByText("Student view")).toBeTruthy());
    expect(
      screen.getByText("Leader dashboard").closest("a")?.getAttribute("href"),
    ).toBe("/community/dashboard");
  });

  it("STAFF + MEMBER of the SAME org gets BOTH groups", async () => {
    stubPrograms([
      program({ relation: "MEMBER", relations: ["MEMBER", "STAFF"] }),
    ]);
    render(<CreatorProgramNav />);
    expect(await screen.findByText("Student · Creator Catalyst")).toBeTruthy();
    expect(screen.getByText("Team · Creator Catalyst")).toBeTruthy();
    screen.getByRole("button", { name: /Team · Creator Catalyst/i }).click();
    await waitFor(() => expect(screen.getByText("Team workspace")).toBeTruthy());
  });

  it("no group offers a link its relation cannot open", async () => {
    stubPrograms([
      program({ relation: "MEMBER", relations: ["MEMBER", "OWNER", "STAFF"] }),
    ]);
    render(<CreatorProgramNav />);
    await screen.findByText("Student · Creator Catalyst");
    for (const name of [/Owner · Creator Catalyst/i, /Team · Creator Catalyst/i]) {
      screen.getByRole("button", { name }).click();
    }
    await waitFor(() => expect(screen.getByText("Student view")).toBeTruthy());
    // The ONLY /community-view deep links on screen belong to the MEMBER group;
    // owner and staff hold no membership, so they get none.
    const memberLinks = screen
      .getAllByRole("link")
      .map((a) => a.getAttribute("href") ?? "")
      .filter((h) => h.startsWith("/community-view/"));
    expect(memberLinks.length).toBe(
      screen.getAllByRole("link", { name: /course|roadmap|opportunities|to-dos|weekly goals|resources|dashboard/i })
        .filter((a) => (a.getAttribute("href") ?? "").startsWith("/community-view/")).length,
    );
    expect(memberLinks.every((h) => h.startsWith("/community-view/community-1?tab="))).toBe(true);
  });

  it("keeps a duplicated relation from producing a duplicated group", async () => {
    stubPrograms([
      program({ relation: "OWNER", relations: ["OWNER", "OWNER"] }),
    ]);
    render(<CreatorProgramNav />);
    await screen.findByText("Owner · Creator Catalyst");
    expect(screen.getAllByText("Owner · Creator Catalyst")).toHaveLength(1);
  });

  it("drops BRAND-orgType rows (no member-facing surface exists for them)", async () => {
    stubPrograms([program({ orgType: "BRAND", relation: "OWNER", name: "Axle" })]);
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
    expect(await screen.findByText("Student · Creator Catalyst")).toBeTruthy();
    expect(screen.queryByText(/SOMETHING_NEW/)).toBeNull();
    expect(screen.getAllByRole("button", { name: /Creator Catalyst/i })).toHaveLength(1);
  });

  it("omits tabs the org has switched off, for a joined community", async () => {
    stubPrograms([
      program({ relation: "MEMBER", roadmapEnabled: false, opportunitiesEnabled: false }),
    ]);
    render(<CreatorProgramNav />);
    await screen.findByText("Student · Creator Catalyst");
    expect(screen.queryByText("Roadmap")).toBeNull();
    expect(screen.queryByText("Opportunities")).toBeNull();
    expect(screen.queryByText("Members")).toBeNull();
    expect(screen.getByText("Course")).toBeTruthy();
    expect(screen.getByText("Resources")).toBeTruthy();
  });

  it("Student view POSTs the start route for THAT community and follows the returned redirect", async () => {
    const assign = vi.fn();
    Object.defineProperty(window, "location", {
      value: { assign },
      writable: true,
    });
    fetchMock.mockImplementation((url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/api/creator/programs")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ programs: [program({ id: "owned-9", relation: "OWNER" })] }),
        });
      }
      if (u === "/api/community/owned-9/student-view" && init?.method === "POST") {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ ok: true, redirect: "/community-view/owned-9" }),
        });
      }
      return Promise.resolve({ ok: false, json: () => Promise.resolve({}) });
    });

    render(<CreatorProgramNav />);
    const btn = await screen.findByText("Student view");
    btn.click();

    await waitFor(() => expect(assign).toHaveBeenCalledWith("/community-view/owned-9"));
  });

  it("renders nothing at all when the fetch fails (fail-silent empty)", async () => {
    fetchMock.mockRejectedValue(new Error("network"));
    const { container } = render(<CreatorProgramNav />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });
});
