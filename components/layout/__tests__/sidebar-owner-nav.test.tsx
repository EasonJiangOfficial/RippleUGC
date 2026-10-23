// @vitest-environment jsdom
/**
 * Sidebar · the owner-who-is-also-a-student report (2026-08-18), verbatim:
 *
 *   "im trying to find editors or team page but I cant from owner side, im an
 *    owner and student in the community is that the problem, also theres 2
 *    different parts of the nav bar for some reaosn, combine it into the
 *    collapsable one, if im both sutdent and owner, I should see settings for
 *    both"
 *
 * That account is role CREATOR with an OWNER `BrandTeamMember` seat on a
 * COMMUNITY org AND a `BrandMembership` in the same community — so the sidebar
 * renders its leader (Community) nav, and /api/creator/programs reports the
 * community as MEMBER (a live membership outranks ownership in the route's
 * dedup). Three things were wrong, one per describe below.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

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
  usePathname: () => "/dashboard",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

const mockUseSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth/react", () => ({ useSession: () => mockUseSession() }));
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

const COMMUNITY_SEAT = (role: string) => ({
  brandId: "community-1",
  role,
  orgType: "COMMUNITY",
});

function stubSession(user: Record<string, unknown>) {
  mockUseSession.mockReturnValue({
    data: {
      user: {
        id: "user-1",
        name: "Eason",
        email: "eason@example.com",
        ...user,
      },
    },
    status: "authenticated",
  });
}

/** One community: the leader nav's settings + the program row for the same org. */
function stubFetch(opts: { hiddenNavItems?: string[]; programs?: unknown[] } = {}) {
  const { hiddenNavItems = [], programs = [] } = opts;
  fetchMock.mockImplementation((url: RequestInfo | URL) => {
    const u = String(url);
    if (u.includes("/api/creator/programs")) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ programs }) });
    }
    if (u.includes("/settings")) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ hiddenNavItems }),
      });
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

/**
 * Staff chrome in the SIDEBAR is now a single Team row: the Editors and VAs
 * pages merged into tabs on /{org}/team, so three rows pointing at one page
 * went away. The `editors` / `vas` KEYS did not — they still gate the org's
 * editor/VA APIs and the per-person detail routes, and they now remove the
 * matching TAB. Every seat-governance property below is asserted here on the
 * row that still exists, and on the tab surface in
 * components/team/__tests__/OrgTeamPageView.test.tsx. Both halves are named in
 * each test so neither can be dropped quietly.
 *
 * The `editors` / `vas` entries are deliberately NOT asserted absent here: the
 * rows are gone unconditionally, so such an assertion would pass without
 * testing anything.
 */
const staffLinks = () => ({
  team: !!screen.queryByRole("link", { name: /^team$/i }),
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  stubFetch();
});

