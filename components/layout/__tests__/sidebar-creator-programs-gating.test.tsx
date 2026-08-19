// @vitest-environment jsdom
/**
 * Sidebar · WHEN the community program group (CreatorProgramNav) mounts.
 *
 * ── CONTRACT CHANGE (own-community sidebar fix) ────────────────────────────
 * This file previously asserted the OPPOSITE for org-account sessions: that a
 * BRAND org owner and a COMMUNITY org owner must NEVER fetch /api/creator/
 * programs, because the group was conceived as belonging to the creator nav
 * section and org accounts have no creator nav.
 *
 * That was the bug. A community founder holds no BrandMembership in their own
 * community, so ownership lives in BrandTeamMember — and the mount gate stopped
 * the request before the union query could ever surface it. The reported
 * symptom: *"I don't see my own community that I've created as a creator. I only
 * see the one I'm joined to."*
 *
 * The gate is now `!impersonating && !coachOnlyNav`. WHAT appears is decided by
 * the server (each row tagged MEMBER / OWNER / STAFF) and by CreatorProgramNav
 * (which renders MEMBER + OWNER and drops STAFF, and self-hides when empty), so
 * mounting for an org session is safe: an org with nothing to show renders
 * nothing. The two org-account tests below are rewritten to pin the NEW rule;
 * the coach-only and View-as tests are UNCHANGED and still pin the old one,
 * because those two exclusions are deliberate — a coaching account is "part of
 * the team", which the owner said must not clutter the sidebar.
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
          const { initial, animate, exit, transition, whileTap, layoutId, ...rest } = props;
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
vi.mock("@/lib/theme-context", () => ({ useTheme: () => ({ theme: "dark", toggle: vi.fn() }) }));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn() }),
}));

const mockImpersonation = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/use-impersonation", () => ({
  useImpersonationStatus: () => mockImpersonation(),
}));
vi.mock("@/lib/admin/use-admin-impersonation", () => ({
  useAdminImpersonationStatus: () => ({ impersonating: false, target: null, loading: false }),
}));
vi.mock("@/components/creator/useCreatorOnboardingRoadmap", () => ({
  useCreatorOnboardingRoadmap: () => ({ roadmap: null, loading: false, reload: vi.fn() }),
}));

import { SidebarContent } from "@/components/layout/Sidebar";

const fetchMock = vi.fn();

function programsCallCount(): number {
  return fetchMock.mock.calls.filter((c) => String(c[0]).includes("/api/creator/programs")).length;
}

/** Default stub: one JOINED community. */
function stubFetch(
  programs: unknown[] = [
    {
      id: "community-1",
      name: "Creator Catalyst",
      orgType: "COMMUNITY",
      roadmapEnabled: true,
      opportunitiesEnabled: true,
      relation: "MEMBER",
    },
  ],
) {
  fetchMock.mockImplementation((url: RequestInfo | URL) => {
    const u = String(url);
    if (u.includes("/api/creator/programs")) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ programs }) });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  stubFetch();
  mockImpersonation.mockReturnValue({ impersonating: false, name: null, image: null });
});

