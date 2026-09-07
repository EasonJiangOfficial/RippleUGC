// @vitest-environment jsdom
/**
 * Sidebar · Join Discord card.
 *
 * A general community invite pinned directly above the account/profile
 * footer block, shown for every role/org kind (brand, community, creator) —
 * it is not plan- or role-gated content.
 *
 * Dismissal (owner directive 2026-07-23) is PERMANENT and cross-device: the
 * X and the CTA itself both write `User.joinDiscordDismissed=true` via
 * PATCH /api/user/profile, with a same-device localStorage cache
 * (`ripple:joinDiscordDismissed`) for an instant re-hide with no fetch.
 * Since the localStorage-cached path resolves synchronously inside the
 * mount effect but the server-reconciliation path resolves on a microtask
 * (an async `fetch`), tests that rely on the SERVER telling us "not
 * dismissed" must `findBy*` (await) rather than `getBy*` (sync) — see the
 * per-test comments below for which path each test exercises.
 *
 * framer-motion is mocked with a CACHED per-tag proxy (uncached proxies
 * remount subtrees per render — known flake source), matching the sibling
 * sidebar test files.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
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
import { DEFAULT_DISCORD_COMMUNITY_INVITE_URL } from "@/lib/discord/community-config";

// ⚠️ IMPORTED, NOT RE-TYPED (2026-08-15). This used to be a third hardcoded
// copy of the invite string, and it went stale the moment the invite was
// rotated: the previous literal (https://discord.gg/KCC4QztBh) had EXPIRED —
// Discord answered code 50270 — and this assertion was pinning the card to the
// dead link. lib/discord/community-config.ts is the one source of truth, and
// asserting against it means a rotation can never leave this test defending a
// value nobody serves any more. `lib/discord/health.ts` now resolves that
// constant against Discord's public invite endpoint on every health run.
const DISCORD_URL = DEFAULT_DISCORD_COMMUNITY_INVITE_URL;
const DISMISS_KEY = "ripple:joinDiscordDismissed";

const fetchMock = vi.fn((_url: RequestInfo | URL, _init?: RequestInit) =>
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
  window.localStorage.clear();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockImplementation((url: RequestInfo | URL, init?: RequestInit) => {
    const href = String(url);
    if (href.includes("/api/user/plan")) {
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
    // GET /api/user/profile — the Join Discord card's server reconciliation
    // check AND the sidebar's own avatar-fetch effect share this URL. No
    // `init`/GET-method here means "not dismissed server-side either",
    // matching every existing user's row before this feature shipped.
    if (href.includes("/api/user/profile") && (!init?.method || init.method === "GET")) {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            joinDiscordDismissed: false,
            discordCommunityInviteUrl: DISCORD_URL,
          }),
      });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  });
});

describe("Sidebar · Join Discord card", () => {
  it("renders an anchor with the exact invite href, target=_blank and rel=noopener noreferrer", async () => {
    stubSession({ id: "creator-1", role: "CREATOR", name: "Cami Creator", email: "cami@example.com" });
    render(<SidebarContent />);

    // No local cache present — the card only appears once the server
    // reconciliation fetch resolves (async), hence findByRole.
    const link = await screen.findByRole("link", { name: /join our discord community/i });
    expect(link.getAttribute("href")).toBe(DISCORD_URL);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.textContent).toMatch(/join discord/i);
  });

  it("follows DISCORD_COMMUNITY_INVITE_URL when the profile GET carries a rotation", async () => {
    fetchMock.mockImplementation((url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url);
      if (href.includes("/api/user/profile") && (!init?.method || init.method === "GET")) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              joinDiscordDismissed: false,
              discordCommunityInviteUrl: "https://discord.gg/rotated-by-operator",
            }),
        });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    });
    stubSession({ id: "creator-1", role: "CREATOR", name: "Cami Creator", email: "cami@example.com" });
    render(<SidebarContent />);

    const link = await screen.findByRole("link", { name: /join our discord community/i });
    expect(link.getAttribute("href")).toBe("https://discord.gg/rotated-by-operator");
    expect(link.getAttribute("href")).not.toBe(DISCORD_URL);
  });

  it("renders ABOVE the account/profile menu button in DOM order", async () => {
    stubSession({ id: "creator-1", role: "CREATOR", name: "Cami Creator", email: "cami@example.com" });
    render(<SidebarContent />);

    const discordLink = await screen.findByRole("link", { name: /join our discord community/i });
    const profileButton = screen.getByRole("button", { name: "User menu" });

    // DOCUMENT_POSITION_FOLLOWING (4) set on the comparison result means
    // profileButton comes AFTER discordLink in the document.
    // eslint-disable-next-line no-bitwise
    const position = discordLink.compareDocumentPosition(profileButton);
    expect(position & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("renders for a CREATOR nav session", async () => {
    stubSession({ id: "creator-1", role: "CREATOR", name: "Cami Creator", email: "cami@example.com" });
    render(<SidebarContent />);
    expect(await screen.findByRole("link", { name: /join our discord community/i })).toBeTruthy();
  });

  it("renders for a BRAND nav session", async () => {
    stubSession({ id: "brand-1", role: "BRAND", orgType: "BRAND", name: "Acme", email: "acme@example.com" });
    render(<SidebarContent />);
    expect(await screen.findByRole("link", { name: /join our discord community/i })).toBeTruthy();
  });

  it("renders for a COMMUNITY nav session", async () => {
    stubSession({
      id: "community-1",
      role: "BRAND",
      orgType: "COMMUNITY",
      name: "Creator Collective",
      email: "leader@example.com",
    });
    render(<SidebarContent />);
    expect(await screen.findByRole("link", { name: /join our discord community/i })).toBeTruthy();
  });

  it("does NOT render in the collapsed icon rail (no room for the fixed h-14 promo pill)", () => {
    stubSession({ id: "creator-1", role: "CREATOR", name: "Cami Creator", email: "cami@example.com" });
    render(<SidebarContent collapsed onToggleCollapse={vi.fn()} />);
    // Collapsed never mounts JoinDiscordCard at all (Sidebar guards it with
    // `{!collapsed && ...}`), so there's no pending fetch to wait out either.
    expect(screen.queryByRole("link", { name: /join our discord community/i })).toBeNull();
  });
});

describe("Sidebar · Join Discord card · server-side dismissal (cross-device)", () => {
  it("stays hidden with no localStorage cache when the server already has joinDiscordDismissed=true", async () => {
    fetchMock.mockImplementation((url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url);
      if (href.includes("/api/user/profile") && (!init?.method || init.method === "GET")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ joinDiscordDismissed: true }),
        });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    });
    stubSession({ id: "creator-1", role: "CREATOR", name: "Cami Creator", email: "cami@example.com" });
    render(<SidebarContent />);

    // Prove the server said "dismissed" and the card honors it (cached
    // locally so the NEXT mount on this device is instant too).
    await waitFor(() => {
      expect(window.localStorage.getItem(DISMISS_KEY)).toBe("1");
    });
    expect(screen.queryByRole("link", { name: /join our discord community/i })).toBeNull();
  });

  it("fails OPEN (still shows the card) if the server reconciliation fetch errors", async () => {
    fetchMock.mockImplementation((url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url);
      if (href.includes("/api/user/profile") && (!init?.method || init.method === "GET")) {
        return Promise.reject(new Error("network error"));
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    });
    stubSession({ id: "creator-1", role: "CREATOR", name: "Cami Creator", email: "cami@example.com" });
    render(<SidebarContent />);

    expect(await screen.findByRole("link", { name: /join our discord community/i })).toBeTruthy();
  });
});

describe("Sidebar · Join Discord card · dismiss X", () => {
  it("renders the X with an accessible name", async () => {
    stubSession({ id: "creator-1", role: "CREATOR", name: "Cami Creator", email: "cami@example.com" });
    render(<SidebarContent />);

    expect(await screen.findByRole("button", { name: /dismiss join discord/i })).toBeTruthy();
  });

  it("clicking the X hides the card, does not navigate to Discord, and PATCHes the permanent flag", async () => {
    stubSession({ id: "creator-1", role: "CREATOR", name: "Cami Creator", email: "cami@example.com" });
    render(<SidebarContent />);

    const dismissBtn = await screen.findByRole("button", { name: /dismiss join discord/i });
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

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/user/profile",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ joinDiscordDismissed: true }),
        }),
      );
    });
  });

  it("keyboard activation (Enter) on the focused X also dismisses without crashing or leaving the card", async () => {
    stubSession({ id: "creator-1", role: "CREATOR", name: "Cami Creator", email: "cami@example.com" });
    const user = userEvent.setup();
    render(<SidebarContent />);

    const dismissBtn = await screen.findByRole("button", { name: /dismiss join discord/i });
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

    await user.click(await screen.findByRole("button", { name: /dismiss join discord/i }));
    expect(window.localStorage.getItem(DISMISS_KEY)).toBe("1");

    unmount();

    // Remount with the key already present — the cached-dismissed branch is
    // synchronous, so the card must never render, not even a flash before
    // a fetch resolves.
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
    expect(await screen.findByRole("link", { name: /join our discord community/i })).toBeTruthy();

    await expect(
      user.click(await screen.findByRole("button", { name: /dismiss join discord/i })),
    ).resolves.not.toThrow();

    expect(screen.queryByRole("link", { name: /join our discord community/i })).toBeNull();

    getSpy.mockRestore();
    setSpy.mockRestore();
  });
});

describe("Sidebar · Join Discord card · dismiss via the CTA itself", () => {
  it("clicking 'Join Discord' (not the X) also persists the permanent dismissal", async () => {
    stubSession({ id: "creator-1", role: "CREATOR", name: "Cami Creator", email: "cami@example.com" });
    render(<SidebarContent />);

    const link = await screen.findByRole("link", { name: /join our discord community/i });
    // jsdom does not implement real navigation for an external target=_blank
    // anchor, so a plain click is safe here and exercises the SAME onClick
    // side-effect handler the X uses, minus preventDefault (the CTA is
    // allowed to navigate).
    fireEvent.click(link);

    expect(window.localStorage.getItem(DISMISS_KEY)).toBe("1");
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/user/profile",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ joinDiscordDismissed: true }),
        }),
      );
    });
  });
});

/**
 * ═══ V2.1 TREATMENT (owner gate, Wave 2 review) ═══════════════════════════
 * Reviewing the redesign against real screenshots, this card was the single
 * highest-chroma object on the page in dark mode: a `rounded-xl` blurple→indigo
 * GRADIENT with `shadow-sm`, a hover lift and `active:scale`. V2.1 sets
 * `--radius: 0`, uses no gradients, and expresses depth structurally.
 *
 * The brand colour itself is NOT the defect and is deliberately retained —
 * platform brand hues are frozen by the same rule that keeps YouTube red out
 * of `--color-danger`. What changed is the treatment: the blurple moved from a
 * full-bleed fill to the 2px inset accent edge and the mark.
 */
