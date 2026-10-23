// @vitest-environment jsdom
/**
 * WorkspaceSidebar (editor + VA shell) tests.
 *
 * Guards the two things that MUST hold for the org-staff workspaces:
 *   1. Chrome parity — the Ripple logo, a role-indicator pill, and the
 *      role-scoped nav all render inside the shared shell.
 *   2. MONEY-SAFETY — the staff sidebar renders NO earnings/pay surface and
 *      fetches nothing plan-related. If a future change wires the creator
 *      SidebarContent (Finances / plan / upgrade / /api/user/plan) into the
 *      staff shell, these tests fail loudly.
 *
 * framer-motion is mocked with a CACHED per-tag proxy (uncached proxies remount
 * subtrees per render — a known flake source).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { LayoutDashboard, Flame } from "lucide-react";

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

const mockPush = vi.hoisted(() => vi.fn());
let mockPathname = "/editor";
vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: mockPush, replace: vi.fn(), prefetch: vi.fn() }),
}));

const mockSignOut = vi.hoisted(() => vi.fn());
const mockUseSession = vi.hoisted(() => vi.fn());
const mockUpdate = vi.hoisted(() => vi.fn());
vi.mock("next-auth/react", () => ({
  useSession: () => mockUseSession(),
  signOut: (...args: unknown[]) => mockSignOut(...args),
}));

vi.mock("@/lib/theme-context", () => ({
  useTheme: () => ({ theme: "dark", toggle: vi.fn() }),
}));

const mockToast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  dismiss: vi.fn(),
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => mockToast,
}));

import {
  WorkspaceSidebarContent,
  type WorkspaceNavItem,
} from "@/components/layout/WorkspaceSidebar";

const EDITOR_NAV: readonly WorkspaceNavItem[] = [
  { name: "Dashboard", href: "/editor", icon: LayoutDashboard },
];
const VA_NAV: readonly WorkspaceNavItem[] = [
  { name: "Dashboard", href: "/va", icon: LayoutDashboard },
  { name: "Warmup", href: "/va/warmup", icon: Flame },
];

// Substrings that money/earnings/plan chrome would introduce. Names/emails in
// these tests deliberately avoid every one of them so a hit is a REAL leak.
const FORBIDDEN =
  /(finance|earning|payout|payment|revenue|\bpay\b|\bplan\b|upgrade|subscription|billing|invoice|stripe|\$)/i;

const fetchMock = vi.fn(() =>
  Promise.resolve({ ok: true, json: () => Promise.resolve({}) }),
);

function stubStaffSession() {
  mockUseSession.mockReturnValue({
    data: {
      user: {
        id: "staff-1",
        name: "Sam Editor",
        email: "sam@studio.test",
        image: null,
      },
    },
    status: "authenticated",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPathname = "/editor";
  vi.stubGlobal("fetch", fetchMock);
  stubStaffSession();
});

describe("WorkspaceSidebar · editor chrome", () => {
  it("renders the Ripple logo, an 'Editor' role pill, and the Dashboard nav", () => {
    render(
      <WorkspaceSidebarContent
        roleLabel="Editor"
        homeHref="/editor"
        navItems={EDITOR_NAV}
      />,
    );

    // Ripple logo (both theme variants) — the shared shell brand.
    expect(screen.getAllByAltText("RippleUGC logo").length).toBe(2);

    // Role indicator pill.
    const badge = screen.getByTestId("workspace-role-badge");
    expect(badge.textContent).toBe("Editor");

    // Nav item → /editor.
    const dash = screen.getByRole("link", { name: /dashboard/i });
    expect(dash.getAttribute("href")).toBe("/editor");
  });

  it("shows NO money/earnings/plan surface and fetches nothing", () => {
    const { container } = render(
      <WorkspaceSidebarContent
        roleLabel="Editor"
        homeHref="/editor"
        navItems={EDITOR_NAV}
      />,
    );

    expect(container.textContent ?? "").not.toMatch(FORBIDDEN);
    // No Finances / Payments links leaked into the staff nav.
    expect(container.querySelector('a[href*="finance"]')).toBeNull();
    expect(container.querySelector('a[href*="payment"]')).toBeNull();
    expect(container.querySelector('a[href="/pricing"]')).toBeNull();
    // The staff sidebar must NOT call /api/user/plan (or anything) on mount —
    // the creator sidebar does; staff earnings must never be fetched here.
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

/**
 * SETTINGS LIVES IN THE ACCOUNT MENU, NOT THE NAV.
 *
 * Owner, 2026-08-27, verbatim: *"editor settings shoudl be in the [account]
 * popup"*, shown the popup that holds Dark Mode and Sign out. So the row was
 * MOVED, never removed, and both halves are pinned here: it is not in the nav,
 * and it IS in the popup, pointing at the real page.
 *
 * A workspace that passes no `settingsHref` (the VA shell) must render the
 * popup exactly as before — that is the third test, and it is what keeps this
 * from becoming a surprise entry in somebody else's menu.
 */
