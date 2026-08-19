// @vitest-environment jsdom
/**
 * Two production data-loss regressions on the "What people see" cards.
 *
 * BUG 1 — a Save after a FAILED or STILL-PENDING initial GET used to PATCH
 * the empty React defaults over real stored data. `hidden`/`navByRole`/
 * `cardsByRole` all start empty, the GET's `.catch` left them empty, and
 * `handleSave` only checked `disabled` — so one routine click wrote
 * `hiddenNavItems: []` and destroyed every `staff:<role>:*` key the Team
 * members tab had written. Save must be impossible until the load RESOLVES
 * SUCCESSFULLY; a failed load must surface, never masquerade as "nothing is
 * hidden".
 *
 * BUG 1b — the Creators tab (the ONLY mount of SidebarItemsSettingsCard, and
 * it always passes `matchCreatorSidebar`) renders no control for
 * `hiddenNavItems`, yet echoed the field back on every Save. A card must not
 * write a field it cannot edit.
 *
 * BUG 2 — #1331 re-pointed the Creators Roadmap toggle from
 * `showMemberDashboardRoadmap` to `roadmapEnabled` with no migration, but the
 * Team members tab kept SEEDING its per-role Roadmap switch from the old
 * column. A row written by the CREATORS tab therefore showed up as "Roadmap
 * hidden from managers/editors/VAs", and the next Save persisted that wrong
 * audience as real `staff:<role>:roadmap` keys.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

import { SidebarItemsSettingsCard } from "@/components/settings/SidebarItemsSettingsCard";
import { MemberDashboardVisibilityCard } from "@/components/settings/MemberDashboardVisibilityCard";

const ENDPOINT = "/api/community/settings";

const patchBodies: Record<string, unknown>[] = [];
let fetchMock: ReturnType<typeof vi.fn>;

/** GET behaves as `mode`; PATCH always succeeds and records its body. */
function stubFetch(
  mode: "reject" | "notOk" | "pending" | Record<string, unknown>,
) {
  fetchMock = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "PATCH") {
      patchBodies.push(JSON.parse(String(init.body)));
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(JSON.parse(String(init.body))),
      });
    }
    if (mode === "reject") return Promise.reject(new Error("network down"));
    if (mode === "notOk") {
      return Promise.resolve({ ok: false, text: () => Promise.resolve("") });
    }
    if (mode === "pending") return new Promise(() => {});
    return Promise.resolve({
      ok: true,
      text: () => Promise.resolve(JSON.stringify(mode)),
    });
  });
  vi.stubGlobal("fetch", fetchMock);
}

/** Click Save and give any in-flight promise chain a turn to settle. */
async function clickSave(testId: string) {
  fireEvent.click(screen.getByTestId(testId));
  await new Promise((r) => setTimeout(r, 0));
}

beforeEach(() => {
  vi.clearAllMocks();
  patchBodies.length = 0;
});

