// @vitest-environment jsdom
/**
 * ⛳ ONE BOOSTED MARK, ON EVERY SURFACE THAT SHARES THE NORMAL POST.
 *
 * Owner, 2026-08-14, verbatim: *"with boosted posts and campaigns make sure
 * that the planner slideout and other surfaces that share the normal post
 * thing are differentiated"* and *"make sure people understand that a boosted
 * campaign allows them to auto-post and auto-warm up when they try to upgrade
 * to a boosted campaign across all the different screens with that"*.
 *
 * ═══ WHY THIS FILE, WHEN THREE SURFACES ALREADY HAVE THEIR OWN SUITES ══════
 * `planner-boosted-mark-ui.test.tsx` and `composer/campaign-step-boosted-mark
 * .test.tsx` each pin ONE surface. What neither of them can catch is the
 * failure that actually happened here: a surface rendering its OWN boosted
 * indicator (CampaignCard shipped a green hand-rolled tag with no glyph while
 * the planner showed a Klein one) or rendering NONE at all (the planner
 * slideout — the surface the owner named FIRST — read `fulfilment` only to
 * pass it to a control far below the fold, so a 50-credit-a-month post opened
 * pixel-identical to a free one).
 *
 * So this asserts the SHARED component, by its `boosted-mark` testid, on each
 * surface — and asserts the NORMAL counterpart shows nothing, because "the
 * badge is always there" and "the badge means boosted" fail differently and a
 * one-sided test cannot tell them apart.
 *
 * ⚠️ IF YOU ARE HERE BECAUSE THIS IS RED: do not add a local badge to satisfy
 * it. Import `BoostedMark` (components/posts/BoostedMark.tsx). Divergent
 * indicators are how "differentiated" quietly stops being true.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { id: "user-1", email: "u@example.com" } },
    status: "authenticated",
  }),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));

vi.mock("next/dynamic", () => ({
  default: () => {
    const DynamicStub = () => null;
    return DynamicStub;
  },
}));

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const {
            initial,
            animate,
            exit,
            transition,
            whileTap,
            whileHover,
            variants,
            layout,
            layoutId,
            ...rest
          } = props;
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

import {
  BOOSTED_BENEFIT_HEADLINE,
  BOOSTED_BENEFIT_POINTS,
} from "@/lib/plan/boosted-campaigns";
import { CampaignCard, type Campaign } from "@/components/campaigns/CampaignCard";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import { BoostCampaignPanel } from "@/components/campaigns/BoostCampaignPanel";
import { FulfilmentChoice } from "@/components/campaigns/wizard/FulfilmentChoice";

class FakeEventSource {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close(): void {}
}

const IG_ACCOUNT = {
  id: "acc-1",
  platform: "INSTAGRAM",
  username: "iggy",
  tokenExpiresAt: null,
  provider: "POST_FOR_ME",
};

function campaign(fulfilment: "NORMAL" | "BOOSTED"): Campaign {
  return {
    id: `camp-${fulfilment.toLowerCase()}`,
    name: fulfilment === "BOOSTED" ? "Sleep Gummies" : "Desk Setup Tips",
    color: "#3b82f6",
    description: null,
    createdAt: "2026-06-01T00:00:00.000Z",
    brandId: null,
    brand: null,
    fulfilment,
    connectedAccounts: [],
    _count: { scheduledPosts: 3 },
  };
}

function slideoutCampaign(fulfilment: "NORMAL" | "BOOSTED") {
  return {
    id: "camp-1",
    name: "Sleep Gummies",
    color: "#3b82f6",
    connectedAccounts: [IG_ACCOUNT],
    brandId: null,
    requiredPlatforms: [],
    fulfilment,
  };
}

function slideoutProps(fulfilment: "NORMAL" | "BOOSTED") {
  return {
    open: true,
    onClose: vi.fn(),
    campaignId: "camp-1",
    campaignName: "Sleep Gummies",
    campaignColor: "#3b82f6",
    campaignAccounts: [IG_ACCOUNT],
    campaigns: [slideoutCampaign(fulfilment)],
    prefillDate: "2030-06-09",
    onPostCreated: vi.fn(),
  } as unknown as React.ComponentProps<typeof PlannerSlideout>;
}

/** `GET /api/campaigns/:id/boost` — the not-yet-boosted upgrade ask. */
const BOOST_PREVIEW_OFF = {
  available: true,
  eligible: true,
  campaignId: "camp-1",
  boosted: false,
  boostedAt: null,
  activeCount: 0,
  entitledCount: 1,
  remainingIncluded: 1,
  chargeCredits: 0,
  recurringCredits: 50,
  cycleKey: "2026-08",
  nextChargeAt: null,
  balanceCredits: 120,
  shortfallCredits: 0,
  blockedReason: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : String(input);
      const body = url.includes("/boost")
          ? BOOST_PREVIEW_OFF
          : url.includes("/api/credits/balance")
            ? { plan: "PRO", balanceCredits: 120 }
            : {};
      return {
        ok: true,
        status: 200,
        json: async () => body,
        text: async () => JSON.stringify(body),
      } as unknown as Response;
    }),
  );
});

