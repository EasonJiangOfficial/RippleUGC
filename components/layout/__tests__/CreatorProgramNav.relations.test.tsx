// @vitest-environment jsdom
/**
 * CreatorProgramNav · what each `relation` renders.
 *
 * The owner's rule, verbatim: *"I should be able to [see my own community],
 * whereas as a part of the team I shouldn't see it on the sidebar."*
 *
 *   MEMBER (joined) -> a "Student · <name>" section of tab deep links
 *   OWNER  (created) -> an "Owner · <name>" section: Leader dashboard +
 *                       Student view (the dashboard link drops when the
 *                       sidebar already renders that org's leader nav)
 *   STAFF  (helping run) -> nothing at all
 *
 * The OWNER row deliberately does NOT get the tab deep links: a founder holds no
 * BrandMembership in their own community, so /community-view/[id]?tab=… would
 * 404 for them. "Never a dead link" is the property under test.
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

  it("HIDES a STAFF-only community entirely — no row, no heading", async () => {
    stubPrograms([program({ relation: "STAFF" })]);
    const { container } = render(<CreatorProgramNav />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByText(/Creator Catalyst/)).toBeNull();
    expect(container.firstChild).toBeNull();
  });

  it("shows owned + joined together while dropping the staffed one", async () => {
    stubPrograms([
      program({ id: "joined", name: "Joined Co", relation: "MEMBER" }),
      program({ id: "owned", name: "My Community", relation: "OWNER" }),
      program({ id: "staffed", name: "Someone Elses", relation: "STAFF" }),
    ]);
    render(<CreatorProgramNav />);
    expect(await screen.findByText("Student · Joined Co")).toBeTruthy();
    expect(screen.getByText("Owner · My Community")).toBeTruthy();
    expect(screen.queryByText(/Someone Elses/)).toBeNull();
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
