// @vitest-environment jsdom
/**
 * Sidebar · the upgrade entry (owner: "in their app they should see on the
 * sidebar an option to upgrade").
 *
 * Two properties, and the second is the one worth a test:
 *
 *   1. A user who HAS somewhere to upgrade to sees the entry, labelled with the
 *      plan they are actually on — an honest prompt, not a generic ad. LITE is
 *      the case that matters, because the V2 launch migration
 *      (20260814120000_v2_all_users_to_lite) puts essentially the whole user
 *      base there; the gate used to be `userPlan === "FREE"`, which would have
 *      rendered this for almost nobody the day V2 ships.
 *
 *   2. A user on the TOP tier does NOT. A permanent dead "Upgrade" link on a
 *      MAX account advertises a tier that does not exist.
 *
 * The harness (framer-motion passthrough, next-auth/theme/toast/impersonation
 * mocks) is the same one `sidebar-no-ultra-promo.test.tsx` uses.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";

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

import { SidebarContent } from "@/components/layout/Sidebar";

/** A settled, non-trial creator on `plan` — no trial, no expiry, no subscription noise. */
function mountAs(plan: string, planExpiresAt?: string, planResponse?: Promise<unknown>) {
  const fetchMock = vi.fn((url: RequestInfo | URL) => {
    const href = String(url);
    if (href.includes("/api/user/plan")) {
      return planResponse ?? Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            plan,
            planExpiresAt,
            trialUser: false,
            trial: { isTrialing: false, trialExpired: false, daysLeft: 0 },
          }),
      });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<SidebarContent />);
  return fetchMock;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUseSession.mockReturnValue({
    data: { user: { id: "creator-1", role: "CREATOR", name: "Cami Creator", email: "cami@example.com" } },
    status: "authenticated",
  });
});

describe("Sidebar · upgrade entry", () => {
  it("does not guess a current plan or offer an upgrade while the plan fetch is pending", async () => {
    let resolvePlan!: (value: unknown) => void;
    const response = new Promise(resolve => { resolvePlan = resolve; });
    const fetchMock = mountAs("PRO", undefined, response);
    await act(async () => { await Promise.resolve(); });
    expect(fetchMock).toHaveBeenCalledWith("/api/user/plan");
    expect(screen.queryByText(/current plan/i)).toBeNull();
    expect(screen.queryByTestId("sidebar-upgrade")).toBeNull();

    // Prove the request was genuinely pending, not a broken fixture that can
    // never show the entry: the same mounted sidebar updates once it resolves.
    await act(async () => {
      resolvePlan({ ok: true, json: async () => ({ plan: "PRO", trialUser: false }) });
      await response;
    });
    expect(await screen.findByText(/current plan · PRO/i)).toBeTruthy();
    expect(screen.getByTestId("sidebar-upgrade")).toBeTruthy();
  });

  it("does not guess a plan or offer an upgrade after the initial plan fetch fails", async () => {
    const response = Promise.resolve({ ok: false, status: 500 });
    const fetchMock = mountAs("PRO", undefined, response);
    // Await the actual response inside act so absence is checked after the
    // fetch callback and resulting React work, not merely after first paint.
    await act(async () => { await response; });
    expect(fetchMock).toHaveBeenCalledWith("/api/user/plan");
    expect(screen.queryByText(/current plan/i)).toBeNull();
    expect(screen.queryByTestId("sidebar-upgrade")).toBeNull();
  });

  it("shows only the expiry action for a PRO plan expiring in the future", async () => {
    mountAs("PRO", new Date(Date.now() + 9 * 86_400_000).toISOString());
    expect(await screen.findByText(/pro expires in \d+ days?/i)).toBeTruthy();
    expect(screen.queryByText(/current plan/i)).toBeNull();
    expect(screen.queryByTestId("sidebar-upgrade")).toBeNull();
  });

  it("offers the ordinary upgrade for a PRO plan whose expiry is already past", async () => {
    mountAs("PRO", new Date(Date.now() - 86_400_000).toISOString());
    expect(await screen.findByText(/current plan · PRO/i)).toBeTruthy();
    expect(screen.getByTestId("sidebar-upgrade").getAttribute("href")).toBe("/pricing");
    expect(screen.queryByText(/pro expires in/i)).toBeNull();
  });

  it("shows it to a LITE creator, and names the plan they are on", async () => {
    const fetchMock = mountAs("LITE");
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/user/plan"));

    const link = await screen.findByTestId("sidebar-upgrade");
    expect(link).toBeTruthy();
    // Honest, not generic: the prompt states the current plan.
    expect(screen.getByText(/current plan · LITE/i)).toBeTruthy();
  });

  it("links to the real pricing destination, not a new route", async () => {
    const fetchMock = mountAs("LITE");
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/user/plan"));

    const link = await screen.findByTestId("sidebar-upgrade");
    expect(link.getAttribute("href")).toBe("/pricing");
  });

  it("shows it to a FREE creator (pre-migration rows, and coaching accounts)", async () => {
    const fetchMock = mountAs("FREE");
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/user/plan"));

    expect(await screen.findByTestId("sidebar-upgrade")).toBeTruthy();
  });

  it("shows it to a PRO creator — PRO → MAX is a real upgrade", async () => {
    const fetchMock = mountAs("PRO");
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/user/plan"));

    expect(await screen.findByTestId("sidebar-upgrade")).toBeTruthy();
  });

  // ═══ THE PROPERTY THAT MATTERS: no dead link on the top tier ═══
  it("NEVER shows it to a MAX creator (top billable tier — nowhere to upgrade)", async () => {
    const fetchMock = mountAs("MAX");
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/user/plan"));

    // Settle the post-fetch render before asserting an absence.
    await waitFor(() => expect(screen.getAllByRole("link").length).toBeGreaterThan(0));
    expect(screen.queryByTestId("sidebar-upgrade")).toBeNull();
  });

  it("NEVER shows it on the ADMIN tier (not a billing tier at all)", async () => {
    const fetchMock = mountAs("ADMIN");
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/user/plan"));

    await waitFor(() => expect(screen.getAllByRole("link").length).toBeGreaterThan(0));
    expect(screen.queryByTestId("sidebar-upgrade")).toBeNull();
  });
});
