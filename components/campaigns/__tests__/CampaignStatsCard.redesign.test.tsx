// @vitest-environment jsdom
/**
 * R3-W2 regression coverage: CampaignStatsCard's GlassCard -> shadcn Card and
 * hand-rolled StatsSkeleton -> shadcn Skeleton swap (redesign plan §5.4/§1
 * "GlassCard retired ... shadcn primitives with our tokens").
 *
 * These assert REAL rendered markup, not just "doesn't throw":
 *  - While loading, the skeleton placeholders are shadcn `Skeleton` elements
 *    (bg-primary/10 + animate-pulse baked into the primitive itself), NOT the
 *    old hand-rolled `surface-secondary` blocks wrapped in a manual
 *    `animate-pulse` div.
 *  - Once loaded, the card surface is the shadcn `Card` (`rounded-xl border
 *    bg-card` — see components/shadcn/card.tsx), not the retired
 *    `GlassCard`/`surface-card` motion wrapper.
 *
 * A mutation that reverted either swap (e.g. put GlassCard back, or dropped
 * the Skeleton primitive for a plain animate-pulse div) would turn these red.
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

  it("renders the shadcn Card surface (not GlassCard) once loaded", async () => {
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

    // shadcn Card's own base classes (components/shadcn/card.tsx) — GlassCard
    // never rendered `bg-card`; it rendered `surface-card` (or `glass-panel`).
    const cardRoot = container.querySelector(".bg-card");
    expect(cardRoot).not.toBeNull();
    expect(cardRoot?.getAttribute("class") ?? "").toMatch(/rounded-xl/);
    expect(cardRoot?.getAttribute("class") ?? "").toMatch(/border/);

    // The retired wrapper must not reappear.
    expect(container.querySelector(".surface-card")).toBeNull();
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