describe("WorkspaceSidebar · Settings in the account menu", () => {
  it("renders Settings as the FIRST account-menu entry when a href is given", () => {
    render(
      <WorkspaceSidebarContent
        roleLabel="Editor"
        homeHref="/editor"
        navItems={EDITOR_NAV}
        settingsHref="/editor/settings"
      />,
    );

    // Closed menu: nothing yet.
    expect(screen.queryByTestId("workspace-account-settings")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "User menu" }));

    const settings = screen.getByTestId("workspace-account-settings");
    expect(settings).toHaveAttribute("href", "/editor/settings");

    // Ahead of the theme toggle, which is the menu's previous first entry.
    const theme = screen.getByRole("button", { name: /light mode|dark mode/i });
    expect(
      settings.compareDocumentPosition(theme) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("is NOT a nav row", () => {
    const { container } = render(
      <WorkspaceSidebarContent
        roleLabel="Editor"
        homeHref="/editor"
        navItems={EDITOR_NAV}
        settingsHref="/editor/settings"
      />,
    );

    // The nav element holds the page links; Settings must not be one of them.
    const nav = container.querySelector("nav");
    expect(nav?.querySelector('a[href="/editor/settings"]')).toBeNull();
  });

  it("without a settingsHref the menu is unchanged (VA shell)", () => {
    render(
      <WorkspaceSidebarContent
        roleLabel="VA"
        homeHref="/va"
        navItems={EDITOR_NAV}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "User menu" }));

    expect(screen.queryByTestId("workspace-account-settings")).toBeNull();
    expect(
      screen.getByRole("button", { name: /light mode|dark mode/i }),
    ).toBeInTheDocument();
  });
});

describe("WorkspaceSidebar · VA chrome", () => {
  beforeEach(() => {
    mockPathname = "/va";
  });

  it("renders a 'VA' role pill and BOTH VA nav items with correct hrefs", () => {
    render(
      <WorkspaceSidebarContent
        roleLabel="VA"
        homeHref="/va"
        navItems={VA_NAV}
      />,
    );

    expect(screen.getByTestId("workspace-role-badge").textContent).toBe("VA");
    expect(
      screen.getByRole("link", { name: /dashboard/i }).getAttribute("href"),
    ).toBe("/va");
    expect(
      screen.getByRole("link", { name: /warmup/i }).getAttribute("href"),
    ).toBe("/va/warmup");
  });

  it("marks ONLY the warmup item active on /va/warmup (home matches exactly)", () => {
    mockPathname = "/va/warmup";
    render(
      <WorkspaceSidebarContent
        roleLabel="VA"
        homeHref="/va"
        navItems={VA_NAV}
      />,
    );

    // A naive startsWith("/va") home match would light up BOTH — assert the
    // home item is NOT active while the deeper route is.
    expect(
      screen.getByRole("link", { name: /warmup/i }).getAttribute("aria-current"),
    ).toBe("page");
    expect(
      screen.getByRole("link", { name: /dashboard/i }).getAttribute("aria-current"),
    ).toBeNull();
  });

  it("marks ONLY the home item active on /va", () => {
    mockPathname = "/va";
    render(
      <WorkspaceSidebarContent
        roleLabel="VA"
        homeHref="/va"
        navItems={VA_NAV}
      />,
    );

    expect(
      screen.getByRole("link", { name: /dashboard/i }).getAttribute("aria-current"),
    ).toBe("page");
    expect(
      screen.getByRole("link", { name: /warmup/i }).getAttribute("aria-current"),
    ).toBeNull();
  });
});

