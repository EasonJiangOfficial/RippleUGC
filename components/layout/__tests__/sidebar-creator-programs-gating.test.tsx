// @vitest-environment jsdom
/**
 * Sidebar · WHEN the creator program dropdown (CreatorProgramNav) mounts.
 *
 * The group must appear for a genuine creator session (bare creator, and a
 * hybrid creator+coach's "Creator" section) but must NEVER fetch/render for
 * an org owner session (no creator nav at all), a coach-ONLY session, or
 * while a read-only "View as" impersonation is live — the Sidebar's own
 * `impersonating` branch renders the plain creator nav with no program
 * group, and /api/creator/programs independently fails closed to an empty
 * list for that case (see its route test) — this file pins the CLIENT side
 * of that gate: the fetch must not even fire.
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

function stubFetch() {
  fetchMock.mockImplementation((url: RequestInfo | URL) => {
    const u = String(url);
    if (u.includes("/api/creator/programs")) {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            programs: [
              {
                id: "community-1",
                name: "Creator Catalyst",
                orgType: "COMMUNITY",
                roadmapEnabled: true,
                opportunitiesEnabled: true,
              },
            ],
          }),
      });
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
    expect(await screen.findByText("Creator Catalyst")).toBeTruthy();
    expect(programsCallCount()).toBeGreaterThanOrEqual(1);
  });

  it("does NOT fetch /api/creator/programs for a BRAND org-owner session (no creator nav)", async () => {
    mockUseSession.mockReturnValue({
      data: {
        user: { id: "brand-1", role: "BRAND", orgType: "BRAND", name: "Acme", email: "acme@example.com" },
      },
      status: "authenticated",
    });
    render(<SidebarContent />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(programsCallCount()).toBe(0);
    expect(screen.queryByText("Creator Catalyst")).toBeNull();
  });

  it("does NOT fetch /api/creator/programs for a COMMUNITY org-owner session", async () => {
    mockUseSession.mockReturnValue({
      data: {
        user: { id: "community-1", role: "BRAND", orgType: "COMMUNITY", name: "Leader", email: "leader@example.com" },
      },
      status: "authenticated",
    });
    render(<SidebarContent />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(programsCallCount()).toBe(0);
  });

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
