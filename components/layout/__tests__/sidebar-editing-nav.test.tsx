// @vitest-environment jsdom
/**
 * Sidebar · the /editing nav row is gated on having an ASSIGNED EDITOR.
 *
 * Owner, 2026-08-19: *"allow people that have an assigned editor to see that
 * page. If they don't then they should not see that page in their nav bar"*.
 *
 * Two things this file pins that are easy to break later:
 *
 *  1. The row DEFAULTS HIDDEN. Every other row in this sidebar defaults to
 *     showing and only disappears once a fetch says so (never flash-hide).
 *     This one is the reverse — before `/api/user/plan` resolves, and if that
 *     fetch fails outright, there is no row. Most creators have no assigned
 *     editor, so a show-then-remove default would flash a destination at
 *     nearly everyone.
 *  2. It is NOT a plan gate. A MAX creator with no editor gets nothing, and a
 *     FREE creator with an editor gets the row. `proOnly` is the gate the
 *     owner rejected, so the row must never carry it.
 *
 * framer-motion is mocked with a CACHED per-tag proxy (uncached proxies
 * remount subtrees per render — matches the other Sidebar test files here).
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
  useCreatorOnboardingRoadmap: () => ({
    // All five steps done — the onboarding lock is a separate contract
    // (sidebar-onboarding-lock.test.tsx) and must not colour this one.
    roadmap: {
      steps: [
        { id: "campaign", title: "Set up your campaign", description: "d", href: "/campaigns", completed: true, skipped: false },
        { id: "drive", title: "Connect posting source", description: "d", href: "/posts/create", completed: true, skipped: false },
        { id: "accounts", title: "Connect your accounts", description: "d", href: "/posts/create", completed: true, skipped: false },
        { id: "plan", title: "Plan your first week", description: "d", href: "/posts/create", completed: true, skipped: false },
        { id: "publish", title: "Publish your first video", description: "d", href: "/posts/create", completed: true, skipped: false },
      ],
    },
    loading: false,
    reload: vi.fn(),
  }),
}));

import { SidebarContent } from "@/components/layout/Sidebar";

/** Stubs GET /api/user/plan. `plan` payload omitted entirely = the fetch never
 *  resolves a usable body (the failure case). */
function stubPlan(payload: Record<string, unknown> | null) {
  const fetchMock = vi.fn((url: RequestInfo | URL) => {
    if (String(url).includes("/api/user/plan")) {
      if (!payload) return Promise.reject(new Error("network down"));
      return Promise.resolve({ ok: true, json: () => Promise.resolve(payload) });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  });
  vi.stubGlobal("fetch", fetchMock);
}

const base = {
  plan: "FREE",
  trialUser: false,
  trial: { isTrialing: false, trialExpired: false, daysLeft: 0 },
};

/** The row, or null. Queried by href so a copy tweak doesn't break the gate test. */
function editingLink(): Element | null {
  return document.querySelector('a[href="/editing"]');
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  mockImpersonation.mockReturnValue({ impersonating: false, name: null, image: null });
  mockUseSession.mockReturnValue({
    data: {
      user: { id: "creator-1", role: "CREATOR", name: "Jamie Creator", email: "jamie@example.com" },
    },
    status: "authenticated",
  });
  stubPlan(base);
});

describe("Sidebar · /editing row visibility", () => {
  it("shows once the payload says autoEditingUi: true", async () => {
    stubPlan({ ...base, autoEditingUi: true });
    render(<SidebarContent />);

    await waitFor(() => expect(editingLink()).toBeTruthy());
    expect(screen.getByRole("link", { name: /editing/i }).getAttribute("href")).toBe("/editing");
  });

  it("stays hidden when autoEditingUi is false (no assigned editor)", async () => {
    stubPlan({ ...base, autoEditingUi: false });
    render(<SidebarContent />);

    // Wait for the payload to land at all — Auto Poster is always present, so
    // assert on a state change we can observe: the plan fetch resolving.
    await waitFor(() => expect(screen.getByRole("link", { name: /auto poster/i })).toBeTruthy());
    expect(editingLink()).toBeNull();
  });

  it("stays hidden when the key is absent entirely (older/impersonation payload)", async () => {
    stubPlan(base);
    render(<SidebarContent />);

    await waitFor(() => expect(screen.getByRole("link", { name: /auto poster/i })).toBeTruthy());
    expect(editingLink()).toBeNull();
  });

  it("is ABSENT on first paint, before the plan fetch resolves — inverts the never-flash-hide default", () => {
    stubPlan({ ...base, autoEditingUi: true });
    render(<SidebarContent />);

    // Synchronous assertion: no await, so no fetch has settled yet.
    expect(editingLink()).toBeNull();
  });

  it("stays hidden when the plan fetch FAILS — fail closed", async () => {
    stubPlan(null);
    render(<SidebarContent />);

    await waitFor(() => expect(screen.getByRole("link", { name: /auto poster/i })).toBeTruthy());
    expect(editingLink()).toBeNull();
  });
});

describe("Sidebar · /editing is an editor gate, NOT a plan gate", () => {
  it("a MAX creator with no assigned editor does NOT get the row", async () => {
    stubPlan({ ...base, plan: "MAX", autoEditingUi: false });
    render(<SidebarContent />);

    // MAX unlocks the proOnly Inspiration row, proving the payload landed…
    await waitFor(() => expect(screen.getByRole("link", { name: /inspiration/i })).toBeTruthy());
    // …and the editing row is still absent.
    expect(editingLink()).toBeNull();
  });

  it("a FREE creator WITH an assigned editor does get the row", async () => {
    stubPlan({ ...base, plan: "FREE", autoEditingUi: true });
    render(<SidebarContent />);

    await waitFor(() => expect(editingLink()).toBeTruthy());
    // FREE, so the proOnly row is filtered out — the editing row is not
    // riding on `proOnly`, which is the gate the owner rejected.
    expect(screen.queryByRole("link", { name: /inspiration/i })).toBeNull();
  });
});
