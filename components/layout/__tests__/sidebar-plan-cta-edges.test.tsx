// @vitest-environment jsdom
/**
 * Sidebar · the plan-CTA guards the upgrade entry ADDED but nothing pinned.
 *
 * sidebar-upgrade-entry.test.tsx covers WHICH PLANS see the entry. It renders
 * every case with a plan fetch that resolves, on a settled account. The three
 * guards that live beside `UPGRADEABLE_PLANS.includes(userPlan)` are the ones
 * with no test:
 *
 *   1. `planLoaded` — `planData` defaults to `{ plan: "FREE" }`, and the block
 *      now PRINTS the plan. Without the guard, every creator on every plan sees
 *      "Current plan · FREE / Upgrade" for the length of the fetch, and a
 *      creator whose fetch never lands (offline, 500, logged-out race) is told
 *      they are on FREE permanently. The old copy said only "Upgrade to Pro",
 *      which is why the old code could get away with no such guard.
 *
 *   2. `!isExpiring` — new on this branch and unreachable under the old
 *      FREE-only gate (`isExpiring` requires plan PRO). Without it an expiring
 *      PRO gets TWO plan CTAs stacked: "Current plan · PRO / Upgrade" and
 *      "Pro expires in N days / Regain Pro".
 *
 *   3. ...and the boundary the same expression owns: `planExpiresAt` in the
 *      PAST is not expiring, so that creator is a plain PRO and IS upgradeable.
 *
 * RED-GREEN NOTE for guard 2: reverting Sidebar.tsx wholesale does NOT turn
 * that test red, because the old FREE-only gate excluded an expiring PRO for a
 * different reason. It was proved by deleting the `!isExpiring &&` line alone,
 * which fails it ("Current plan · PRO" renders beside the expiry block).
 *
 * Harness copied from sidebar-upgrade-entry.test.tsx — same mocks, same order.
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
vi.mock("@/lib/community/use-impersonation", () => ({
  useImpersonationStatus: () => ({ impersonating: false, name: null, image: null }),
}));
vi.mock("@/lib/admin/use-admin-impersonation", () => ({
  useAdminImpersonationStatus: () => ({ impersonating: false, target: null, loading: false }),
}));
vi.mock("@/components/creator/useCreatorOnboardingRoadmap", () => ({
  useCreatorOnboardingRoadmap: () => ({ roadmap: null, loading: false, reload: vi.fn() }),
}));

import { SidebarContent } from "@/components/layout/Sidebar";

const DAY = 24 * 60 * 60 * 1000;

/** Mount with a `/api/user/plan` response the caller decides. */
function mountWith(planResponse: () => Promise<unknown>) {
  const fetchMock = vi.fn((url: RequestInfo | URL) => {
    const href = String(url);
    if (href.includes("/api/user/plan")) return planResponse();
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<SidebarContent />);
  return fetchMock;
}

function okPlan(body: Record<string, unknown>) {
  return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
}

/** The sidebar's own upgrade CTA, by its visible label, under any wording. */
function upgradeCta() {
  return screen.queryByRole("link", { name: /upgrade/i });
}

/** Let the render settle so an ABSENCE assertion is not just "too early". */
async function settle() {
  await waitFor(() => expect(screen.getAllByRole("link").length).toBeGreaterThan(0));
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUseSession.mockReturnValue({
    data: { user: { id: "creator-1", role: "CREATOR", name: "Cami Creator", email: "cami@example.com" } },
    status: "authenticated",
  });
});

describe("Sidebar · the plan CTA states no plan it has not loaded", () => {
  it("sells nothing while /api/user/plan is still in flight", async () => {
    // Never resolves — the first paint, and every paint on a slow connection.
    mountWith(() => new Promise(() => {}));
    await settle();

    expect(upgradeCta()).toBeNull();
    expect(screen.queryByText(/current plan/i)).toBeNull();
  });

  it("sells nothing when /api/user/plan fails — a PRO creator is never told they are FREE", async () => {
    const fetchMock = mountWith(() =>
      Promise.resolve({ ok: false, status: 500, json: () => Promise.reject(new Error("no body")) }),
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/user/plan"));
    await settle();

    expect(upgradeCta()).toBeNull();
    expect(screen.queryByText(/current plan/i)).toBeNull();
  });
});

describe("Sidebar · an expiring PRO gets ONE plan CTA, not two", () => {
  it("shows the expiry block only — no 'Current plan · PRO / Upgrade' beside it", async () => {
    const fetchMock = mountWith(() =>
      okPlan({
        plan: "PRO",
        trialUser: false,
        trial: { isTrialing: false, trialExpired: false, daysLeft: 0 },
        planExpiresAt: new Date(Date.now() + 9 * DAY).toISOString(),
      }),
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/user/plan"));

    // The specific block an expiring PRO is meant to get.
    expect(await screen.findByText(/pro expires in \d+ days?/i)).toBeTruthy();
    // ...and not the generic one on top of it.
    expect(screen.queryByText(/current plan · PRO/i)).toBeNull();
    expect(screen.queryByTestId("sidebar-upgrade")).toBeNull();
  });

  it("an expiry already in the PAST is not 'expiring' — that creator is a plain PRO and IS sold MAX", async () => {
    const fetchMock = mountWith(() =>
      okPlan({
        plan: "PRO",
        trialUser: false,
        trial: { isTrialing: false, trialExpired: false, daysLeft: 0 },
        planExpiresAt: new Date(Date.now() - 1 * DAY).toISOString(),
      }),
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/user/plan"));

    expect(await screen.findByTestId("sidebar-upgrade")).toBeTruthy();
    expect(screen.getByText(/current plan · PRO/i)).toBeTruthy();
    expect(screen.queryByText(/pro expires in/i)).toBeNull();
  });
});
