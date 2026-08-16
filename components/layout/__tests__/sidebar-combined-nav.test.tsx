// @vitest-environment jsdom
/**
 * Sidebar · dual-account COMBINED NAV (round-3 dual accounts).
 *
 * The additive-combined-nav contract for the creator Sidebar (the shell that
 * renders for brand owners AND community leaders — role=BRAND, orgType BRAND vs
 * COMMUNITY):
 *
 *   - FLAG OFF: the owner sees ONLY their base org nav (brand or community) plus
 *     an "Add creator account" button (POSTs /api/user/enable-creator).
 *   - FLAG ON: the owner sees BOTH their org nav AND the creator nav in the SAME
 *     sidebar, as labeled sections — no switcher, no switch-back. The Add button
 *     is gone (they already have a creator account).
 *   - CROSS-ORG ISOLATION: a flagged brand owner never gets community nav, and a
 *     flagged community leader never gets brand nav.
 *   - A pure creator (role CREATOR) never sees the owner Add button.
 *   - While impersonating, none of the owner affordances show (the target's app).
 *
 * framer-motion is mocked with a CACHED per-tag proxy (uncached proxies remount
 * subtrees per render — a known flake source).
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
          const { initial, animate, exit, transition, whileTap, layoutId, ...rest } =
            props;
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

let mockPathname = "/brand/dashboard";
vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

const mockUseSession = vi.hoisted(() => vi.fn());
const mockUpdate = vi.hoisted(() => vi.fn());
vi.mock("next-auth/react", () => ({
  useSession: () => mockUseSession(),
}));

vi.mock("@/lib/auth/logout", () => ({ fullLogout: vi.fn() }));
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
vi.mock("@/lib/toast-context", () => ({ useToast: () => mockToast }));

vi.mock("@/lib/community/use-impersonation", () => ({
  useImpersonationStatus: () => mockImpersonation,
}));
let mockImpersonation: {
  impersonating: boolean;
  name: string | null;
  image: string | null;
} = { impersonating: false, name: null, image: null };

vi.mock("@/lib/admin/use-admin-impersonation", () => ({
  useAdminImpersonationStatus: () => ({
    impersonating: false,
    target: null,
    loading: false,
    status: "not-impersonating",
    retry: vi.fn(),
  }),
}));

import { SidebarContent } from "@/components/layout/Sidebar";

const fetchMock = vi.fn();

type UserShape = {
  role?: string;
  orgType?: string;
  isCreatorEnabled?: boolean;
  name?: string;
  email?: string;
  teamMemberships?: { orgType?: string; role?: string }[];
};

function stubSession(user: UserShape) {
  mockUpdate.mockResolvedValue(undefined);
  mockUseSession.mockReturnValue({
    data: { user: { id: "u-1", name: "Acme", email: "a@x.test", ...user } },
    status: "authenticated",
    update: mockUpdate,
  });
}

function href(container: HTMLElement, path: string): Element | null {
  return container.querySelector(`a[href="${path}"]`);
}

// Section-divider labels ("Brand"/"Community"/"Creator"/"Admin"), read off the
// DOM in render order — the ground truth for "which section renders above
// which" (framer-motion's LayoutGroup mock is a passthrough, so this is the
// real nav's DOM order, not an artifact of the mock).
function sectionLabelOrder(container: HTMLElement): string[] {
  return Array.from(
    container.querySelectorAll('[data-testid="sidebar-nav"] > div > p'),
  ).map((el) => el.textContent ?? "");
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPathname = "/brand/dashboard";
  mockImpersonation = { impersonating: false, name: null, image: null };
  fetchMock.mockResolvedValue({ ok: true, json: () => Promise.resolve({}) });
  vi.stubGlobal("fetch", fetchMock);
});

describe("Sidebar · combined nav — BRAND owner", () => {
  it("FLAG OFF: shows only brand nav + the Add creator account button (no creator nav)", () => {
    stubSession({ role: "BRAND", orgType: "BRAND", isCreatorEnabled: false });
    const { container } = render(<SidebarContent />);

    expect(href(container, "/brand/dashboard")).toBeTruthy();
    expect(href(container, "/brand/payments")).toBeTruthy(); // brand-only item
    // No creator nav yet. (/dashboard is the creator Analytics item — the
    // Campaigns nav item was removed in UI cleanup batch 2.)
    expect(href(container, "/posts/create")).toBeNull();
    expect(href(container, "/dashboard")).toBeNull();
    expect(href(container, "/finances")).toBeNull();
    // The opt-in button is present.
    expect(screen.getByTestId("sidebar-creator-add")).toBeTruthy();
  });

  it("FLAG ON: shows BOTH brand nav AND creator nav, and NO Add button", () => {
    stubSession({ role: "BRAND", orgType: "BRAND", isCreatorEnabled: true });
    const { container } = render(<SidebarContent />);

    // Brand nav still present.
    expect(href(container, "/brand/dashboard")).toBeTruthy();
    expect(href(container, "/brand/payments")).toBeTruthy();
    // Creator nav added. (/dashboard = Analytics; Campaigns is a tab on the
    // Auto Poster now, no longer a nav item.)
    expect(href(container, "/posts/create")).toBeTruthy();
    expect(href(container, "/dashboard")).toBeTruthy();
    expect(href(container, "/finances")).toBeTruthy();
    // Section dividers for the combined nav.
    expect(screen.getByText("Brand")).toBeTruthy();
    expect(screen.getByText("Creator")).toBeTruthy();
    // Already a creator → no opt-in button.
    expect(screen.queryByTestId("sidebar-creator-add")).toBeNull();

    // ORDER: Creator section renders ABOVE Brand (owner ask: creator nav
    // settings sit above brand ones). Section-label order first...
    expect(sectionLabelOrder(container)).toEqual(["Creator", "Brand"]);
    // ...and the underlying DOM position of a creator item vs. a brand-only
    // item agrees (creator link precedes the brand link in the document).
    const creatorLink = href(container, "/dashboard");
    const brandLink = href(container, "/brand/payments");
    expect(creatorLink).toBeTruthy();
    expect(brandLink).toBeTruthy();
    expect(
      creatorLink!.compareDocumentPosition(brandLink!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("CROSS-ORG ISOLATION: a flagged brand owner gets NO community nav", () => {
    stubSession({ role: "BRAND", orgType: "BRAND", isCreatorEnabled: true });
    const { container } = render(<SidebarContent />);
    expect(href(container, "/community/dashboard")).toBeNull();
    expect(href(container, "/community/leaderboard")).toBeNull();
    expect(screen.queryByText("Community")).toBeNull();
  });

  it("clicking Add creator account POSTs enable-creator and refreshes the session", async () => {
    stubSession({ role: "BRAND", orgType: "BRAND", isCreatorEnabled: false });
    render(<SidebarContent />);
    fireEvent.click(screen.getByTestId("sidebar-creator-add"));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/user/enable-creator", {
        method: "POST",
      }),
    );
    await waitFor(() => expect(mockUpdate).toHaveBeenCalled());
    expect(mockToast.error).not.toHaveBeenCalled();
  });

  it("announces the permanent MAX plan when the add placed it (owner directive)", async () => {
    stubSession({ role: "BRAND", orgType: "BRAND", isCreatorEnabled: false });
    // Sidebar fires several mount fetches; return the placement body ONLY for the
    // enable-creator POST so a mount fetch can't consume it (a plain one-time
    // mock would be eaten by the first mount call).
    fetchMock.mockImplementation((url: string, opts?: { method?: string }) => {
      if (url === "/api/user/enable-creator" && opts?.method === "POST") {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              success: true,
              isCreatorEnabled: true,
              maxGranted: true,
            }),
        });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    });
    render(<SidebarContent />);
    fireEvent.click(screen.getByTestId("sidebar-creator-add"));

    await waitFor(() =>
      expect(mockToast.success).toHaveBeenCalledWith(
        "Creator account added — you're on the MAX plan. Your creator tools are now in the sidebar.",
      ),
    );
    expect(mockToast.error).not.toHaveBeenCalled();
  });
});

describe("Sidebar · combined nav — COMMUNITY leader", () => {
  beforeEach(() => {
    mockPathname = "/community/dashboard";
  });

  it("FLAG OFF: shows only community nav + the Add creator account button", () => {
    stubSession({ role: "BRAND", orgType: "COMMUNITY", isCreatorEnabled: false });
    const { container } = render(<SidebarContent />);

    expect(href(container, "/community/dashboard")).toBeTruthy();
    expect(href(container, "/community/leaderboard")).toBeTruthy(); // community-only
    expect(href(container, "/posts/create")).toBeNull();
    expect(screen.getByTestId("sidebar-creator-add")).toBeTruthy();
  });

  it("FLAG ON: shows BOTH community nav AND creator nav, and NO Add button", () => {
    stubSession({ role: "BRAND", orgType: "COMMUNITY", isCreatorEnabled: true });
    const { container } = render(<SidebarContent />);

    expect(href(container, "/community/dashboard")).toBeTruthy();
    expect(href(container, "/community/leaderboard")).toBeTruthy();
    expect(href(container, "/posts/create")).toBeTruthy();
    expect(href(container, "/dashboard")).toBeTruthy();
    expect(screen.getByText("Community")).toBeTruthy();
    expect(screen.getByText("Creator")).toBeTruthy();
    expect(screen.queryByTestId("sidebar-creator-add")).toBeNull();

    // ORDER: Creator section renders ABOVE Community, same as the Brand case.
    expect(sectionLabelOrder(container)).toEqual(["Creator", "Community"]);
    const creatorLink = href(container, "/dashboard");
    const communityLink = href(container, "/community/leaderboard");
    expect(creatorLink).toBeTruthy();
    expect(communityLink).toBeTruthy();
    expect(
      creatorLink!.compareDocumentPosition(communityLink!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("CROSS-ORG ISOLATION: a flagged community leader gets NO brand nav", () => {
    stubSession({ role: "BRAND", orgType: "COMMUNITY", isCreatorEnabled: true });
    const { container } = render(<SidebarContent />);
    expect(href(container, "/brand/dashboard")).toBeNull();
    expect(href(container, "/brand/payments")).toBeNull();
    expect(screen.queryByText("Brand")).toBeNull();
  });
});

describe("Sidebar · combined nav — negatives", () => {
  it("a pure creator (role CREATOR) never sees the Add creator account button", () => {
    stubSession({ role: "CREATOR", isCreatorEnabled: false, teamMemberships: [] });
    render(<SidebarContent />);
    expect(screen.queryByTestId("sidebar-creator-add")).toBeNull();
  });

  it("MUTATION-SMOKE anchor: an UNFLAGGED brand owner shows NO creator section", () => {
    // If the flag gate were dropped (combined nav for everyone), /posts/create
    // would leak into an unflagged owner's sidebar — this pins that it does not.
    stubSession({ role: "BRAND", orgType: "BRAND", isCreatorEnabled: false });
    const { container } = render(<SidebarContent />);
    expect(href(container, "/posts/create")).toBeNull();
    expect(screen.queryByText("Creator")).toBeNull();
  });

  it("while impersonating, a flagged brand owner sees the target's creator nav, NOT the owner Add button/sections", () => {
    mockImpersonation = { impersonating: true, name: "Creator X", image: null };
    stubSession({ role: "BRAND", orgType: "BRAND", isCreatorEnabled: false });
    const { container } = render(<SidebarContent />);
    // Impersonation renders the full creator nav of the target.
    expect(href(container, "/posts/create")).toBeTruthy();
    // ...but never the owner opt-in button or brand section divider.
    expect(screen.queryByTestId("sidebar-creator-add")).toBeNull();
    expect(screen.queryByText("Brand")).toBeNull();
  });
});

describe("Sidebar · unified-settings nav convergence (feature #71)", () => {
  // Every Settings nav entry now points at the ONE canonical /settings page; the
  // legacy /brand/settings and /community/settings targets are gone (they
  // redirect). MUTATION-SMOKE: revert either nav href back to the legacy route
  // and its assertion goes RED.
  it("a BRAND owner's Settings link points to /settings, not /brand/settings", () => {
    stubSession({ role: "BRAND", orgType: "BRAND", isCreatorEnabled: false });
    const { container } = render(<SidebarContent />);
    expect(href(container, "/settings")).toBeTruthy();
    expect(href(container, "/brand/settings")).toBeNull();
  });

  it("a COMMUNITY leader's Settings link points to /settings, not /community/settings", () => {
    stubSession({ role: "BRAND", orgType: "COMMUNITY", isCreatorEnabled: false });
    const { container } = render(<SidebarContent />);
    fireEvent.click(screen.getByRole("button", { name: /user menu/i }));
    expect(href(container, "/settings")).toBeTruthy();
    expect(href(container, "/community/settings")).toBeNull();
  });

  it("a flagged BRAND owner (combined nav) still converges Settings to /settings only", () => {
    stubSession({ role: "BRAND", orgType: "BRAND", isCreatorEnabled: true });
    const { container } = render(<SidebarContent />);
    expect(href(container, "/settings")).toBeTruthy();
    expect(href(container, "/brand/settings")).toBeNull();
    expect(href(container, "/community/settings")).toBeNull();
  });
});