describe("BUG 1 · staff nav follows the SEAT, not the primary role", () => {
  // The Editors/VAs half of this repro is the same seat reaching all three
  // TABS: see "a seat, not the primary role, is what shows the tabs" in
  // components/team/__tests__/OrgTeamPageView.test.tsx.
  it("REPRO: a community OWNER whose role is CREATOR sees the Team chrome", async () => {
    stubSession({ role: "CREATOR", teamMemberships: [COMMUNITY_SEAT("OWNER")] });
    render(<SidebarContent />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(() => expect(staffLinks().team).toBe(true));
    expect(staffLinks()).toEqual({ team: true });
  });

  it("LOAD-BEARING NEGATIVE: a plain creator with no seat sees none of them", async () => {
    stubSession({ role: "CREATOR", teamMemberships: [] });
    render(<SidebarContent />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(staffLinks()).toEqual({ team: false });
  });

  // INVERTED (was "an OWNER seat is UNGATED by the Team-members toggles").
  // That exemption is the reported bug — an owner switched a feature off and
  // it stayed in their nav. OWNER and MANAGER are ONE group now, so the
  // group's own key removes the row for an OWNER seat too.
  it("an OWNER seat IS governed by the Owners & Managers toggles", async () => {
    stubFetch({ hiddenNavItems: ["staff:manager:team"] });
    stubSession({ role: "CREATOR", teamMemberships: [COMMUNITY_SEAT("OWNER")] });
    render(<SidebarContent />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(() => expect(staffLinks().team).toBe(false));
    expect(staffLinks()).toEqual({ team: false });
    // Scoped to the ONE key: an unrelated leader row is untouched.
    expect(screen.queryByRole("link", { name: /^creators$/i })).toBeTruthy();
  });

  it("a MANAGER seat is governed by exactly the same key as the owner", async () => {
    stubFetch({ hiddenNavItems: ["staff:manager:team"] });
    stubSession({
      role: "CREATOR",
      teamMemberships: [COMMUNITY_SEAT("MANAGER")],
    });
    render(<SidebarContent />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(() => expect(staffLinks().team).toBe(false));
    expect(staffLinks()).toEqual({ team: false });
    expect(screen.queryByRole("link", { name: /^creators$/i })).toBeTruthy();
  });

  it("an OWNER seat is untouched by the EDITOR and VA toggles", async () => {
    stubFetch({
      hiddenNavItems: [
        "staff:editor:team",
        "staff:va:team",
        "staff:editor:editors",
      ],
    });
    stubSession({ role: "CREATOR", teamMemberships: [COMMUNITY_SEAT("OWNER")] });
    render(<SidebarContent />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(() => expect(staffLinks().team).toBe(true));
    expect(staffLinks()).toEqual({ team: true });
    // `staff:editor:editors` above must not reach the owner's Editors TAB
    // either — asserted in OrgTeamPageView.test.tsx ("another role's key
    // leaves the owner's own tabs alone").
  });

  /**
   * REWRITTEN 2026-08-28 (role-visibility audit). This case used to assert
   * that an EDITOR seat "sees staff chrome" — that a hybrid creator+editor got
   * the org's LEADER nav (Creators / Team / Creator Payments …) inside their
   * CREATOR sidebar, minus whatever the editor toggles removed. That was the
   * defect, not the contract: middleware confines an EDITOR seat to /editor,
   * so every one of those rows bounced straight back. Ten dead rows on 100% of
   * approved editors who also hold a creator account.
   *
   * The leader nav now requires a LEADER seat (`staffRoleFromSeat` === manager
   * — OWNER / role=BRAND / MANAGER). The per-role toggle plumbing this case
   * used to cover is still asserted, on the roles that actually render an org
   * nav, by the OWNER and MANAGER cases above and by
   * components/team/__tests__/OrgTeamPageView.test.tsx.
   */
  it("an EDITOR seat gets NO org leader nav — it is confined to /editor", async () => {
    stubFetch({ hiddenNavItems: [] });
    stubSession({ role: "CREATOR", teamMemberships: [COMMUNITY_SEAT("EDITOR")] });
    render(<SidebarContent />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(staffLinks()).toEqual({ team: false });
    // The whole section is gone, not merely the rows a toggle named.
    expect(screen.queryByRole("link", { name: /^creators$/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /creator payments/i })).toBeNull();
  });

  it("a VA seat gets no org leader nav either — same confinement", async () => {
    stubFetch({ hiddenNavItems: [] });
    stubSession({ role: "CREATOR", teamMemberships: [COMMUNITY_SEAT("VA")] });
    render(<SidebarContent />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(staffLinks()).toEqual({ team: false });
    expect(screen.queryByRole("link", { name: /^creators$/i })).toBeNull();
  });

  // MUTATION-SMOKE contrast: the gate is the SEAT, not "hybrids get nothing".
  it("CONTRAST: a MANAGER seat still gets the whole leader section", async () => {
    stubFetch({ hiddenNavItems: [] });
    stubSession({
      role: "CREATOR",
      teamMemberships: [COMMUNITY_SEAT("MANAGER")],
    });
    render(<SidebarContent />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(() => expect(staffLinks().team).toBe(true));
    expect(screen.queryByRole("link", { name: /^creators$/i })).toBeTruthy();
  });
});

describe("BUG 2 · one nav, not two", () => {
  const MEMBER_ROW = {
    id: "community-1",
    name: "User Generated Money",
    orgType: "COMMUNITY",
    roadmapEnabled: true,
    opportunitiesEnabled: true,
    relation: "MEMBER",
  };

  it("the student block is a nested tree INSIDE the one nav, under a single shared header", async () => {
    stubFetch({ programs: [MEMBER_ROW] });
    stubSession({ role: "CREATOR", teamMemberships: [COMMUNITY_SEAT("OWNER")] });
    const { container } = render(<SidebarContent />);

    const row = await screen.findByRole("button", { name: /User Generated Money/i });
    // ONE "Communities" header over the whole block — the restored look. What
    // read as a second nav bar was one full section heading PER program, not
    // this single label.
    expect(screen.getAllByText("Communities")).toHaveLength(1);
    // The org row is the collapse toggle.
    expect(row.getAttribute("aria-expanded")).toBeTruthy();
    // ...and it lives INSIDE the one <nav>, not in a block beside it.
    const nav = container.querySelector('[data-testid="sidebar-nav"]');
    expect(nav?.contains(row)).toBe(true);
    // The items hang off an indent rail, not full-size icon rows.
    const todos = screen.getByRole("link", { name: /^to-dos$/i });
    expect(todos.closest(".border-l")).toBeTruthy();
    expect(todos.className).toContain("text-xs");
  });

  it("both hats stay legible: the leader section AND the student section for the same org", async () => {
    stubFetch({ programs: [MEMBER_ROW] });
    stubSession({ role: "CREATOR", teamMemberships: [COMMUNITY_SEAT("OWNER")] });
    render(<SidebarContent />);

    await screen.findByRole("button", { name: /User Generated Money/i });
    // The leader hat keeps the sidebar's existing "Community" heading...
    expect(screen.getByText("Community")).toBeTruthy();
    // ...with its leader rows, while the student hat has the member-view rows.
    expect(
      screen.getByRole("link", { name: /^creators$/i }).getAttribute("href"),
    ).toBe("/community/creators");
    expect(
      screen.getByRole("link", { name: /^to-dos$/i }).getAttribute("href"),
    ).toBe("/community-view/community-1?tab=todos");
  });

  it("an OWNED program gets NO program-nav menu at all — the workspace nav already is that view", async () => {
    stubFetch({
      programs: [{ ...MEMBER_ROW, relation: "OWNER" }],
    });
    stubSession({ role: "CREATOR", teamMemberships: [COMMUNITY_SEAT("OWNER")] });
    render(<SidebarContent />);

    // The leader nav is on screen for this session...
    expect(
      (await screen.findByRole("link", { name: /^creators$/i })).getAttribute("href"),
    ).toBe("/community/creators");
    // ...so there is no "Owner ·" dropdown beside it, and no Communities block
    // at all once the owned row is the only one.
    expect(screen.queryByRole("button", { name: /User Generated Money/i })).toBeNull();
    expect(screen.queryByText("Communities")).toBeNull();
    expect(screen.queryByText("Leader dashboard")).toBeNull();
    // "Student view" moved to the leader dashboard header.
    expect(screen.queryByText("Student view")).toBeNull();
  });

  it("the merged sections follow the sidebar into the icon rail instead of disappearing", async () => {
    stubFetch({ programs: [MEMBER_ROW] });
    stubSession({ role: "CREATOR", teamMemberships: [COMMUNITY_SEAT("OWNER")] });
    render(<SidebarContent collapsed />);

    // The rail names the org too — several program groups stack the same
    // icons, so the label alone would not say which org a row belongs to.
    const todos = await screen.findByRole("link", {
      name: "To-Dos · User Generated Money",
    });
    expect(todos.getAttribute("href")).toBe("/community-view/community-1?tab=todos");
    expect(screen.queryByText("Communities")).toBeNull();
    expect(screen.queryByRole("button", { name: /User Generated Money/i })).toBeNull();
  });
});

describe("BUG 3 · settings reachable from the org hat too", () => {
  it("the community nav carries a Settings row (it used to be avatar-menu only)", async () => {
    stubSession({ role: "CREATOR", teamMemberships: [COMMUNITY_SEAT("OWNER")] });
    render(<SidebarContent />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const settings = await screen.findByRole("link", { name: /^settings$/i });
    expect(settings.getAttribute("href")).toBe("/settings");
  });
});
