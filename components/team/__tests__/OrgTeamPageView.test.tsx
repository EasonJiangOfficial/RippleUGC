// @vitest-environment jsdom
/**
 * The merged org Team page — one page, three tabs, for BOTH org kinds.
 *
 * What this pins is the merge itself: every capability the three former pages
 * carried is still reachable here (roster + invites, the editor/VA overviews
 * with their per-person detail links, and the editor/VA assignment managers),
 * the retired routes' `?tab=` deep links land on the right tab, and the
 * `editors` / `vas` visibility keys still remove the matching TAB — which is the
 * one thing a merge like this can silently get wrong, by resurrecting a surface
 * a leader deliberately hid.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const searchParams = { value: new URLSearchParams() };
vi.mock("next/navigation", () => ({
  useSearchParams: () => searchParams.value,
}));

const sessionUser = {
  value: { id: "owner-1", role: "BRAND", teamMemberships: [] } as Record<
    string,
    unknown
  >,
};
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: sessionUser.value } }),
}));

// The three subject components are stubbed: each has its own suite, and what
// this file is about is which of them the page mounts, on which tab, with which
// endpoints — not their internals.
vi.mock("@/components/org/OrgTeamCard", () => ({
  OrgTeamCard: ({ orgKind }: { orgKind: string }) => (
    <div data-testid="org-team-card">{orgKind}</div>
  ),
}));
vi.mock("@/components/editor/EditorManager", () => ({
  EditorManager: ({
    inviteEndpoint,
    hideInvite,
    hideHeader,
  }: {
    inviteEndpoint: string;
    hideInvite?: boolean;
    hideHeader?: boolean;
  }) => (
    <div
      data-testid="editor-manager"
      data-hide-invite={String(!!hideInvite)}
      data-hide-header={String(!!hideHeader)}
    >
      {inviteEndpoint}
    </div>
  ),
}));
vi.mock("@/components/va/VaManager", () => ({
  VaManager: ({
    inviteEndpoint,
    hideInvite,
    hideHeader,
  }: {
    inviteEndpoint: string;
    hideInvite?: boolean;
    hideHeader?: boolean;
  }) => (
    <div
      data-testid="va-manager"
      data-hide-invite={String(!!hideInvite)}
      data-hide-header={String(!!hideHeader)}
    >
      {inviteEndpoint}
    </div>
  ),
}));
vi.mock("@/components/team/LeaderEditorOverviewView", () => ({
  LeaderEditorOverviewView: ({
    overviewEndpoint,
    pageBase,
    hideHeader,
  }: {
    overviewEndpoint: string;
    pageBase: string;
    hideHeader?: boolean;
  }) => (
    <div
      data-testid="editor-overview"
      data-page-base={pageBase}
      data-hide-header={String(!!hideHeader)}
    >
      {overviewEndpoint}
    </div>
  ),
}));
vi.mock("@/components/team/LeaderVaOverviewView", () => ({
  LeaderVaOverviewView: ({
    overviewEndpoint,
    pageBase,
    hideHeader,
  }: {
    overviewEndpoint: string;
    pageBase: string;
    hideHeader?: boolean;
  }) => (
    <div
      data-testid="va-overview"
      data-page-base={pageBase}
      data-hide-header={String(!!hideHeader)}
    >
      {overviewEndpoint}
    </div>
  ),
}));

import { OrgTeamPageView, TEAM_TABS } from "@/components/team/OrgTeamPageView";

/** `hiddenNavItems` the page's settings read resolves to. */
function mockSettings(hidden: string[]) {
  const fetchMock = vi.fn(async () => ({
    ok: true,
    json: async () => ({ hiddenNavItems: hidden }),
  }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  searchParams.value = new URLSearchParams();
  sessionUser.value = { id: "owner-1", role: "BRAND", teamMemberships: [] };
  mockSettings([]);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const EXPECTED = {
  brand: {
    invite: "/api/brand/team",
    editorOverview: "/api/brand/team/editors/overview",
    vaOverview: "/api/brand/team/vas/overview",
    editorBase: "/brand/team/editors",
    vaBase: "/brand/team/va",
    settings: "/api/brand/settings",
  },
  community: {
    invite: "/api/community/team",
    editorOverview: "/api/community/team/editors/overview",
    vaOverview: "/api/community/team/vas/overview",
    editorBase: "/community/team/editors",
    vaBase: "/community/team/va",
    settings: "/api/community/settings",
  },
} as const;

describe.each(["brand", "community"] as const)(
  "OrgTeamPageView (%s) · one page, three tabs",
  (orgKind) => {
    const want = EXPECTED[orgKind];

    it("opens on the roster, with all three tabs present", async () => {
      render(<OrgTeamPageView orgKind={orgKind} />);

      expect(screen.getByTestId("org-team-card").textContent).toBe(orgKind);
      for (const label of ["Roster", "Editors", "VAs"]) {
        expect(screen.getByRole("tab", { name: label })).toBeInTheDocument();
      }
      expect(screen.getByRole("tab", { name: "Roster" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      // The other two tabs' content is not mounted until selected.
      expect(screen.queryByTestId("editor-overview")).not.toBeInTheDocument();
      expect(screen.queryByTestId("va-manager")).not.toBeInTheDocument();
    });

    it("carries BOTH editor capabilities on one tab: the overview AND the assignment manager", async () => {
      render(<OrgTeamPageView orgKind={orgKind} />);
      await userEvent.click(screen.getByRole("tab", { name: "Editors" }));

      // The former /{org}/team/editors page.
      const overview = screen.getByTestId("editor-overview");
      expect(overview.textContent).toBe(want.editorOverview);
      // Per-person detail routes are KEPT, so the grid still links at them.
      expect(overview).toHaveAttribute("data-page-base", want.editorBase);

      // The assignment manager the Team page already carried.
      const manager = screen.getByTestId("editor-manager");
      expect(manager.textContent).toBe(want.invite);
      // Invites live once, on the Roster tab.
      expect(manager).toHaveAttribute("data-hide-invite", "true");

      // Duplicated chrome is dropped: neither renders its own page heading.
      expect(overview).toHaveAttribute("data-hide-header", "true");
      expect(manager).toHaveAttribute("data-hide-header", "true");

      // Roster is not stacked underneath — this is a tab, not a longer page.
      expect(screen.queryByTestId("org-team-card")).not.toBeInTheDocument();
    });

    it("carries BOTH VA capabilities on one tab", async () => {
      render(<OrgTeamPageView orgKind={orgKind} />);
      await userEvent.click(screen.getByRole("tab", { name: "VAs" }));

      const overview = screen.getByTestId("va-overview");
      expect(overview.textContent).toBe(want.vaOverview);
      expect(overview).toHaveAttribute("data-page-base", want.vaBase);
      expect(overview).toHaveAttribute("data-hide-header", "true");

      const manager = screen.getByTestId("va-manager");
      expect(manager.textContent).toBe(want.invite);
      expect(manager).toHaveAttribute("data-hide-invite", "true");
      expect(manager).toHaveAttribute("data-hide-header", "true");
    });

    it.each([
      ["editors", "editor-overview"],
      ["vas", "va-overview"],
    ])("deep-links straight to the %s tab, as the retired route redirects to", async (tab, testId) => {
      searchParams.value = new URLSearchParams(`tab=${tab}`);
      render(<OrgTeamPageView orgKind={orgKind} />);

      expect(await screen.findByTestId(testId)).toBeInTheDocument();
      expect(screen.queryByTestId("org-team-card")).not.toBeInTheDocument();
    });

    it("reads the org's visibility preference from its own settings API", async () => {
      const fetchMock = mockSettings([]);
      render(<OrgTeamPageView orgKind={orgKind} />);
      await waitFor(() =>
        expect(fetchMock).toHaveBeenCalledWith(want.settings),
      );
    });
  },
);

/**
 * The stored `staff:manager:editors` / `staff:manager:vas` keys outlived the
 * pages they used to hide. They now remove a TAB. Un-hiding either one here
 * would resurrect a surface a leader deliberately switched off.
 */
describe("OrgTeamPageView · a stored visibility key still hides its surface", () => {
  it.each([
    ["editors", "Editors"],
    ["vas", "VAs"],
  ])("omits the %s tab when the org hid it for this seat", async (key, label) => {
    mockSettings([`staff:manager:${key}`]);
    render(<OrgTeamPageView orgKind="brand" />);

    await waitFor(() =>
      expect(screen.queryByRole("tab", { name: label })).not.toBeInTheDocument(),
    );
    // Team itself is untouched — hiding Editors must not hide the whole page.
    expect(screen.getByRole("tab", { name: "Roster" })).toBeInTheDocument();
    expect(screen.getByTestId("org-team-card")).toBeInTheDocument();
  });

  /**
   * The pre-prefix bare `vas` / `editors` keys still hide the tab from a
   * non-manager seat, and still do NOT reach the owner-and-manager group — the
   * deploy-safety rule in `hiddenNavForRole`, which exists so shipping this
   * cannot silently strip surfaces from every existing owner. The merged page
   * inherits that rule by going through the same seam rather than re-deciding.
   */
  it("honours a legacy UNPREFIXED key for a non-manager seat", async () => {
    mockSettings(["vas"]);
    sessionUser.value = {
      id: "ed-1",
      role: "CREATOR",
      teamMemberships: [{ brandId: "org", role: "EDITOR", orgType: "BRAND" }],
    };
    render(<OrgTeamPageView orgKind="brand" />);

    await waitFor(() =>
      expect(screen.queryByRole("tab", { name: "VAs" })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("tab", { name: "Editors" })).toBeInTheDocument();
  });

  it("does NOT let a legacy unprefixed key reach the owner/manager group", async () => {
    mockSettings(["vas"]);
    sessionUser.value = {
      id: "mgr-1",
      role: "CREATOR",
      teamMemberships: [{ brandId: "org", role: "MANAGER", orgType: "BRAND" }],
    };
    render(<OrgTeamPageView orgKind="brand" />);

    await waitFor(() =>
      expect(screen.getByTestId("org-team-card")).toBeInTheDocument(),
    );
    expect(screen.getByRole("tab", { name: "VAs" })).toBeInTheDocument();
  });

  /**
   * THE ONLY GUARD ON THIS PATH. `staffNavKeyFromPath` (lib/org/staff-nav-access)
   * matches on pathname alone, so `/brand/team?tab=editors` resolves to `team`,
   * not `editors` — the layout guard sees a permitted route and lets it through.
   * If this component did not re-check, a leader who switched Editors off could
   * still deep-link straight into the Editors tab.
   */
  it.each([
    ["editors", "editor-overview"],
    ["vas", "va-overview"],
  ])(
    "a deep link to a hidden %s tab falls back to the roster, not the hidden tab",
    async (tab, testId) => {
      searchParams.value = new URLSearchParams(`tab=${tab}`);
      mockSettings([`staff:manager:${tab}`]);
      render(<OrgTeamPageView orgKind="brand" />);

      await waitFor(() =>
        expect(screen.getByTestId("org-team-card")).toBeInTheDocument(),
      );
      expect(screen.queryByTestId(testId)).not.toBeInTheDocument();
      expect(
        screen.queryByRole("tab", { name: tab === "editors" ? "Editors" : "VAs" }),
      ).not.toBeInTheDocument();
    },
  );

  it("fails OPEN: a settings read error hides nothing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network");
      }),
    );
    render(<OrgTeamPageView orgKind="brand" />);

    for (const label of ["Roster", "Editors", "VAs"]) {
      expect(screen.getByRole("tab", { name: label })).toBeInTheDocument();
    }
  });

  it("an unknown ?tab= value is ignored rather than blanking the page", async () => {
    searchParams.value = new URLSearchParams("tab=nope");
    render(<OrgTeamPageView orgKind="brand" />);
    expect(screen.getByTestId("org-team-card")).toBeInTheDocument();
  });
});

/**
 * The tab half of the owners-and-managers visibility system (#1343). Each case
 * here is the surviving half of a sidebar assertion that used to name an
 * Editors or VAs nav ROW; see the pointers in
 * components/layout/__tests__/sidebar-{owner-nav,hidden-nav-items}.test.tsx.
 */
describe("OrgTeamPageView · the tab half of the staff visibility system", () => {
  it("a seat, not the primary role, is what shows the tabs", async () => {
    sessionUser.value = {
      id: "user-1",
      role: "CREATOR",
      teamMemberships: [
        { brandId: "community-1", role: "OWNER", orgType: "COMMUNITY" },
      ],
    };
    render(<OrgTeamPageView orgKind="community" />);

    for (const label of ["Roster", "Editors", "VAs"]) {
      expect(screen.getByRole("tab", { name: label })).toBeInTheDocument();
    }
  });

  it("another role's key leaves the owner's own tabs alone", async () => {
    mockSettings([
      "staff:editor:editors",
      "staff:va:vas",
      "staff:editor:team",
      "staff:va:team",
    ]);
    render(<OrgTeamPageView orgKind="brand" />);

    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    for (const label of ["Roster", "Editors", "VAs"]) {
      expect(screen.getByRole("tab", { name: label })).toBeInTheDocument();
    }
  });

  /**
   * DEPLOY SAFETY, the tab half. Bare `editors` / `vas` keys were written while
   * the owner was exempt and only ever meant "hide from staff". Honouring them
   * for the owner-and-manager group would strip tabs from every existing owner
   * the moment this ships.
   */
  it.each([
    ["an OWNER (role BRAND)", { id: "owner-1", role: "BRAND", teamMemberships: [] }],
    [
      "a MANAGER seat",
      {
        id: "mgr-1",
        role: "CREATOR",
        teamMemberships: [{ brandId: "org", role: "MANAGER", orgType: "BRAND" }],
      },
    ],
  ])("a legacy unprefixed key never reaches %s", async (_who, user) => {
    mockSettings(["team", "editors", "vas"]);
    sessionUser.value = user as Record<string, unknown>;
    render(<OrgTeamPageView orgKind="brand" />);

    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    for (const label of ["Roster", "Editors", "VAs"]) {
      expect(screen.getByRole("tab", { name: label })).toBeInTheDocument();
    }
  });

  it("an EDITOR seat loses its OWN tab on its own prefixed key", async () => {
    mockSettings(["staff:editor:editors"]);
    sessionUser.value = {
      id: "ed-1",
      role: "CREATOR",
      teamMemberships: [{ brandId: "org", role: "EDITOR", orgType: "BRAND" }],
    };
    render(<OrgTeamPageView orgKind="brand" />);

    await waitFor(() =>
      expect(
        screen.queryByRole("tab", { name: "Editors" }),
      ).not.toBeInTheDocument(),
    );
    // Only that tab — staff chrome is not removed wholesale.
    expect(screen.getByRole("tab", { name: "VAs" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Roster" })).toBeInTheDocument();
  });

  it("ignores an unrecognised key and hides no tab (stale-key safety)", async () => {
    mockSettings(["some-retired-item-key"]);
    render(<OrgTeamPageView orgKind="brand" />);

    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    for (const label of ["Roster", "Editors", "VAs"]) {
      expect(screen.getByRole("tab", { name: label })).toBeInTheDocument();
    }
  });

  it("shows every tab while the settings read is still in flight (no flash-hide)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    render(<OrgTeamPageView orgKind="brand" />);

    for (const label of ["Roster", "Editors", "VAs"]) {
      expect(screen.getByRole("tab", { name: label })).toBeInTheDocument();
    }
  });
});

describe("TEAM_TABS", () => {
  it("names exactly the three surfaces the merge folded together", () => {
    expect([...TEAM_TABS]).toEqual(["roster", "editors", "vas"]);
  });
});
