// @vitest-environment jsdom
/**
 * Sidebar · Join Discord card.
 *
 * A general community invite pinned directly above the account/profile
 * footer block, shown for every role/org kind (brand, community, creator) —
 * it is not plan- or role-gated content.
 *
 * framer-motion is mocked with a CACHED per-tag proxy (uncached proxies
 * remount subtrees per render — known flake source), matching the sibling
 * sidebar test files.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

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

const DISCORD_URL = "https://discord.gg/KCC4QztBh";

const fetchMock = vi.fn((_url: RequestInfo | URL) =>
  Promise.resolve({ ok: true, json: () => Promise.resolve({}) }),
);

function stubSession(user: Record<string, unknown>) {
  mockUseSession.mockReturnValue({
    data: { user },
    status: "authenticated",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockImplementation((url: RequestInfo | URL) => {
    if (String(url).includes("/api/user/plan")) {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            plan: "FREE",
            trialUser: false,
            trial: { isTrialing: false, trialExpired: false, daysLeft: 0 },
          }),
      });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  });
});

describe("Sidebar · Join Discord card", () => {
  it("renders an anchor with the exact invite href, target=_blank and rel=noopener noreferrer", () => {
    stubSession({ id: "creator-1", role: "CREATOR", name: "Cami Creator", email: "cami@example.com" });
    render(<SidebarContent />);

    const link = screen.getByRole("link", { name: /join our discord community/i });
    expect(link.getAttribute("href")).toBe(DISCORD_URL);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.textContent).toMatch(/join discord/i);
  });

  it("renders ABOVE the account/profile menu button in DOM order", () => {
    stubSession({ id: "creator-1", role: "CREATOR", name: "Cami Creator", email: "cami@example.com" });
    render(<SidebarContent />);

    const discordLink = screen.getByRole("link", { name: /join our discord community/i });
    const profileButton = screen.getByRole("button", { name: "User menu" });

    // DOCUMENT_POSITION_FOLLOWING (4) set on the comparison result means
    // profileButton comes AFTER discordLink in the document.
    // eslint-disable-next-line no-bitwise
    const position = discordLink.compareDocumentPosition(profileButton);
    expect(position & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("renders for a CREATOR nav session", () => {
    stubSession({ id: "creator-1", role: "CREATOR", name: "Cami Creator", email: "cami@example.com" });
    render(<SidebarContent />);
    expect(screen.getByRole("link", { name: /join our discord community/i })).toBeTruthy();
  });

  it("renders for a BRAND nav session", () => {
    stubSession({ id: "brand-1", role: "BRAND", orgType: "BRAND", name: "Acme", email: "acme@example.com" });
    render(<SidebarContent />);
    expect(screen.getByRole("link", { name: /join our discord community/i })).toBeTruthy();
  });

  it("renders for a COMMUNITY nav session", () => {
    stubSession({
      id: "community-1",
      role: "BRAND",
      orgType: "COMMUNITY",
      name: "Creator Collective",
      email: "leader@example.com",
    });
    render(<SidebarContent />);
    expect(screen.getByRole("link", { name: /join our discord community/i })).toBeTruthy();
  });

  it("does NOT render in the collapsed icon rail (no room for the fixed h-14 promo pill)", () => {
    stubSession({ id: "creator-1", role: "CREATOR", name: "Cami Creator", email: "cami@example.com" });
    render(<SidebarContent collapsed onToggleCollapse={vi.fn()} />);
    expect(screen.queryByRole("link", { name: /join our discord community/i })).toBeNull();
  });
});

describe("Sidebar · Join Discord card · dismiss X", () => {
  const DISMISS_KEY = "ripple:joinDiscordDismissed";

  beforeEach(() => {
    window.localStorage.clear();
  });

  it("renders the X with an accessible name", () => {
    stubSession({ id: "creator-1", role: "CREATOR", name: "Cami Creator", email: "cami@example.com" });
    render(<SidebarContent />);

    expect(screen.getByRole("button", { name: /dismiss join discord/i })).toBeTruthy();
  });

  it("clicking the X hides the card and does not navigate to Discord", () => {
    stubSession({ id: "creator-1", role: "CREATOR", name: "Cami Creator", email: "cami@example.com" });
    render(<SidebarContent />);

    const dismissBtn = screen.getByRole("button", { name: /dismiss join discord/i });
    // fireEvent.click returns the underlying element.dispatchEvent() result,
    // which is `false` for a cancelable event iff preventDefault() was
    // called during dispatch — the direct, propagation-order-independent
    // proof that our handler blocked the anchor's default navigation
    // (stopPropagation means an ancestor "did the anchor's click listener
    // fire" check can't be used here: the whole point of stopPropagation is
    // that the event never reaches the anchor).
    const dispatchResult = fireEvent.click(dismissBtn);

    expect(dispatchResult).toBe(false);
    expect(screen.queryByRole("link", { name: /join our discord community/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /dismiss join discord/i })).toBeNull();
  });

  it("keyboard activation (Enter) on the focused X also dismisses without crashing or leaving the card", async () => {
    stubSession({ id: "creator-1", role: "CREATOR", name: "Cami Creator", email: "cami@example.com" });
    const user = userEvent.setup();
    render(<SidebarContent />);

    const dismissBtn = screen.getByRole("button", { name: /dismiss join discord/i });
    dismissBtn.focus();
    expect(dismissBtn).toHaveFocus();

    // userEvent synthesizes the browser's native "Enter on a focused
    // button fires click" behavior (jsdom itself does not implement this
    // default action) and routes it through the same onClick handler
    // proven above to call preventDefault/stopPropagation.
    await user.keyboard("{Enter}");

    expect(screen.queryByRole("link", { name: /join our discord community/i })).toBeNull();
  });

  it("persists dismissal to localStorage and stays dismissed across remount", async () => {
    stubSession({ id: "creator-1", role: "CREATOR", name: "Cami Creator", email: "cami@example.com" });
    const user = userEvent.setup();
    const { unmount } = render(<SidebarContent />);

    await user.click(screen.getByRole("button", { name: /dismiss join discord/i }));
    expect(window.localStorage.getItem(DISMISS_KEY)).toBe("1");

    unmount();

    // Remount with the key already present — card must never render, not
    // even a flash before an effect runs.
    render(<SidebarContent />);
    expect(screen.queryByRole("link", { name: /join our discord community/i })).toBeNull();
  });

  it("survives localStorage throwing (Safari private mode): card still renders and the X still hides it for the session", async () => {
    const getSpy = vi
      .spyOn(Object.getPrototypeOf(window.localStorage), "getItem")
      .mockImplementation(() => {
        throw new DOMException("QuotaExceededError");
      });
    const setSpy = vi
      .spyOn(Object.getPrototypeOf(window.localStorage), "setItem")
      .mockImplementation(() => {
        throw new DOMException("QuotaExceededError");
      });

    stubSession({ id: "creator-1", role: "CREATOR", name: "Cami Creator", email: "cami@example.com" });
    const user = userEvent.setup();

    expect(() => render(<SidebarContent />)).not.toThrow();
    expect(screen.getByRole("link", { name: /join our discord community/i })).toBeTruthy();

    await expect(
      user.click(screen.getByRole("button", { name: /dismiss join discord/i })),
    ).resolves.not.toThrow();

    expect(screen.queryByRole("link", { name: /join our discord community/i })).toBeNull();

    getSpy.mockRestore();
    setSpy.mockRestore();
  });
});