describe("Sidebar · CreatorProgramNav mount gating", () => {
  it("fetches /api/creator/programs and renders the group for a bare creator session", async () => {
    mockUseSession.mockReturnValue({
      data: { user: { id: "creator-1", role: "CREATOR", name: "Cam", email: "cam@example.com" } },
      status: "authenticated",
    });
    render(<SidebarContent />);
    // The org names its own menu now; the hat is no longer welded into a heading.
    expect(await screen.findByRole("button", { name: /Creator Catalyst/i })).toBeTruthy();
    expect(programsCallCount()).toBeGreaterThanOrEqual(1);
  });

  // REWRITTEN (was: "does NOT fetch … for a BRAND org-owner session"). A brand
  // org owner may separately hold an OWNER seat on a COMMUNITY org, and that is
  // the only thing the union query can surface for them — so the fetch must
  // happen. With nothing to show the component renders nothing, which is what
  // keeps this safe rather than noisy.
  it("DOES fetch for a BRAND org-owner session, and renders nothing when they own no community", async () => {
    stubFetch([]);
    mockUseSession.mockReturnValue({
      data: {
        user: { id: "brand-1", role: "BRAND", orgType: "BRAND", name: "Acme", email: "acme@example.com" },
      },
      status: "authenticated",
    });
    render(<SidebarContent />);
    await waitFor(() => expect(programsCallCount()).toBeGreaterThanOrEqual(1));
    expect(screen.queryByText(/Creator Catalyst/)).toBeNull();
  });

  // REWRITTEN TWICE. First (was: "does NOT fetch … for a COMMUNITY org-owner
  // session") for the reported bug: the community org account logged in as
  // itself must see its community in the sidebar. Then again when the owner
  // ruled that an "Owner ·" program group is a DUPLICATE of the community
  // WORKSPACE nav that already represents that org ("owner view shuold Not be
  // separate"). So the fetch still happens and the community is still on
  // screen — through the workspace nav, with no second dropdown beside it.
  it("DOES fetch for a COMMUNITY org-owner session; the workspace nav represents the org and the program nav adds no duplicate", async () => {
    stubFetch([
      {
        id: "community-1",
        name: "Creator Catalyst",
        orgType: "COMMUNITY",
        roadmapEnabled: true,
        opportunitiesEnabled: true,
        relation: "OWNER",
      },
    ]);
    mockUseSession.mockReturnValue({
      data: {
        user: { id: "community-1", role: "BRAND", orgType: "COMMUNITY", name: "Leader", email: "leader@example.com" },
      },
      status: "authenticated",
    });
    render(<SidebarContent />);
    // The org IS represented — by its own community workspace nav.
    expect(
      (await screen.findByRole("link", { name: /^creators$/i })).getAttribute("href"),
    ).toBe("/community/creators");
    await waitFor(() => expect(programsCallCount()).toBeGreaterThanOrEqual(1));
    // ...and NOT a second time as an "Owner ·" program dropdown.
    expect(screen.queryByRole("button", { name: /Creator Catalyst/i })).toBeNull();
    expect(screen.queryByText("Leader dashboard")).toBeNull();
  });

  // UNCHANGED — a provisioned coaching account IS "part of the team", and the
  // owner's rule is that such a community must not clutter their sidebar.
  it("does NOT fetch /api/creator/programs for a coach-ONLY team-member session", async () => {
    mockUseSession.mockReturnValue({
      data: {
        user: {
          id: "coach-1",
          role: "CREATOR",
          name: "Coach",
          email: "coach@example.com",
          isCoachingAccount: true,
          teamMemberships: [{ brandId: "org-1", role: "MANAGER", orgType: "BRAND" }],
        },
      },
      status: "authenticated",
    });
    render(<SidebarContent />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(programsCallCount()).toBe(0);
  });

  // UNCHANGED — the read-only "View as" surface renders the plain creator nav,
  // and /api/creator/programs independently fails closed to an empty list.
  it("does NOT fetch /api/creator/programs while a read-only 'View as' impersonation is live", async () => {
    mockImpersonation.mockReturnValue({ impersonating: true, name: "Member", image: null });
    mockUseSession.mockReturnValue({
      data: { user: { id: "leader-1", role: "BRAND", orgType: "COMMUNITY", name: "Leader", email: "leader@example.com" } },
      status: "authenticated",
    });
    render(<SidebarContent />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(programsCallCount()).toBe(0);
  });

  it("DOES fetch for a hybrid creator+coach session (the 'Creator' section renders its own programs)", async () => {
    mockUseSession.mockReturnValue({
      data: {
        user: {
          id: "hybrid-1",
          role: "CREATOR",
          name: "Hybrid",
          email: "hybrid@example.com",
          teamMemberships: [{ brandId: "org-1", role: "MANAGER", orgType: "BRAND" }],
        },
      },
      status: "authenticated",
    });
    render(<SidebarContent />);
    await waitFor(() => expect(programsCallCount()).toBeGreaterThanOrEqual(1));
  });
});