describe("the shared boosted mark reaches every surface it must", () => {
  it("CampaignCard — a BOOSTED campaign wears the shared mark", () => {
    render(
      <CampaignCard campaign={campaign("BOOSTED")} onDeleteRequest={vi.fn()} />,
    );
    const mark = screen.getByTestId("boosted-mark");
    // NOT colour-only: the WORD is present, so the mark survives greyscale,
    // a colour-blind read, and a screen reader.
    expect(mark.textContent).toMatch(/boosted/i);
  });

  /**
   * ⛳ PICKED AS BOOSTED, PARTNER CALL NOT YET MARKED.
   *
   * Owner, 2026-08-27: *"this is a boosted campaign yet it says normal
   * posting"*. `fulfilment` stays NORMAL until the charge lands, so a card
   * testing `fulfilment === "BOOSTED"` showed a boosted deal as an ordinary
   * one. `isPartnerRailCampaign` is true from the moment the deal is picked.
   * Display only: nothing on this card is billed or counted.
   */
  // ⛳⛳ INVERTED 2026-08-31. This asserted the OPPOSITE: that a NORMAL
  // campaign with `boostRequestedAt` set wore the BOOSTED mark. That was the
  // defect the owner reported — *"voice cursor is a boosted campaign what do
  // you mean pending"*, *"what is pending boost ... that shoudlnt be a
  // thing"*. A card must not claim a fact the database denies.
  it("CampaignCard — a stale boostRequestedAt wears NOTHING", () => {
    render(
      <CampaignCard
        // Cast: the prop type no longer declares the field, which is the
        // compile-time half of the fix. This asserts the RUNTIME half — a
        // payload that still carries it changes nothing on screen.
        campaign={{
          ...campaign("NORMAL"),
          boostRequestedAt: "2026-08-26T10:00:00.000Z",
        } as unknown as Parameters<typeof CampaignCard>[0]["campaign"]}
        onDeleteRequest={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("boosted-mark")).toBeNull();
  });

  it("CampaignCard — a NORMAL campaign wears nothing", () => {
    render(
      <CampaignCard campaign={campaign("NORMAL")} onDeleteRequest={vi.fn()} />,
    );
    expect(screen.queryByTestId("boosted-mark")).toBeNull();
  });

  it("PlannerSlideout compose form — a BOOSTED campaign is marked", async () => {
    render(<PlannerSlideout {...slideoutProps("BOOSTED")} />);
    await waitFor(() =>
      expect(screen.getAllByTestId("boosted-mark").length).toBeGreaterThan(0),
    );
  });

  it("PlannerSlideout — a boosted campaign changes the SCREEN, not just adds a tag", async () => {
    render(<PlannerSlideout {...slideoutProps("BOOSTED")} />);
    // The rail strip: structure (Klein edge + filled band) plus the sentence,
    // so the slide-out reads as a different kind of screen on open.
    const note = await screen.findByTestId("boosted-rail-note");
    expect(note.textContent).toContain(BOOSTED_BENEFIT_HEADLINE);
  });

  /**
   * ⛳ ONE MARK, ONE ROW (owner, 2026-08-31, on a screenshot of the strip with
   * the deal-pill row stacked beneath it: *"combine these"*, and of the line
   * under that: *"remove this"*).
   *
   * The stacked layout put a boosted mark in BOTH rows. Merging them is what
   * removes the duplicate — so this pins the merge, not a second de-dupe rule:
   * on a fixed deal (nothing to switch to) the pill lives INSIDE the strip and
   * the compose form carries exactly one mark.
   *
   * ⚠️ This is the fixed-deal case only. `slideoutProps` passes a single
   * postable campaign; with two or more the switcher renders instead and keeps
   * its own mark on the trigger, which is the deliberate "the rail travels
   * with the choice" behaviour and is NOT what the owner was looking at.
   */
  it("PlannerSlideout — a fixed BOOSTED deal shows ONE mark, with the deal pill on the strip's line", async () => {
    render(<PlannerSlideout {...slideoutProps("BOOSTED")} />);
    const note = await screen.findByTestId("boosted-rail-note");
    // The deal's name rides the strip rather than a second row below it.
    expect(note.textContent).toContain("Sleep Gummies");
    expect(screen.getAllByTestId("boosted-mark")).toHaveLength(1);
    // The line that explained a switcher with nowhere to go is gone.
    expect(
      screen.queryByText("No other UGC deals available to switch to"),
    ).toBeNull();
  });

  it("PlannerSlideout — a NORMAL campaign gets no strip", async () => {
    render(<PlannerSlideout {...slideoutProps("NORMAL")} />);
    await waitFor(() => expect(screen.getByText("New Post")).toBeTruthy());
    expect(screen.queryByTestId("boosted-rail-note")).toBeNull();
  });

  it("the per-post rail toggle stays gone on both fulfilments", async () => {
    render(<PlannerSlideout {...slideoutProps("BOOSTED")} />);
    await waitFor(() =>
      expect(screen.getAllByTestId("boosted-mark").length).toBeGreaterThan(0),
    );
    expect(screen.queryByTestId("planner-premium-rail-toggle")).toBeNull();
  });

  it("PlannerSlideout compose form — a NORMAL campaign is not", async () => {
    render(<PlannerSlideout {...slideoutProps("NORMAL")} />);
    // Give the same amount of time the boosted case needed before asserting
    // absence, so this cannot pass merely by racing the first render.
    await waitFor(() => expect(screen.getByText("New Post")).toBeTruthy());
    expect(screen.queryByTestId("boosted-mark")).toBeNull();
  });

  it("BoostCampaignPanel — an already-boosted campaign wears the mark", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const body = { ...BOOST_PREVIEW_OFF, boosted: true, activeCount: 1 };
        return {
          ok: true,
          status: 200,
          json: async () => body,
          text: async () => JSON.stringify(body),
        } as unknown as Response;
      }),
    );
    render(<BoostCampaignPanel campaignId="camp-1" />);
    expect(await screen.findByTestId("boosted-mark")).toBeTruthy();
  });
});