describe("WorkspaceSidebar · creator opt-in affordance (GAP A)", () => {
  type UserOverrides = {
    role?: string;
    orgType?: string;
    isCreatorEnabled?: boolean;
    teamMemberships?: { orgType?: string; role?: string }[];
  };

  function stubSession(overrides: UserOverrides) {
    mockUpdate.mockResolvedValue(undefined);
    mockUseSession.mockReturnValue({
      data: {
        user: {
          id: "u-1",
          name: "Sam Editor",
          email: "sam@studio.test",
          image: null,
          ...overrides,
        },
      },
      status: "authenticated",
      update: mockUpdate,
    });
  }

  // Owner directive: only MANAGER/OWNER staff seats may create a creator
  // account — editors/VAs never see the affordance. The "shows" cases use a
  // MANAGER seat; dedicated cases below pin that EDITOR/HEAD_EDITOR/VA are hidden.
  const MANAGER_MEMBER: UserOverrides = {
    role: "CREATOR",
    teamMemberships: [{ role: "MANAGER", orgType: "BRAND" }],
  };
  // Round-3 dual accounts: a COMMUNITY-scoped MANAGER renders through this SAME
  // shell (/editor, /va), so the opt-in affordance must reach them too.
  const COMMUNITY_MANAGER_MEMBER: UserOverrides = {
    role: "CREATOR",
    teamMemberships: [{ role: "MANAGER", orgType: "COMMUNITY" }],
  };

  function renderSidebar() {
    return render(
      <WorkspaceSidebarContent
        roleLabel="Editor"
        homeHref="/editor"
        navItems={EDITOR_NAV}
      />,
    );
  }

  it("shows the Enable affordance for a brand MANAGER WITHOUT a creator account — and NOT the switch/disable", () => {
    stubSession({ ...MANAGER_MEMBER, isCreatorEnabled: false });
    renderSidebar();
    expect(screen.getByTestId("workspace-creator-enable")).toBeTruthy();
    expect(screen.queryByTestId("workspace-creator-switch")).toBeNull();
    expect(screen.queryByTestId("workspace-creator-disable")).toBeNull();
  });

  it("shows the switch + Disable action for a FLAGGED brand MANAGER — and NOT the Enable affordance", () => {
    stubSession({ ...MANAGER_MEMBER, isCreatorEnabled: true });
    renderSidebar();
    expect(screen.getByTestId("workspace-creator-switch")).toBeTruthy();
    expect(screen.getByTestId("workspace-creator-disable")).toBeTruthy();
    expect(screen.queryByTestId("workspace-creator-enable")).toBeNull();
  });

  it("shows the Enable affordance for a COMMUNITY MANAGER WITHOUT a creator account (round-3)", () => {
    stubSession({ ...COMMUNITY_MANAGER_MEMBER, isCreatorEnabled: false });
    renderSidebar();
    expect(screen.getByTestId("workspace-creator-enable")).toBeTruthy();
    expect(screen.queryByTestId("workspace-creator-switch")).toBeNull();
    expect(screen.queryByTestId("workspace-creator-disable")).toBeNull();
  });

  it("shows the switch + Disable action for a FLAGGED COMMUNITY MANAGER (round-3)", () => {
    stubSession({ ...COMMUNITY_MANAGER_MEMBER, isCreatorEnabled: true });
    renderSidebar();
    expect(screen.getByTestId("workspace-creator-switch")).toBeTruthy();
    expect(screen.getByTestId("workspace-creator-disable")).toBeTruthy();
    expect(screen.queryByTestId("workspace-creator-enable")).toBeNull();
  });

  it("shows an OWNER staff seat the Enable affordance too", () => {
    stubSession({
      role: "CREATOR",
      isCreatorEnabled: false,
      teamMemberships: [{ role: "OWNER", orgType: "BRAND" }],
    });
    renderSidebar();
    expect(screen.getByTestId("workspace-creator-enable")).toBeTruthy();
  });

  it("NEVER shows the affordance to an EDITOR seat (owner directive)", () => {
    stubSession({
      role: "CREATOR",
      isCreatorEnabled: false,
      teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }],
    });
    renderSidebar();
    expect(screen.queryByTestId("workspace-creator-enable")).toBeNull();
  });

  it("NEVER shows the affordance to a HEAD_EDITOR seat (owner directive)", () => {
    stubSession({
      role: "CREATOR",
      isCreatorEnabled: false,
      teamMemberships: [{ role: "HEAD_EDITOR", orgType: "BRAND" }],
    });
    renderSidebar();
    expect(screen.queryByTestId("workspace-creator-enable")).toBeNull();
  });

  it("NEVER shows the affordance to a VA seat (owner directive)", () => {
    stubSession({
      role: "CREATOR",
      isCreatorEnabled: false,
      teamMemberships: [{ role: "VA", orgType: "COMMUNITY" }],
    });
    renderSidebar();
    expect(screen.queryByTestId("workspace-creator-enable")).toBeNull();
  });

  it("never shows the Disable action to a FLAGGED EDITOR seat either (management is manager/owner only)", () => {
    // An editor who already had a creator account before the gate keeps it, but
    // the staff sidebar never surfaces the manage (disable) action for them.
    stubSession({
      role: "CREATOR",
      isCreatorEnabled: true,
      teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }],
    });
    renderSidebar();
    expect(screen.queryByTestId("workspace-creator-disable")).toBeNull();
    expect(screen.queryByTestId("workspace-creator-enable")).toBeNull();
  });

  it("never shows the staff Enable/Disable to the COMMUNITY OWNER (role BRAND, orgType COMMUNITY)", () => {
    // A flagged community leader uses the unified /settings CreatorAccountCard,
    // never the staff sidebar — mirrors the brand-owner exclusion below.
    stubSession({ role: "BRAND", orgType: "COMMUNITY", isCreatorEnabled: true });
    renderSidebar();
    expect(screen.queryByTestId("workspace-creator-enable")).toBeNull();
    expect(screen.queryByTestId("workspace-creator-disable")).toBeNull();
  });

  it("a COMMUNITY MANAGER with a stale (missing orgType) membership is NOT eligible — fail closed", () => {
    stubSession({ role: "CREATOR", isCreatorEnabled: false, teamMemberships: [{ role: "MANAGER" }] });
    renderSidebar();
    expect(screen.queryByTestId("workspace-creator-enable")).toBeNull();
  });

  it("shows NOTHING to a plain standalone creator (no team membership) — eligibility rail", () => {
    // MUTATION SMOKE anchor (b): if eligibility is broadened to "everyone",
    // this standalone creator would wrongly see the Enable affordance.
    stubSession({ role: "CREATOR", isCreatorEnabled: false, teamMemberships: [] });
    renderSidebar();
    expect(screen.queryByTestId("workspace-creator-enable")).toBeNull();
    expect(screen.queryByTestId("workspace-creator-switch")).toBeNull();
    expect(screen.queryByTestId("workspace-creator-disable")).toBeNull();
  });

  it("never shows the staff Enable/Disable to the org OWNER (role BRAND) — the owner uses the settings card", () => {
    // A flagged owner may see the convenience switch, but must NEVER get the
    // team-member Enable/Disable actions here.
    stubSession({ role: "BRAND", orgType: "BRAND", isCreatorEnabled: true });
    renderSidebar();
    expect(screen.queryByTestId("workspace-creator-enable")).toBeNull();
    expect(screen.queryByTestId("workspace-creator-disable")).toBeNull();
  });

  it("a MANAGER with a stale (missing orgType) membership claim is NOT eligible — fail closed", () => {
    stubSession({ role: "CREATOR", isCreatorEnabled: false, teamMemberships: [{ role: "MANAGER" }] });
    renderSidebar();
    expect(screen.queryByTestId("workspace-creator-enable")).toBeNull();
  });

  // NOTE: `fetch` is STUBBED ok:true here, so this test proves the CLIENT wiring
  // (POST → session refresh → navigate) but CANNOT prove the request survives the
  // middleware editor/VA confinement. That real reachability — an UNFLAGGED
  // editor/VA reaching /api/user/enable-creator through the confinement gate — is
  // pinned by the companion middleware test:
  //   __tests__/middleware-creator-dual-account.test.ts
  //   → "dual-account BOOTSTRAP — enable-creator reachable while UNFLAGGED".
  // A stubbed-fetch success must never again be mistaken for end-to-end reachability.
  it("clicking Enable POSTs, refreshes the session, and jumps to the creator dashboard", async () => {
    stubSession({ ...MANAGER_MEMBER, isCreatorEnabled: false });
    renderSidebar();
    fireEvent.click(screen.getByTestId("workspace-creator-enable"));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/user/enable-creator", {
        method: "POST",
      }),
    );
    await waitFor(() => expect(mockUpdate).toHaveBeenCalled());
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/dashboard"));
    expect(mockToast.error).not.toHaveBeenCalled();
  });

  it("announces the permanent MAX plan when the enable placed it (owner directive)", async () => {
    stubSession({ ...MANAGER_MEMBER, isCreatorEnabled: false });
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () =>
        Promise.resolve({
          success: true,
          isCreatorEnabled: true,
          maxGranted: true,
        }),
    });
    renderSidebar();
    fireEvent.click(screen.getByTestId("workspace-creator-enable"));

    await waitFor(() =>
      expect(mockToast.success).toHaveBeenCalledWith(
        "Creator account enabled. You're on the MAX plan.",
      ),
    );
    expect(mockToast.error).not.toHaveBeenCalled();
  });

  it("clicking Disable DELETEs and refreshes the session (re-locks)", async () => {
    stubSession({ ...MANAGER_MEMBER, isCreatorEnabled: true });
    renderSidebar();
    fireEvent.click(screen.getByTestId("workspace-creator-disable"));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/user/enable-creator", {
        method: "DELETE",
      }),
    );
    await waitFor(() => expect(mockUpdate).toHaveBeenCalled());
    // Disable stays in the staff workspace — no jump.
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("surfaces an error toast and does NOT navigate when the Enable write fails", async () => {
    stubSession({ ...MANAGER_MEMBER, isCreatorEnabled: false });
    fetchMock.mockResolvedValueOnce({
      ok: false,
      json: () => Promise.resolve({ error: "Failed to update creator account status" }),
    });
    renderSidebar();
    fireEvent.click(screen.getByTestId("workspace-creator-enable"));

    await waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith(
        "Failed to update creator account status",
      ),
    );
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("the Enable affordance leaks no money/earnings/plan copy", () => {
    stubSession({ ...MANAGER_MEMBER, isCreatorEnabled: false });
    const { container } = renderSidebar();
    expect(container.textContent ?? "").not.toMatch(FORBIDDEN);
  });
});

