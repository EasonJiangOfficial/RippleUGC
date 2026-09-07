// @vitest-environment jsdom
/**
 * Sidebar · the "Editing" coming-soon row (owner directive 2026-08-31:
 * *"put editing in the navbar and grey it out and when someone clicks or
 * hovers on it, it says coming soon"*).
 *
 * The editing feature itself is real but unreleased, so every creator whose
 * server answer says they have NO editor gets a teaser row instead of no row
 * at all. It reuses the existing locked-nav affordance, so the contract is:
 * present, greyed, href-neutralized, aria-disabled, "Coming soon" in the
 * accessible name AND in sr-only text, a toast on click, and no navigation.
 *
 * It is NOT a plan gate — the copy must never suggest upgrading unlocks it.
 *
 * framer-motion is mocked with a CACHED per-tag proxy, matching the other
 * Sidebar test files in this directory (uncached proxies remount subtrees).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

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

const toastInfo = vi.hoisted(() => vi.fn());
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: toastInfo, dismiss: vi.fn() }),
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

/** `visible` drives /api/creator/editing-queue — false is every creator on
 *  production today, true is the handful with a real editor. */
function stubFetch({ editingVisible }: { editingVisible: boolean }) {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: RequestInfo | URL) => {
      const u = String(url);
      if (u.includes("/api/user/plan")) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              plan: "PRO",
              trialUser: false,
              trial: { isTrialing: false, trialExpired: false, daysLeft: 0 },
              // ⛳ ADDED AT THE v2 <- main MERGE (2026-08-31). This branch's
              // sidebar filters `proOnly` rows (Inspiration) on
              // `softwareFeaturesAvailable`, not `proFeaturesAvailable` — owner
              // ruling 2026-08-15, "give LITE everything except boosted". A
              // fixture from `main` predates that field, so Inspiration never
              // rendered and the ordering case below timed out waiting for it.
              proFeaturesAvailable: true,
              softwareFeaturesAvailable: true,
              // ⛳ 2026-09-03: `proOnly` (Inspiration) reads THIS now, not
              // `softwareFeaturesAvailable` — owner: *"limit the inspiration
              // page to pro and max plan no lite"*. Same reason the field above
              // was added at the 2026-08-31 merge: without it Inspiration never
              // renders and the ordering case below times out waiting for it.
              inspirationAvailable: true,
            }),
        });
      }
      if (u.includes("/api/creator/editing-queue")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ visible: editingVisible }) });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUseSession.mockReturnValue({
    data: { user: { id: "creator-1", role: "CREATOR", name: "Jamie Creator", email: "jamie@example.com" } },
    status: "authenticated",
  });
  stubFetch({ editingVisible: false });
});

describe("Sidebar · Editing coming-soon row", () => {
  it("renders in the creator nav, greyed and href-neutralized", () => {
    render(<SidebarContent />);

    const row = screen.getByRole("link", { name: /editing/i });
    expect(row.getAttribute("href")).toBe("#");
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(row.className).toMatch(/opacity-40/);
    expect(row.className).toMatch(/cursor-not-allowed/);
    expect(row.querySelector("svg.lucide-lock")).toBeTruthy();
  });

  it("surfaces 'Coming soon' to hover, to a screen reader, and on click", () => {
    render(<SidebarContent />);

    const row = screen.getByRole("link", { name: /editing/i });
    // Hover (pointer): the native title tooltip.
    expect(row.getAttribute("title")).toBe("Coming soon");
    // Screen reader: accessible name AND sr-only text — never colour alone.
    // ⛳ SEPARATOR IS ":" NOT "—" (v2 <- main merge, 2026-08-31). On `main` this
    // row was its own constant and spelled its accessible name with an em dash.
    // On this branch the row reuses the sidebar's SHARED locked affordance,
    // which renders `${item.name}: ${lockReason}` for every locked row (and for
    // the click toast and the referrals menu item). That is precisely what this
    // row was specified to do — main's own docblock: "reuses the existing
    // `locked` affordance ... rather than inventing a second disabled style" —
    // so the shared convention is the correct one to assert, and pinning the em
    // dash here would have forced a second style into existence.
    expect(row.getAttribute("aria-label")).toBe("Editing: Coming soon");
    expect(row.textContent).toContain("Coming soon");
    // Tab-reachable: it is still a focusable anchor, not a div.
    expect(row.tagName).toBe("A");
    expect(row.getAttribute("tabindex")).toBeNull();

    // Touch/click: a toast says the same thing, and nothing navigates.
    const onNavigate = vi.fn();
    render(<SidebarContent onNavigate={onNavigate} />);
    const rows = screen.getAllByRole("link", { name: /editing/i });
    const notPrevented = fireEvent.click(rows[rows.length - 1]);
    expect(notPrevented).toBe(false);
    expect(onNavigate).not.toHaveBeenCalled();
    expect(toastInfo).toHaveBeenCalledWith("Editing: Coming soon");
  });

  it("never implies an upgrade unlocks it", () => {
    render(<SidebarContent />);
    const row = screen.getByRole("link", { name: /editing/i });
    expect(row.textContent).not.toMatch(/upgrade|pro|max|plan/i);
  });

  it("still renders the LIVE /editing link when the server says this creator has an editor", async () => {
    stubFetch({ editingVisible: true });
    render(<SidebarContent />);

    await waitFor(() => {
      const row = screen.getByRole("link", { name: /editing/i });
      expect(row.getAttribute("href")).toBe("/editing");
    });
    const row = screen.getByRole("link", { name: /editing/i });
    expect(row.getAttribute("aria-disabled")).toBeNull();
    expect(row.getAttribute("title")).toBeNull();
  });

  it("leaves every existing creator nav item present and in order", async () => {
    const { container } = render(<SidebarContent />);
    await waitFor(() =>
      expect(container.querySelector('a[href="/inspiration"]')).toBeTruthy(),
    );
    const hrefs = Array.from(container.querySelectorAll("nav a")).map((a) =>
      a.getAttribute("aria-label")?.startsWith("Editing") ? "/editing" : a.getAttribute("href"),
    );
    const creatorOrder = hrefs.filter((h) =>
      ["/posts/create", "/inspiration", "/dashboard", "/dashboard/portfolio", "/finances", "/editing"].includes(h ?? ""),
    );
    // ⛳ "/editing" MOVED FROM LAST TO AFTER "/inspiration" (v2 <- main merge,
    // 2026-08-31). On `main` this row was APPENDED to the creator list at
    // render time, so it necessarily came last. On this branch it is a normal
    // member of the module-level `creatorCoreNavigation` table, sitting where
    // the owner put it — Inspiration directly under Auto Poster, Editing next
    // (see the table's own docblock in components/layout/Sidebar.tsx). That
    // position is independently pinned by
    // components/layout/__tests__/sidebar-editing-nav.test.tsx ("orders Editing
    // inside the creator group, after Inspiration"), so the two suites would
    // otherwise assert contradictory layouts.
    //
    // What THIS case is really for is unchanged and still enforced: the
    // coming-soon row does not add, drop or reshuffle any OTHER creator item.
    expect(creatorOrder).toEqual([
      "/posts/create",
      "/inspiration",
      "/editing",
      "/dashboard",
      "/dashboard/portfolio",
      "/finances",
    ]);
  });
});
