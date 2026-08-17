// @vitest-environment jsdom
/**
 * REGRESSION — "Upgrade to Pro or Max", with nothing to press.
 *
 * Three boosted refusal surfaces named the two plans that would resolve the
 * refusal and shipped NO control: `grep -c "next/link"` returned 0 on all
 * three files. The creator was told exactly what would unblock them and given
 * no way to do it, which is a worse dead end than a greyed button, because it
 * reads as an instruction rather than a state.
 *
 *   1. components/campaigns/wizard/FulfilmentChoice.tsx  — the wizard step
 *      where boosted is chosen for the FIRST time; correctly greyed out, and
 *      still never actionable.
 *   2. components/campaigns/BoostCampaignPanel.tsx       — two branches:
 *      PLAN_NOT_ELIGIBLE and TRIAL_BOOST_CAP.
 *   3. app/campaigns/boosted-picker/page.tsx             — the worst of them:
 *      a FULL PAGE reached only from a notification, so a creator arrives with
 *      no back-stack and no sidebar, and three of its terminal branches
 *      rendered one centred paragraph and nothing else.
 *
 * WHY THE ASSERTIONS ARE ON THE HREF AND NOT ON THE WORDS. The words were
 * never the bug. Every case below asserts a real anchor with a real in-app
 * destination, and asserts that all of them agree, because the failure mode
 * this replaces is three surfaces hand-typing three hrefs that drift the first
 * time /pricing moves. The shared source is `PLAN_UPGRADE_ACTION`
 * (lib/plan/refusal-action.ts), the same object `planRefusalAction()` hands a
 * server-sent refusal.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";

import { PLAN_UPGRADE_ACTION } from "@/lib/plan/refusal-action";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

const mockUseCreditBalance = vi.fn();
vi.mock("@/components/credits/use-credit-balance", () => ({
  useCreditBalance: () => mockUseCreditBalance(),
}));

import { FulfilmentChoice } from "@/components/campaigns/wizard/FulfilmentChoice";
import {
  BoostCampaignPanel,
  type BoostPreviewWire,
} from "@/components/campaigns/BoostCampaignPanel";
import BoostedSlotPickerPage from "@/app/campaigns/boosted-picker/page";

/** The one assertion every surface owes: a real anchor, at the shared route. */
async function expectUpgradeLink(testId: string) {
  const link = await screen.findByTestId(testId);
  expect(link.tagName).toBe("A");
  expect(link.getAttribute("href")).toBe(PLAN_UPGRADE_ACTION.href);
  expect(link.textContent).toBe(PLAN_UPGRADE_ACTION.label);
  return link;
}

function preview(over: Partial<BoostPreviewWire> = {}): BoostPreviewWire {
  return {
    available: true,
    eligible: true,
    campaignId: "c1",
    boosted: false,
    boostedAt: null,
    activeCount: 0,
    entitledCount: 1,
    remainingIncluded: 1,
    chargeCredits: 0,
    recurringCredits: 0,
    cycleKey: "2026-07-15",
    nextChargeAt: "2026-08-15T00:00:00.000Z",
    balanceCredits: 100,
    shortfallCredits: 0,
    blockedReason: null,
    ...over,
  };
}

function mountPanel(p: BoostPreviewWire) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: { method?: string }) =>
      !init?.method || init.method === "GET"
        ? { ok: true, json: async () => p }
        : { ok: true, json: async () => ({ ok: true }) },
    ),
  );
  return render(<BoostCampaignPanel campaignId="c1" />);
}

interface PickerCampaign {
  id: string;
  name: string;
  color: string | null;
  boosted: boolean;
}

function mountPicker(
  entitledCount: number,
  campaigns: PickerCampaign[],
  eligible = entitledCount > 0,
) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ available: true, eligible, entitledCount, campaigns }),
    }),
  );
  return render(<BoostedSlotPickerPage />);
}

beforeEach(() => {
  vi.unstubAllGlobals();
});
afterEach(() => cleanup());

describe("the wizard's boosted option", () => {
  it("gives a LITE creator a real link, not just the sentence 'Upgrade to Pro or Max'", async () => {
    mockUseCreditBalance.mockReturnValue({
      balance: { plan: "LITE", balanceCredits: 500 },
      loading: false,
    });
    render(<FulfilmentChoice value={null} onChange={() => {}} />);

    // The reason still has to be on the page beside the control it explains.
    expect(screen.getByTestId("boosted-ineligible").textContent).toMatch(
      /doesn't include boosted campaigns/i,
    );
    await expectUpgradeLink("boosted-ineligible-upgrade");
  });
});

describe("the campaign's boost panel", () => {
  it("PLAN_NOT_ELIGIBLE carries the way out", async () => {
    mountPanel(preview({ eligible: false, blockedReason: "PLAN_NOT_ELIGIBLE" }));
    expect((await screen.findByTestId("boost-ineligible")).textContent).toMatch(
      /Pro includes one/i,
    );
    await expectUpgradeLink("boost-ineligible-upgrade");
  });

  it("TRIAL_BOOST_CAP carries it too — the server agrees it is an entitlement refusal", async () => {
    mountPanel(preview({ blockedReason: "TRIAL_BOOST_CAP" }));
    await expectUpgradeLink("boost-trial-cap-upgrade");
  });
});

describe("the boosted picker — a full page reached only from a notification", () => {
  it("the ineligible branch has both an upgrade link and a way back", async () => {
    mountPicker(0, [], false);
    await expectUpgradeLink("picker-upgrade");
    expect((await screen.findByTestId("picker-back")).getAttribute("href")).toBe(
      "/campaigns",
    );
  });

  it("a SPENT inclusion is not an upsell, but it still gets a way out", async () => {
    mountPicker(1, [{ id: "a", name: "a", color: null, boosted: true }]);
    expect((await screen.findByTestId("picker-back")).getAttribute("href")).toBe(
      "/campaigns",
    );
    // Selling a plan to a PRO creator who simply used their inclusion is a lie
    // about what would change; the exit is navigation, not checkout.
    expect(screen.queryByTestId("picker-upgrade")).toBeNull();
  });

  it("the environment-switched-off branch is also not a dead end", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ available: false, eligible: false, entitledCount: 0, campaigns: [] }),
      }),
    );
    render(<BoostedSlotPickerPage />);
    await waitFor(async () =>
      expect((await screen.findByTestId("picker-back")).getAttribute("href")).toBe(
        "/campaigns",
      ),
    );
    expect(screen.queryByTestId("picker-upgrade")).toBeNull();
  });
});
