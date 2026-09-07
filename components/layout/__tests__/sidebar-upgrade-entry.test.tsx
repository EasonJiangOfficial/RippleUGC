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
 * ⚠️ LITE IS THE V2 TIER AND IS INERT ON THIS BRANCH. `enum Plan`
 * (prisma/schema.prisma) here is FREE|PRO|MAX|ADMIN, so no live row is ever
 * LITE on main — the LITE cases below drive the component through a plan
 * string it will only really see after the V2 migration. They are kept so this
 * file stays byte-identical to the one on `v2/catchup`; the case that matters
 * on main today is PRO.
 *
 * The harness (framer-motion passthrough, next-auth/theme/toast/impersonation
 * mocks) is the same one `sidebar-no-ultra-promo.test.tsx` uses.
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

import { SidebarContent } from "@/components/layout/Sidebar";

/** A settled, non-trial creator on `plan` — no trial, no expiry, no subscription noise. */
function mountAs(plan: string) {
  const fetchMock = vi.fn((url: RequestInfo | URL) => {
    const href = String(url);
    if (href.includes("/api/user/plan")) {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            plan,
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
