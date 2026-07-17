// @vitest-environment jsdom
/**
 * Sidebar · org Roadmap/Alerts master toggles (Settings → Features).
 *
 * The Sidebar's brandNavigation/communityNavigation arrays are STATIC —
 * gating happens client-side via a fetch of the org's OWN existing settings
 * endpoint (/api/brand/settings or /api/community/settings), reusing the
 * roadmapEnabled/alertsEnabled fields added for the Features card. Contract:
 *
 *   - DEFAULT SHOWING while the settings fetch is in flight (never flash the
 *     item then hide it a tick later).
 *   - Once resolved, an org with roadmapEnabled:false loses the Roadmap nav
 *     link; alertsEnabled:false loses the Alerts nav link AND stops the
 *     unread-badge poll interval (useUnreadAlerts({enabled: ...})).
 *   - A fetch failure leaves the defaults (showing) — never hides on error.
 *
 * framer-motion is mocked with a CACHED per-tag proxy (uncached proxies
 * remount subtrees per render — known flake source), matching
 * sidebar-alerts-nav.test.tsx / sidebar-combined-nav.test.tsx.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";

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

/** A coach-ONLY team-member session (auto-provisioned staff account with no
 *  creator life of its own — role stays "CREATOR", never "BRAND") holding a
 *  single team membership on the given org type. This is the
 *  `coachOnlyNav` path in Sidebar.tsx: it renders brandNavigation/
 *  communityNavigation (same arrays an org OWNER session renders), gated by
 *  the SAME showsBrandNav/showsCommunityNav → /api/{brand,community}/settings
 *  fetch → filterOrgNavByFeatureFlags pipeline as the owner session. */
function stubCoachSession(orgType: "BRAND" | "COMMUNITY", role: string = "MANAGER") {
  mockUseSession.mockReturnValue({
    data: {
      user: {
        id: "coach-1",
        role: "CREATOR",
        name: "Coach",
        email: "coach@example.com",
        isCoachingAccount: true,
        teamMemberships: [{ brandId: "org-1", role, orgType }],
      },
    },
    status: "authenticated",
  });
}

/** Settings response drives BOTH the nav-gate fetch and (indirectly) nothing
 * else — the alerts badge poll hits a SEPARATE endpoint (/api/{variant}/alerts).
 */
function stubFetch(opts: {
  settings?: { roadmapEnabled?: boolean; alertsEnabled?: boolean } | "error" | "pending";
  unreadCount?: number;
}) {
  const { settings = {}, unreadCount = 0 } = opts;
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
        json: () => Promise.resolve({ alerts: [], unreadCount, total: unreadCount }),
      });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Sidebar · brand org feature toggles", () => {
  it("shows Roadmap + Alerts by default while /api/brand/settings is in flight (no flash-hide)", async () => {
    stubSession("BRAND");
    stubFetch({ settings: "pending" });
    render(<SidebarContent />);

    // Rendered synchronously with the module-level defaults — both present.
    expect(screen.getByRole("link", { name: /roadmap/i }).getAttribute("href")).toBe(
      "/brand/roadmap",
    );
    expect(screen.getByRole("link", { name: /alerts/i }).getAttribute("href")).toBe(
      "/brand/alerts",
    );
  });

  it("hides the Roadmap link once /api/brand/settings resolves roadmapEnabled:false", async () => {
    stubSession("BRAND");
    stubFetch({ settings: { roadmapEnabled: false, alertsEnabled: true } });
    render(<SidebarContent />);

    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /roadmap/i })).toBeNull(),
    );
    // Alerts stays (independently gated).
    expect(screen.getByRole("link", { name: /alerts/i })).toBeTruthy();
  });

  it("hides the Alerts link once /api/brand/settings resolves alertsEnabled:false", async () => {
    stubSession("BRAND");
    stubFetch({ settings: { roadmapEnabled: true, alertsEnabled: false } });
    render(<SidebarContent />);

    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /alerts/i })).toBeNull(),
    );
    expect(screen.getByRole("link", { name: /roadmap/i })).toBeTruthy();
  });

  it("keeps BOTH items when a fetch failure occurs (fails OPEN on error, not hidden)", async () => {
    stubSession("BRAND");
    stubFetch({ settings: "error" });
    render(<SidebarContent />);

    // Give the failed fetch's .catch() a tick to run.
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.getByRole("link", { name: /roadmap/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /alerts/i })).toBeTruthy();
  });

  it("MUTATION-SMOKE anchor: with both flags true, both items are present (the gate isn't dropping everything)", async () => {
    stubSession("BRAND");
    stubFetch({ settings: { roadmapEnabled: true, alertsEnabled: true } });
    render(<SidebarContent />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.getByRole("link", { name: /roadmap/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /alerts/i })).toBeTruthy();
  });
});

describe("Sidebar · community org feature toggles (via /api/community/settings)", () => {
  it("hides Roadmap for a disabled community org", async () => {
    stubSession("COMMUNITY");
    stubFetch({ settings: { roadmapEnabled: false, alertsEnabled: true } });
    render(<SidebarContent />);

    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /roadmap/i })).toBeNull(),
    );
    const alertsLink = screen.getByRole("link", { name: /alerts/i });
    expect(alertsLink.getAttribute("href")).toBe("/community/alerts");
  });

  it("hides Alerts for a disabled community org", async () => {
    stubSession("COMMUNITY");
    stubFetch({ settings: { roadmapEnabled: true, alertsEnabled: false } });
    render(<SidebarContent />);

    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /alerts/i })).toBeNull(),
    );
    const roadmapLink = screen.getByRole("link", { name: /roadmap/i });
    expect(roadmapLink.getAttribute("href")).toBe("/community/roadmap");
  });
});