describe("every upgrade surface says WHAT boosting buys, not only what it costs", () => {
/**
 * The boost offer became OPT-IN on a normal deal (owner, 2026-08-26: "why is
 * booking showing up on normal campaigns"). The benefits live behind a "Boost
 * this UGC Deal" button now. Both cases below are about WHAT the benefits say
 * once shown, not about when they appear, so they open the offer first and
 * their assertions are untouched. The gate has its own case in
 * components/campaigns/__tests__/BoostCampaignPanel.test.tsx.
 */
async function openBoostOffer(): Promise<void> {
  await screen.findByText("Fulfilment");
  const btn = screen.queryByTestId("boost-offer-open");
  if (btn) fireEvent.click(btn);
}

  it("the shared strings name posting AND warm-up, in the customer's words", () => {
    const all = [BOOSTED_BENEFIT_HEADLINE, ...BOOSTED_BENEFIT_POINTS].join(" ");
    expect(all).toMatch(/post/i);
    expect(all).toMatch(/warm/i);
    // ⛔ No internal vocabulary. These are OUR words for our supplier, not the
    // customer's words for what they bought — and each one has shipped to a
    // customer at least once (see BoostCampaignPanel / FulfilmentChoice).
    for (const banned of ["partner rail", "phone farm", "fulfilment", "Swello"]) {
      expect(all.toLowerCase()).not.toContain(banned.toLowerCase());
    }
  });

  it("BoostCampaignPanel states the benefit BEFORE the price, on the upgrade ask", async () => {
    render(<BoostCampaignPanel campaignId="camp-1" />);
    await openBoostOffer();
    const benefits = await screen.findByTestId("boost-benefits");
    expect(benefits.textContent).toContain(BOOSTED_BENEFIT_HEADLINE);
    for (const point of BOOSTED_BENEFIT_POINTS) {
      expect(benefits.textContent).toContain(point);
    }
    // The quote is still there — this ADDS the benefit, it does not replace
    // the number the creator is about to be charged.
    expect(screen.getByTestId("boost-quote")).toBeTruthy();
  });

  it("FulfilmentChoice — the first place a rail is picked names the benefit", async () => {
    render(<FulfilmentChoice value="BOOSTED" onChange={vi.fn()} />);
    const benefits = await screen.findByTestId("boosted-benefits");
    for (const point of BOOSTED_BENEFIT_POINTS) {
      expect(benefits.textContent).toContain(point);
    }
    expect(screen.getByText(BOOSTED_BENEFIT_HEADLINE)).toBeTruthy();
  });

  it("the two surfaces quote the SAME strings — one product, one description", async () => {
    const { unmount } = render(<BoostCampaignPanel campaignId="camp-1" />);
    await openBoostOffer();
    const panelText = (await screen.findByTestId("boost-benefits")).textContent ?? "";
    unmount();

    render(<FulfilmentChoice value="BOOSTED" onChange={vi.fn()} />);
    const choiceText = (await screen.findByTestId("boosted-benefits")).textContent ?? "";

    for (const point of BOOSTED_BENEFIT_POINTS) {
      expect(panelText).toContain(point);
      expect(choiceText).toContain(point);
    }
  });
});