describe("WorkspaceSidebar · assignee-list position", () => {
  // Owner: "move that nav bar item to the bottom of the ordering" (editor
  // only). Position is a prop (`assigneeNavPosition`), not CSS order — these
  // assert the real DOM order the same way sidebar-combined-nav.test.tsx
  // does for its own section ordering.
  const ASSIGNEE_NAV = {
    sectionLabel: "Your clients",
    listEndpoint: "/api/editor/videos",
    responseKey: "students",
    hrefFor: (id: string) => `/editor/${id}`,
  };

  it('editor "bottom": the assignee section renders AFTER the page links', () => {
    const { container } = render(
      <WorkspaceSidebarContent
        roleLabel="Editor"
        homeHref="/editor"
        navItems={EDITOR_NAV}
        assigneeNav={ASSIGNEE_NAV}
        assigneeNavPosition="bottom"
      />,
    );

    const dashboardLink = screen.getByRole("link", { name: /dashboard/i });
    const assigneeLabel = screen.getByText("Your clients");
    expect(
      dashboardLink.compareDocumentPosition(assigneeLabel) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(container.textContent).not.toMatch(/your students/i);
  });

  it('VA (no position prop) keeps the DEFAULT "top" — assignee section renders BEFORE the page links, unchanged', () => {
    const { container } = render(
      <WorkspaceSidebarContent
        roleLabel="VA"
        homeHref="/va"
        navItems={VA_NAV}
        assigneeNav={{ ...ASSIGNEE_NAV, sectionLabel: "Your creators", hrefFor: (id) => `/va/${id}` }}
      />,
    );

    const dashboardLink = screen.getByRole("link", { name: /dashboard/i });
    const assigneeLabel = screen.getByText("Your creators");
    // The assignee label comes FIRST — dashboardLink follows it.
    expect(
      assigneeLabel.compareDocumentPosition(dashboardLink) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    void container;
  });

  it('editor "bottom" with the assignee list hidden (shouldShow false) leaves no gap/stray element at the bottom', () => {
    render(
      <WorkspaceSidebarContent
        roleLabel="Editor"
        homeHref="/editor"
        navItems={EDITOR_NAV}
        assigneeNav={{ ...ASSIGNEE_NAV, shouldShow: () => false }}
        assigneeNavPosition="bottom"
      />,
    );
    // Hidden before its gating fetch even resolves (fail-closed default) —
    // nothing named "Your clients" renders at all.
    expect(screen.queryByText("Your clients")).toBeNull();
  });
});

describe("WorkspaceSidebar · profile menu", () => {
  it("signs out to /login (preserving the workspace's sign-out target)", () => {
    render(
      <WorkspaceSidebarContent
        roleLabel="Editor"
        homeHref="/editor"
        navItems={EDITOR_NAV}
      />,
    );

    // Menu is closed initially — sign out is not reachable yet.
    expect(screen.queryByRole("button", { name: /sign out/i })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "User menu" }));
    fireEvent.click(screen.getByRole("button", { name: /sign out/i }));

    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(mockSignOut).toHaveBeenCalledWith({ callbackUrl: "/login" });
  });

  it("shows the staff identity (name + email), never a plan/upgrade CTA", () => {
    render(
      <WorkspaceSidebarContent
        roleLabel="Editor"
        homeHref="/editor"
        navItems={EDITOR_NAV}
      />,
    );

    expect(screen.getByText("Sam Editor")).toBeTruthy();
    expect(screen.getByText("sam@studio.test")).toBeTruthy();
    // Even with the profile menu OPEN there is no upgrade / manage-subscription.
    fireEvent.click(screen.getByRole("button", { name: "User menu" }));
    expect(screen.queryByText(/upgrade/i)).toBeNull();
    expect(screen.queryByText(/subscription/i)).toBeNull();
    expect(screen.queryByText(/manage subscription/i)).toBeNull();
  });
});
