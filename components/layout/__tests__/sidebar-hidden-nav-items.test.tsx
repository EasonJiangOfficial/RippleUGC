// @vitest-environment jsdom
/**
 * Sidebar · org-configurable hidden nav items (Settings → Sidebar Items,
 * leader-UX item 3).
 *
 * The Sidebar's brandNavigation/communityNavigation arrays are STATIC —
 * gating happens client-side via the SAME /api/brand/settings or
 * /api/community/settings fetch the Roadmap/Alerts master toggles already
 * use, reading the new `hiddenNavItems: string[]` field. Contract:
 *
 *   - DEFAULT SHOWING while the settings fetch is in flight (never flash the
 *     item then hide it a tick later) — matches the existing flags.
 *   - Once resolved, a HIDEABLE item (course/leaderboard/payments/team) whose
 *     key is in hiddenNavItems is removed from the nav. `editors` and `vas`
 *     are still hideable keys but no longer name a ROW — the two pages merged
 *     into tabs on /{org}/team, so those keys now remove a TAB. Each property
 *     below is pinned here on `team`, the staff row that remains, and on the
 *     tab surface in components/team/__tests__/OrgTeamPageView.test.tsx.
 *     Asserting editors/vas rows absent here would pass vacuously.
 *   - dashboard/creators/settings are NEVER removable, even if a malformed
 *     hiddenNavItems array names them (hard guard).
 *   - An unrecognized/stale key in hiddenNavItems is a no-op (never crashes,
 *     never removes anything it shouldn't).
 *   - A fetch failure leaves the defaults (showing) — never hides on error.
 *
 * Mirrors sidebar-org-feature-toggles.test.tsx's mocks/session helpers.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const {
            initial,
            animate,
            exit,
            transition,
            whileTap,
            layoutId,
            ...rest
          } = props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    LayoutGroup: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

vi.mock("next/navigation", () => ({
  usePathname: () => "/brand/dashboard",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

const mockUseSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth/react", () => ({
  useSession: () => mockUseSession(),
}));

vi.mock("@/lib/auth/logout", () => ({ fullLogout: vi.fn() }));
vi.mock("@/lib/theme-context", () => ({
  useTheme: () => ({ theme: "dark", toggle: vi.fn() }),
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));
vi.mock("@/lib/community/use-impersonation", () => ({
  useImpersonationStatus: () => ({
    impersonating: false,
    name: null,
    image: null,
  }),
}));

import { SidebarContent } from "@/components/layout/Sidebar";

const fetchMock = vi.fn();

function stubSession(orgType: "BRAND" | "COMMUNITY") {
  mockUseSession.mockReturnValue({
    data: {
      user: {
        id: "org-1",
        role: "BRAND",
        orgType,
        name: "Acme",
        email: "acme@example.com",
      },
    },
    status: "authenticated",
  });
}

function stubFetch(opts: {
  settings?:
    | { hiddenNavItems?: string[]; showMemberDashboardRoadmap?: boolean }
    | "error"
    | "pending";
}) {
  const { settings = {} } = opts;
  fetchMock.mockImplementation((url: RequestInfo | URL) => {
    const u = String(url);
    if (u.includes("/settings")) {
      if (settings === "error") return Promise.resolve({ ok: false, json: () => Promise.resolve({}) });
      if (settings === "pending") return new Promise(() => {}); // never resolves
      return Promise.resolve({ ok: true, json: () => Promise.resolve(settings) });
    }
    if (u.includes("/alerts?")) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ alerts: [], unreadCount: 0, total: 0 }),
      });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

describe("Sidebar · brand hidden nav items", () => {
  it("shows every hideable item by default while /api/brand/settings is in flight (no flash-hide)", async () => {
    stubSession("BRAND");
    stubFetch({ settings: "pending" });
    render(<SidebarContent />);

    expect(screen.getByRole("link", { name: /course/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /creator payments/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /^team$/i })).toBeTruthy();
    // Tab half: "shows every tab while the settings read is still in flight".
  });

  it("hides Course once /api/brand/settings resolves hiddenNavItems: ['course']", async () => {
    stubSession("BRAND");
    stubFetch({ settings: { hiddenNavItems: ["course"] } });
    render(<SidebarContent />);

    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /course/i })).toBeNull(),
    );
    // Everything else stays.
    expect(screen.getByRole("link", { name: /^team$/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /creator payments/i })).toBeTruthy();
  });

  it("hides creator-tab items for the leader, but staff chrome stays", async () => {
    stubSession("BRAND");
    stubFetch({
      settings: { hiddenNavItems: ["payments", "team", "editors", "vas"] },
    });
    render(<SidebarContent />);

    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /creator payments/i })).toBeNull(),
    );
    expect(screen.getByRole("link", { name: /^team$/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /course/i })).toBeTruthy();
    // The bare `editors` / `vas` keys above are equally inert on the TABS —
    // OrgTeamPageView.test.tsx, "a legacy unprefixed key never reaches the
    // owner/manager group".
  });

  // ── The reported bug ──────────────────────────────────────────────────
  // "I disabled the VA feature why is it still sohwing up". The owner used the
  // Team members tab, which exempted them. Owners and managers are ONE group
  // now, so the group's own key removes the row from the OWNER'S OWN sidebar.
  it("the owner group's own key removes the row from the OWNER'S own sidebar", async () => {
    stubSession("BRAND");
    // Was `staff:manager:vas`. VAs is a TAB now, so that key no longer names a
    // row and the assertion would pass without testing anything; `team` is the
    // staff row that survives and carries the identical property. The VAs-tab
    // half is OrgTeamPageView.test.tsx, "omits the vas tab when the org hid it
    // for this seat".
    stubFetch({ settings: { hiddenNavItems: ["staff:manager:team"] } });
    render(<SidebarContent />);

    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /^team$/i })).toBeNull(),
    );
    // Only that row. Nothing else moved.
    expect(screen.getByRole("link", { name: /course/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /creator payments/i })).toBeTruthy();
  });

  it("an EDITOR-only or VA-only key leaves the owner's own sidebar alone", async () => {
    stubSession("BRAND");
    stubFetch({
      settings: {
        hiddenNavItems: [
          "staff:editor:team",
          "staff:va:team",
          // Kept in the input: these must be inert for the owner on BOTH
          // surfaces. The tab half is in OrgTeamPageView.test.tsx.
          "staff:editor:editors",
          "staff:va:vas",
        ],
      },
    });
    render(<SidebarContent />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.getByRole("link", { name: /^team$/i })).toBeTruthy();
  });

  // DEPLOY SAFETY: bare team/editors/vas keys were written while the owner was
  // exempt, so they meant "hide from staff". They must not start stripping the
  // owner's nav the moment this ships.
  it("a LEGACY unprefixed staff key does NOT hide the row from the owner", async () => {
    stubSession("BRAND");
    stubFetch({ settings: { hiddenNavItems: ["team", "editors", "vas"] } });
    render(<SidebarContent />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.getByRole("link", { name: /^team$/i })).toBeTruthy();
    // Tab half: "a legacy unprefixed key never reaches the owner/manager
    // group" in OrgTeamPageView.test.tsx, for editors AND vas.
  });

  it("⛔ the owner can ALWAYS reach Settings, even with staff:manager:settings stored", async () => {
    stubSession("BRAND");
    stubFetch({
      settings: { hiddenNavItems: ["staff:manager:settings"] },
    });
    render(<SidebarContent />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(
      screen.getByRole("link", { name: /settings/i }).getAttribute("href"),
    ).toBe("/settings");
  });

  it("NEVER hides Dashboard/Creators/Settings, even if hiddenNavItems maliciously names them (hard guard)", async () => {
    stubSession("BRAND");
    stubFetch({
      settings: { hiddenNavItems: ["dashboard", "creators", "settings"] },
    });
    render(<SidebarContent />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.getByRole("link", { name: /dashboard/i }).getAttribute("href")).toBe(
      "/brand/dashboard",
    );
    expect(screen.getByRole("link", { name: /creators/i }).getAttribute("href")).toBe(
      "/brand/creators",
    );
    expect(screen.getByRole("link", { name: /settings/i }).getAttribute("href")).toBe(
      "/settings",
    );
  });

  it("ignores an unrecognized/stale key without crashing or hiding anything (stale-key safety)", async () => {
    stubSession("BRAND");
    stubFetch({ settings: { hiddenNavItems: ["some-retired-item-key"] } });
    render(<SidebarContent />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.getByRole("link", { name: /course/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /^team$/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /creator payments/i })).toBeTruthy();
    // Tab half: "ignores an unrecognised key and hides no tab".
  });

  it("keeps every item when a fetch failure occurs (fails OPEN on error, not hidden)", async () => {
    stubSession("BRAND");
    stubFetch({ settings: "error" });
    render(<SidebarContent />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.getByRole("link", { name: /course/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /creator payments/i })).toBeTruthy();
  });
});

describe("Sidebar · community hidden nav items", () => {
  it("hides Leaderboard once /api/community/settings resolves hiddenNavItems: ['leaderboard']", async () => {
    stubSession("COMMUNITY");
    stubFetch({ settings: { hiddenNavItems: ["leaderboard"] } });
    render(<SidebarContent />);

    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /leaderboard/i })).toBeNull(),
    );
    expect(screen.getByRole("link", { name: /^team$/i })).toBeTruthy();
  });

  it("NEVER hides Dashboard/Creators for a community org (hard guard)", async () => {
    stubSession("COMMUNITY");
    stubFetch({
      settings: { hiddenNavItems: ["dashboard", "creators", "settings"] },
    });
    render(<SidebarContent />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.getByRole("link", { name: /dashboard/i }).getAttribute("href")).toBe(
      "/community/dashboard",
    );
    expect(screen.getByRole("link", { name: /creators/i }).getAttribute("href")).toBe(
      "/community/creators",
    );
  });

  // CONTRACT CHANGE: the community navbar USED to have no Settings row while
  // the brand navbar did, so a community owner had to know the avatar menu to
  // reach settings at all ("if im both sutdent and owner, I should see settings
  // for both"). /settings is faceted, so ONE row reaches both identities.
  it("navbar HAS a Settings link, and the profile menu still has one too", async () => {
    stubSession("COMMUNITY");
    stubFetch({ settings: { hiddenNavItems: [] } });
    render(<SidebarContent />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const navSettings = screen
      .queryAllByRole("link", { name: /settings/i })
      .filter((el) => el.getAttribute("href") === "/settings");
    expect(navSettings).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: /user menu/i }));
    expect(
      screen
        .queryAllByRole("link", { name: /settings/i })
        .filter((el) => el.getAttribute("href") === "/settings"),
    ).toHaveLength(2);
  });

  it("stale Features keys in hiddenNavItems are no-ops; leader keeps Team", async () => {
    stubSession("COMMUNITY");
    stubFetch({
      settings: {
        hiddenNavItems: ["team", "roadmap", "alerts", "opportunities"],
      },
    });
    render(<SidebarContent />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.getByRole("link", { name: /opportunities/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /roadmap/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /alerts/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /^team$/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /leaderboard/i })).toBeTruthy();
  });
});

function stubCoachSession(
  orgType: "BRAND" | "COMMUNITY",
  seat: "MANAGER" | "EDITOR" | "VA" = "MANAGER",
) {
  mockUseSession.mockReturnValue({
    data: {
      user: {
        id: "coach-1",
        role: "CREATOR",
        name: "Coach",
        email: "coach@example.com",
        isCoachingAccount: true,
        teamMemberships: [{ brandId: "org-1", role: seat, orgType }],
      },
    },
    status: "authenticated",
  });
}

describe("Sidebar · Team members toggles hide staff chrome for staff only", () => {
  // The seat here used to be MANAGER. A manager is a CO-LEADER now, grouped
  // with the owner and ungated by these toggles, so the coverage moved to a VA
  // seat — a role that is still governed. The manager case is asserted right
  // below, in the direction the owner asked for.
  it("coach-only VA staff lose the Team row when those keys are hidden", async () => {
    stubCoachSession("COMMUNITY", "VA");
    stubFetch({
      settings: { hiddenNavItems: ["team", "editors", "vas"] },
    });
    render(<SidebarContent />);

    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /^team$/i })).toBeNull(),
    );
    // A governed seat keeps everything that is NOT staff chrome.
    expect(screen.getByRole("link", { name: /dashboard/i })).toBeTruthy();
  });

  it("a MANAGER seat KEEPS staff chrome on those same legacy keys (co-leader)", async () => {
    stubCoachSession("COMMUNITY", "MANAGER");
    stubFetch({
      settings: { hiddenNavItems: ["team", "editors", "vas"] },
    });
    render(<SidebarContent />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.getByRole("link", { name: /^team$/i })).toBeTruthy();
    // Tab half (same legacy keys, MANAGER seat) in OrgTeamPageView.test.tsx.
  });

  it("a MANAGER seat loses the row when the Owners & Managers key is set", async () => {
    stubCoachSession("COMMUNITY", "MANAGER");
    // Was `staff:manager:vas`, which no longer names a row; `team` carries the
    // same property against a surface that still exists.
    stubFetch({ settings: { hiddenNavItems: ["staff:manager:team"] } });
    render(<SidebarContent />);

    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /^team$/i })).toBeNull(),
    );
    expect(screen.getByRole("link", { name: /dashboard/i })).toBeTruthy();
  });

  // INVERTED (was "coach-only staff lose Roadmap when
  // showMemberDashboardRoadmap is off"). That column is CREATOR-facing - the
  // Creators tab wrote it until #1331 re-pointed the toggle to
  // `roadmapEnabled` with no migration - so reading it here took Roadmap away
  // from exactly the audience the customer did not choose.
  it("coach-only staff KEEP Roadmap on the legacy showMemberDashboardRoadmap column", async () => {
    stubCoachSession("COMMUNITY");
    stubFetch({
      settings: { showMemberDashboardRoadmap: false, hiddenNavItems: [] },
    });
    render(<SidebarContent />);

    await waitFor(() =>
      expect(screen.getByRole("link", { name: /roadmap/i })).toBeTruthy(),
    );
    expect(screen.getByRole("link", { name: /dashboard/i })).toBeTruthy();
  });

  it("coach-only staff lose Roadmap on their OWN staff:<role>:roadmap key", async () => {
    stubCoachSession("COMMUNITY");
    stubFetch({
      settings: { hiddenNavItems: ["staff:manager:roadmap"] },
    });
    render(<SidebarContent />);

    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /roadmap/i })).toBeNull(),
    );
    expect(screen.getByRole("link", { name: /dashboard/i })).toBeTruthy();
  });

  it("a VA's key never hides a MANAGER's Roadmap", async () => {
    stubCoachSession("COMMUNITY");
    stubFetch({ settings: { hiddenNavItems: ["staff:va:roadmap"] } });
    render(<SidebarContent />);

    await waitFor(() =>
      expect(screen.getByRole("link", { name: /roadmap/i })).toBeTruthy(),
    );
  });

  it("leader keeps Roadmap when showMemberDashboardRoadmap is off", async () => {
    stubSession("COMMUNITY");
    stubFetch({
      settings: { showMemberDashboardRoadmap: false, hiddenNavItems: [] },
    });
    render(<SidebarContent />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.getByRole("link", { name: /roadmap/i })).toBeTruthy();
  });
});
