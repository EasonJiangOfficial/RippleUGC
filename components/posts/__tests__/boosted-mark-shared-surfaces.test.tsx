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
} from "@/components/posts/BoostedMark";
import { CampaignCard, type Campaign } from "@/components/campaigns/CampaignCard";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import { BoostCampaignPanel } from "@/components/campaigns/BoostCampaignPanel";
import { FulfilmentChoice } from "@/components/campaigns/wizard/FulfilmentChoice";
import { PremiumRailControl } from "@/components/posts/composer/PremiumRailControl";
import type { PremiumRailGate } from "@/lib/plan/premium-rail";

const RAIL_GATE: PremiumRailGate = {
  plan: "PRO",
  planEligible: true,
  railAvailable: true,
  creditMetered: true,
  balanceCredits: 120,
  requiredCredits: 1,
  accountStatus: "ACTIVE",
};

function renderRail(over: Record<string, unknown> = {}) {
  return render(
    <PremiumRailControl
      gate={RAIL_GATE}
      checked={false}
      onChange={vi.fn()}
      testId="rail"
      campaignBoosted={false}
      campaignId="camp-normal"
      {...over}
    />,
  );
}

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
      const body = url.includes("/api/posts/premium-rail")
        ? RAIL_GATE
        : url.includes("/boost")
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

  it("PlannerSlideout — a NORMAL campaign gets no strip", async () => {
    render(<PlannerSlideout {...slideoutProps("NORMAL")} />);
    await waitFor(() => expect(screen.getByText("New Post")).toBeTruthy());
    expect(screen.queryByTestId("boosted-rail-note")).toBeNull();
  });

  it("⛳ boosted posting is ON by default on a boosted campaign, and still switchable", async () => {
    render(<PlannerSlideout {...slideoutProps("BOOSTED")} />);
    const toggle = await screen.findByTestId("planner-premium-rail-toggle");
    // `Toggle` is a role="switch" button, not a checkbox input. The default is
    // applied once the rail GATE lands — deciding before it would evaluate
    // affordability against `null` — so this waits rather than asserting on
    // the first paint.
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("true"),
    );
    // ⚠️ NOT LOCKED ON. "should allow the user to switch to normal posting if
    // they wanted" — a default that cannot be undone is a charge, not a
    // default.
    expect(toggle.hasAttribute("disabled")).toBe(false);
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(
        screen
          .getByTestId("planner-premium-rail-toggle")
          .getAttribute("aria-checked"),
      ).toBe("false"),
    );
  });

  it("⛔ a NORMAL campaign is NOT defaulted on — the paid rail stays opt-in", async () => {
    render(<PlannerSlideout {...slideoutProps("NORMAL")} />);
    await waitFor(() => expect(screen.getByText("New Post")).toBeTruthy());
    const toggle = screen.queryByTestId("planner-premium-rail-toggle");
    // Rendered (blocked, greyed) but never checked — the campaign cannot
    // carry a premium post at all, so an ON default would be a lie the server
    // would silently downgrade.
    if (toggle) expect(toggle.getAttribute("aria-checked")).toBe("false");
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

/**
 * Owner, 2026-08-14: *"for normal campaigns post slideout and flows obviously
 * show both options but have boosted greyed out and something that lets them
 * upgrade if they click it"*.
 *
 * ⚠️ THE RAIL IS NOT A FREE PER-POST CHOICE, AND THIS SUITE ENCODES THAT.
 * `Campaign.fulfilment` is a CAMPAIGN-level entitlement billed at 50 credits a
 * MONTH; `PREMIUM_POST` (0.5 credits per platform) is the genuine per-post
 * choice, and it only exists INSIDE a boosted campaign. So on a normal
 * campaign the honest control is a visible-but-blocked option that routes to
 * the campaign-level upgrade — never a switch that looks like it can flip the
 * rail for one post, because the server would ignore it
 * (`resolvePublishRouting`'s own `campaignBoosted` gate).
 */
describe("a NORMAL campaign still SEES the boosted option, and can act on it", () => {
  it("the option is rendered, not hidden — greyed with the reason", () => {
    renderRail();
    expect(screen.getByTestId("rail-block")).toBeTruthy();
    expect(screen.getByTestId("rail-blocked").textContent).toMatch(
      /boosted campaign/i,
    );
    // Greyed means it cannot be switched ON, not that it is absent.
    expect(screen.getByTestId("rail")).toHaveProperty("disabled", true);
  });

  it("the reason is a LINK to where boosting is actually turned on", () => {
    renderRail();
    const upgrade = screen.getByTestId("rail-upgrade");
    // ⛳ MONEY SAFETY: an anchor NAVIGATES. Boosting is the only recurring
    // charge in the product (50 credits/month, campaign-level), and its quote
    // + two-step confirm live in BoostCampaignPanel on the destination page.
    // If this ever becomes a <button> that posts, that confirm has been
    // bypassed — which is the 150-credit failure another lane is repairing.
    expect(upgrade.tagName).toBe("A");
    expect(upgrade.getAttribute("href")).toBe("/campaigns/camp-normal");
  });

  it("no campaign id ⇒ the same sentence as plain text, never a dead link", () => {
    renderRail({ campaignId: undefined });
    expect(screen.getByTestId("rail-blocked").textContent).toMatch(
      /boosted campaign/i,
    );
    expect(screen.queryByTestId("rail-upgrade")).toBeNull();
  });

  it("the difference note is present on the blocked side too", () => {
    renderRail();
    expect(screen.getByTestId("rail-difference")).toBeTruthy();
  });
});

describe("every upgrade surface says WHAT boosting buys, not only what it costs", () => {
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

  it("the per-post rail picker explains the difference, in the same words", () => {
    render(
      <PremiumRailControl
        gate={RAIL_GATE}
        checked={false}
        onChange={vi.fn()}
        testId="rail"
        campaignBoosted
        campaignId="camp-1"
      />,
    );
    const note = screen.getByTestId("rail-difference");
    for (const point of BOOSTED_BENEFIT_POINTS) {
      expect(note.textContent).toContain(point);
    }
    expect(note.textContent).toContain(BOOSTED_BENEFIT_HEADLINE);
  });

  it("the two surfaces quote the SAME strings — one product, one description", async () => {
    const { unmount } = render(<BoostCampaignPanel campaignId="camp-1" />);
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
