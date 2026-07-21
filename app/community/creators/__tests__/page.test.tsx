// @vitest-environment jsdom
/**
 * Component tests for the community creators page CreatorCard footer — the
 * ui-card-overflow hardening. The footer action row (Analytics + View as +
 * Remove) previously used a non-wrapping flex row that could overflow past
 * the card border on narrow grid columns (see docs/plans + investigator
 * findings for this unit). Locks the CLASS CONTRACT (jsdom cannot measure
 * layout): the footer carries `flex-wrap` and still renders all three
 * actions, with Remove hidden while impersonating (read-only).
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
          const { initial, animate, exit, transition, whileTap, whileHover, ...rest } =
            props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ error: vi.fn(), success: vi.fn() }),
}));

const { readOnly } = vi.hoisted(() => ({ readOnly: { value: false } }));
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: readOnly.value }),
}));

vi.mock("@/components/community/CommunityInviteCard", () => ({
  CommunityInviteCard: () => <div data-testid="invite-card" />,
}));

vi.mock("@/components/brand/RemoveCreatorDialog", () => ({
  RemoveCreatorDialog: () => null,
}));

import CommunityCreatorsPage from "@/app/community/creators/page";

function creatorRow(over: Record<string, unknown> = {}) {
  return {
    creatorId: "c1",
    name: "Alice",
    image: null,
    totalViews: 1000,
    videoCount: 3,
    brandCount: 1,
    brands: ["Acme"],
    campaigns: ["Launch"],
    campaignCount: 1,
    platforms: ["tiktok"],
    connectedAccountCount: 1,
    about: { headline: null, bio: null },
    accounts: [],
    portfolioUrl: null,
    deals: [],
    ...over,
  };
}

function mockFetch(creators: unknown[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => ({ creators }),
    })),
  );
}

describe("CommunityCreatorsPage · CreatorCard footer overflow hardening", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it("footer row carries flex-wrap and renders Analytics + View as + Remove", async () => {
    mockFetch([creatorRow()]);
    render(<CommunityCreatorsPage />);

    const analyticsBtn = await screen.findByRole("button", {
      name: /analytics/i,
    });
    const viewAsBtn = screen.getByRole("button", { name: /view as/i });
    const removeBtn = screen.getByRole("button", { name: /remove alice/i });

    const footer = analyticsBtn.closest("div")!;
    expect(footer.className).toMatch(/flex-wrap/);
    expect(footer.contains(viewAsBtn)).toBe(true);
    expect(footer.contains(removeBtn)).toBe(true);
  });

  it("hides Remove while impersonating (read-only) but keeps Analytics + View as, still flex-wrap", async () => {
    readOnly.value = true;
    mockFetch([creatorRow()]);
    render(<CommunityCreatorsPage />);

    const analyticsBtn = await screen.findByRole("button", {
      name: /analytics/i,
    });
    const footer = analyticsBtn.closest("div")!;
    expect(footer.className).toMatch(/flex-wrap/);
    expect(screen.getByRole("button", { name: /view as/i })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /remove alice/i }),
    ).not.toBeInTheDocument();
    readOnly.value = false;
  });
});
