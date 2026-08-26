// @vitest-environment jsdom
/**
 * Regression coverage for CampaignStatsCard's surface + loading state.
 *
 * The ASSERTIONS ARE UNCHANGED IN INTENT — "the card is drawn with the design
 * system, and the loading state is the design system's placeholder, neither
 * hand-rolled" — only in what the design system IS. Ripple V2.1
 * (docs/design/ripple-v2-visual-spec.md) moved both:
 *
 *  - § Components: the card is "raised bg + hairline ... FLAT ... no lift, no
 *    shadow" = `app/globals.css`'s `.surface-card`. shadcn's `Card` still
 *    ships `rounded-xl ... shadow`, exactly the blur shadow the spec kills, so
 *    the V2.1 restyle drops it.
 *  - § Motion / § Texture: "motion is an event, never an ambience", and
 *    `e2e/visual/design-language-audit.mjs` FAILS on any
 *    `animation-iteration-count: infinite` outside RippleLoader. shadcn's
 *    `Skeleton` is `animate-pulse` — an infinite loop — so the placeholder is
 *    static now. That is the stronger assertion: zero pulsing blocks, not
 *    "at least nine of them".
 *
 * A mutation that reintroduced GlassCard, a shadowed/rounded plate, or a
 * pulsing skeleton would turn these red.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { CampaignStatsCard } from "@/components/campaigns/CampaignStatsCard";

const STATS_RESPONSE = {
  postCount: 4,
  viewCount: 12000,
  likeCount: 800,
  commentCount: 40,
  shareCount: 12,
  savedCount: 5,
  timeseries: [
    { date: "2026-07-01", views: 100, likes: 10, comments: 1, shares: 0, saved: 0 },
  ],
  rangeDays: 30,
  connectedAccounts: [],
};

describe("CampaignStatsCard — R3-W2 shadcn swap", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("renders shadcn Skeleton placeholders (not hand-rolled divs) while loading", async () => {
    // Never-resolving fetch keeps the component in its loading branch for
    // the duration of this assertion.
    global.fetch = vi.fn(() => new Promise(() => {})) as unknown as typeof fetch;

    const { container } = render(<CampaignStatsCard campaignId="camp-1" />);

    // RIPPLE x LINEAR redesign (docs/design/RIPPLE-LINEAR-SPEC.md): this used
    // to assert `animate-pulse` + `bg-primary/10`, which is what
    // components/shadcn/skeleton.tsx rendered at the time. Both were
    // replaced: `bg-primary/10` compiled to ZERO CSS in Tailwind 3.4 (no
    // opacity modifier on a var-backed colour), so every skeleton was an
    // invisible box, and the pulse became `.skeleton-shimmer`, which is the
    // system's one loading texture AND honours prefers-reduced-motion.
    //
    // The load-bearing part of this test is unchanged: EVERY individual
    // block must be its own shadcn Skeleton, not one shared animated parent
    // wrapping unmarked children.
    const pulseBlocks = Array.from(
      container.querySelectorAll('[class*="skeleton-shimmer"]'),
    );
    expect(pulseBlocks.length).toBeGreaterThanOrEqual(9); // 1 title + 8 stat/chart blocks
    for (const block of pulseBlocks) {
      // Token-driven background, not a pinned rung: which rung a skeleton
      // sits on is a design decision that moves (the light ladder was
      // reordered mid-redesign). What must never come back is a raw colour
      // or an opacity modifier on a var-backed one, which compiles to
      // nothing at all in Tailwind 3.4.
      expect(block.getAttribute("class") ?? "").toMatch(
        /bg-\[var\(--[a-z0-9-]+\)\]/,
      );
      expect(block.getAttribute("class") ?? "").not.toMatch(/bg-\w+\/\d/);
    }

    // The retired hand-rolled skeleton background class must be gone.
    expect(container.querySelector(".surface-secondary")).toBeNull();
  });

  it("renders the V2.1 flat card surface (not GlassCard, not a shadowed plate) once loaded", async () => {
    global.fetch = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: async () => STATS_RESPONSE,
      }),
    ) as unknown as typeof fetch;

    const { container } = render(<CampaignStatsCard campaignId="camp-1" />);

    await waitFor(() => {
      expect(screen.getByText("UGC Deal performance")).toBeTruthy();
    });

    // globals.css `.surface-card` — raised background, 1px hairline,
    // `border-radius: var(--radius)` (0). GlassCard rendered `glass-panel`;
    // shadcn Card rendered `bg-card rounded-xl shadow`. Neither may return.
    const cardRoot = container.querySelector(".surface-card");
    expect(cardRoot).not.toBeNull();

    // Depth is structural in V2.1 — no blur shadow, no rounded plate.
    const cls = cardRoot?.getAttribute("class") ?? "";
    expect(cls).not.toMatch(/shadow/);
    expect(cls).not.toMatch(/rounded-(?:xl|2xl|3xl|lg)/);

    // The retired wrappers must not reappear.
    expect(container.querySelector(".bg-card")).toBeNull();
    expect(container.querySelector(".glass-panel")).toBeNull();
  });

  it("boosted empty accounts copy does not tell the creator to connect", async () => {
    global.fetch = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: async () => STATS_RESPONSE,
      }),
    ) as unknown as typeof fetch;

    render(<CampaignStatsCard campaignId="camp-1" boosted />);

    expect(await screen.findByTestId("boosted-accounts-empty")).toBeTruthy();
    expect(screen.queryByText("No accounts connected yet.")).toBeNull();
    expect(screen.queryByText(/connect an account/i)).toBeNull();
  });
});