describe("JoinDiscordCard — V2.1 treatment", () => {
  // cwd-relative, NOT `new URL(..., import.meta.url)`: this file runs in the
  // jsdom environment, where import.meta.url is not a file: URL and readFileSync
  // throws "The URL must be of scheme file".
  const raw = readFileSync(
    path.resolve(process.cwd(), "components/layout/JoinDiscordCard.tsx"),
    "utf8",
  );
  // Strip comments BEFORE matching. The first version of these guards failed
  // on the component's own docblock, which described the removed treatment in
  // prose — the same trap that once made the animate-spin ban match the
  // comment explaining the ban. Only real code counts.
  const source = raw
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/^\s*\/\/.*$/gm, "");

  it("read the component (guards the guard)", () => {
    expect(source.length).toBeGreaterThan(1000);
  });

  it("uses no gradient", () => {
    expect(source).not.toMatch(/bg-gradient-to-|from-\[#|via-\[#|to-\[#/);
  });

  it("uses no shadow-as-depth, and the CARD radius rather than a pill", () => {
    // `shadow-[inset_…]` IS the accent-edge idiom and is allowed; a drop
    // shadow (shadow-sm/md/lg) is not. That half is unchanged.
    expect(source).not.toMatch(/shadow-(sm|md|lg|xl)\b/);
    // UPDATED by the Ripple x Linear redesign (docs/design/RIPPLE-LINEAR-SPEC
    // §4). This used to forbid every rounded-* utility, because the language it
    // guarded set `--radius: 0` and everything was square. The vocabulary is
    // now five values — cards 12 · controls 6 · badges 4 · pills 9999 — and a
    // square footer card is the odd one out beside the sidebar's other cards.
    // What still has to be true is that this is a CARD, not a pill: the pill
    // radius belongs to chips and would make an 48px-tall CTA read as a tag.
    expect(source).toMatch(/rounded-xl\b/);
    expect(source).not.toMatch(/rounded-full\b/);
  });

  it("does not animate position or scale on hover/press", () => {
    expect(source).not.toMatch(/hover:-?translate-|active:scale-|hover:brightness-/);
  });

  it("KEEPS Discord's brand colour, as the accent edge and the mark", () => {
    // Losing the brand entirely would be the opposite error — a Discord CTA
    // should read as Discord.
    expect(source).toContain("#5865F2");
    expect(source).toContain("shadow-[inset_2px_0_0_#5865F2]");
  });

  it("sits on the shared surface + hairline tokens like the other footer cards", () => {
    expect(source).toContain("border-[var(--hairline)]");
    expect(source).toContain("bg-[var(--surface-secondary)]");
  });
});