describe("Sidebar · Alerts unread-badge poll stops when alertsEnabled:false", () => {
  it("polls once at mount (default-enabled) but issues NO further polls after settings resolves disabled", async () => {
    vi.useFakeTimers();
    stubSession("BRAND");
    stubFetch({ settings: { roadmapEnabled: true, alertsEnabled: false }, unreadCount: 5 });
    render(<SidebarContent />);

    // Let the mount-time microtasks (settings fetch + the one poll that fired
    // under the still-default-true flag) flush, act-wrapped so React commits
    // the resulting state updates (brandOrgFlags → alertsEnabled:false)
    // before we snapshot the call count.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const callsAfterMount = fetchMock.mock.calls.filter((c) =>
      String(c[0]).includes("/alerts?"),
    ).length;
    expect(callsAfterMount).toBeGreaterThanOrEqual(1);

    // Advance past the 5-minute poll interval — with alertsEnabled now false,
    // useUnreadAlerts' effect cleanup should have cleared the interval, so no
    // additional /alerts? calls should appear.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6 * 60 * 1000);
    });
    const callsAfterInterval = fetchMock.mock.calls.filter((c) =>
      String(c[0]).includes("/alerts?"),
    ).length;

    expect(callsAfterInterval).toBe(callsAfterMount);
  });

  it("MUTATION-SMOKE contrast: with alertsEnabled staying true, the interval DOES fire again", async () => {
    vi.useFakeTimers();
    stubSession("BRAND");
    stubFetch({ settings: { roadmapEnabled: true, alertsEnabled: true }, unreadCount: 2 });
    render(<SidebarContent />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const callsAfterMount = fetchMock.mock.calls.filter((c) =>
      String(c[0]).includes("/alerts?"),
    ).length;
    expect(callsAfterMount).toBeGreaterThanOrEqual(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6 * 60 * 1000);
    });
    const callsAfterInterval = fetchMock.mock.calls.filter((c) =>
      String(c[0]).includes("/alerts?"),
    ).length;

    expect(callsAfterInterval).toBeGreaterThan(callsAfterMount);
  });
});

describe("Sidebar · TEAM-MEMBER (coach-only) session feature toggles", () => {
  // A team member (any part of the org's staff — MANAGER here, but the
  // underlying guard collapses OWNER/MANAGER/EDITOR/HEAD_EDITOR/VA alike, see
  // requireOrgSession in lib/brand-auth.ts) is NOT the org account itself
  // (session role stays "CREATOR") but still renders the org's
  // brandNavigation/communityNavigation via the `coachOnlyNav` path, gated
  // by the SAME /api/{brand,community}/settings fetch the owner session
  // uses. This is the surface GAP 2 of the brief asked to verify: does a
  // team-member session actually receive the org's Roadmap/Alerts flags and
  // hide the nav items when the org disabled them.
  it("brand team-member (coach-only nav): hides Roadmap + Alerts once /api/brand/settings resolves both disabled", async () => {
    stubCoachSession("BRAND");
    stubFetch({ settings: { roadmapEnabled: false, alertsEnabled: false } });
    render(<SidebarContent />);

    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /roadmap/i })).toBeNull(),
    );
    expect(screen.queryByRole("link", { name: /alerts/i })).toBeNull();
    // A non-gated item stays, proving the nav rendered at all (not an empty tree).
    expect(screen.getByRole("link", { name: /creators/i }).getAttribute("href")).toBe(
      "/brand/creators",
    );
  });

  it("community team-member (coach-only nav): hides Roadmap + Alerts once /api/community/settings resolves both disabled", async () => {
    stubCoachSession("COMMUNITY");
    stubFetch({ settings: { roadmapEnabled: false, alertsEnabled: false } });
    render(<SidebarContent />);

    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /roadmap/i })).toBeNull(),
    );
    expect(screen.queryByRole("link", { name: /alerts/i })).toBeNull();
    expect(screen.getByRole("link", { name: /leaderboard/i }).getAttribute("href")).toBe(
      "/community/leaderboard",
    );
  });

  it("MUTATION-SMOKE contrast: a brand team-member session with both flags true keeps both items (the gate isn't dropping everything for team sessions either)", async () => {
    stubCoachSession("BRAND");
    stubFetch({ settings: { roadmapEnabled: true, alertsEnabled: true } });
    render(<SidebarContent />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.getByRole("link", { name: /roadmap/i }).getAttribute("href")).toBe(
      "/brand/roadmap",
    );
    expect(screen.getByRole("link", { name: /alerts/i }).getAttribute("href")).toBe(
      "/brand/alerts",
    );
  });

  it("a non-owner team role (EDITOR, not just MANAGER) still gets the org's flags applied — the settings guard collapses all non-owner roles alike", async () => {
    stubCoachSession("COMMUNITY", "EDITOR");
    stubFetch({ settings: { roadmapEnabled: false, alertsEnabled: true } });
    render(<SidebarContent />);

    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /roadmap/i })).toBeNull(),
    );
    expect(screen.getByRole("link", { name: /alerts/i })).toBeTruthy();
  });
});