describe("BUG 1 · a Save can never write the empty pre-load defaults", () => {
  it("Team members: a REJECTED load leaves Save disabled and issues no PATCH", async () => {
    stubFetch("reject");
    render(<MemberDashboardVisibilityCard endpoint={ENDPOINT} embedded />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    expect(screen.getByTestId("audience-members-save")).toBeDisabled();
    await clickSave("audience-members-save");
    expect(patchBodies).toEqual([]);
    expect(screen.getByTestId("settings-load-error")).toBeTruthy();
  });

  it("Team members: a NON-OK load leaves Save disabled and issues no PATCH", async () => {
    stubFetch("notOk");
    render(<MemberDashboardVisibilityCard endpoint={ENDPOINT} embedded />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    expect(screen.getByTestId("audience-members-save")).toBeDisabled();
    await clickSave("audience-members-save");
    expect(patchBodies).toEqual([]);
  });

  it("Team members: a STILL-PENDING load leaves Save disabled and issues no PATCH", async () => {
    stubFetch("pending");
    render(<MemberDashboardVisibilityCard endpoint={ENDPOINT} embedded />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    expect(screen.getByTestId("audience-members-save")).toBeDisabled();
    await clickSave("audience-members-save");
    expect(patchBodies).toEqual([]);
    expect(screen.queryByTestId("settings-load-error")).toBeNull();
  });

  it("Team members: a SUCCESSFUL load re-enables Save and keeps the stored staff keys", async () => {
    stubFetch({
      hiddenNavItems: ["staff:va:roadmap", "staff:manager:card:analytics"],
      alertsEnabled: true,
    });
    render(<MemberDashboardVisibilityCard endpoint={ENDPOINT} embedded />);
    await waitFor(() =>
      expect(screen.getByTestId("audience-members-save")).not.toBeDisabled(),
    );

    await clickSave("audience-members-save");
    await waitFor(() => expect(patchBodies.length).toBe(1));
    expect(patchBodies[0].hiddenNavItems).toEqual(
      expect.arrayContaining(["staff:va:roadmap", "staff:manager:card:analytics"]),
    );
  });

  it("Creators: a REJECTED load leaves Save disabled and issues no PATCH", async () => {
    stubFetch("reject");
    render(
      <SidebarItemsSettingsCard
        endpoint={ENDPOINT}
        items={[]}
        embedded
        matchCreatorSidebar
      />,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    expect(screen.getByTestId("audience-creators-save")).toBeDisabled();
    await clickSave("audience-creators-save");
    expect(patchBodies).toEqual([]);
    expect(screen.getByTestId("settings-load-error")).toBeTruthy();
  });

  it("Creators: a STILL-PENDING load leaves Save disabled and issues no PATCH", async () => {
    stubFetch("pending");
    render(
      <SidebarItemsSettingsCard
        endpoint={ENDPOINT}
        items={[]}
        embedded
        matchCreatorSidebar
      />,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    expect(screen.getByTestId("audience-creators-save")).toBeDisabled();
    await clickSave("audience-creators-save");
    expect(patchBodies).toEqual([]);
  });
});

describe("BUG 1b · the Creators tab never writes hiddenNavItems", () => {
  it("Save omits the field entirely — it renders no control for it", async () => {
    stubFetch({
      hiddenNavItems: ["staff:va:roadmap"],
      hiddenMemberBlocks: [],
      roadmapEnabled: true,
      todosAndWeeklyGoalsEnabled: true,
    });
    render(
      <SidebarItemsSettingsCard
        endpoint={ENDPOINT}
        items={[]}
        embedded
        matchCreatorSidebar
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("audience-creators-save")).not.toBeDisabled(),
    );

    await clickSave("audience-creators-save");
    await waitFor(() => expect(patchBodies.length).toBe(1));
    expect(patchBodies[0]).not.toHaveProperty("hiddenNavItems");
    expect(patchBodies[0]).toHaveProperty("roadmapEnabled");
  });
});

describe("BUG 2 · the legacy creator column never seeds a staff toggle", () => {
  it("showMemberDashboardRoadmap=false leaves every role's Roadmap switch ON", async () => {
    stubFetch({ hiddenNavItems: [], showMemberDashboardRoadmap: false });
    render(<MemberDashboardVisibilityCard endpoint={ENDPOINT} embedded />);
    await waitFor(() =>
      expect(screen.getByTestId("audience-members-save")).not.toBeDisabled(),
    );

    expect(
      screen.getByTestId("staff-manager-nav-roadmap-toggle"),
    ).toHaveAttribute("aria-checked", "true");
  });

  // The fix must not degrade into "Roadmap is always on for staff now" — an
  // explicit per-role key still has to hide it, for that role only.
  it("an explicit staff:va:roadmap key still switches Roadmap OFF for VAs only", async () => {
    stubFetch({ hiddenNavItems: ["staff:va:roadmap"] });
    render(<MemberDashboardVisibilityCard endpoint={ENDPOINT} embedded />);
    await waitFor(() =>
      expect(screen.getByTestId("audience-members-save")).not.toBeDisabled(),
    );

    expect(
      screen.getByTestId("staff-manager-nav-roadmap-toggle"),
    ).toHaveAttribute("aria-checked", "true");

    fireEvent.click(screen.getByTestId("staff-role-tab-va"));
    expect(screen.getByTestId("staff-va-nav-roadmap-toggle")).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("and a Save never persists that value as staff:<role>:roadmap keys", async () => {
    stubFetch({ hiddenNavItems: [], showMemberDashboardRoadmap: false });
    render(<MemberDashboardVisibilityCard endpoint={ENDPOINT} embedded />);
    await waitFor(() =>
      expect(screen.getByTestId("audience-members-save")).not.toBeDisabled(),
    );

    await clickSave("audience-members-save");
    await waitFor(() => expect(patchBodies.length).toBe(1));
    expect(patchBodies[0].hiddenNavItems).toEqual([]);
  });
});
