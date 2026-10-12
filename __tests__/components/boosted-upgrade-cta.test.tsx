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
import { planBoostCapMessage } from "@/lib/plan/boosted-campaigns";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

const mockUseCreditBalance = vi.fn();
vi.mock("@/components/credits/use-credit-balance", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/credits/use-credit-balance")>()),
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
    ceilingCount: 3,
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
  /** ⛔ `null` is UNLIMITED (Max since 2026-08-31), never zero. */
  entitledCount: number | null,
  campaigns: PickerCampaign[],
  eligible = entitledCount === null || entitledCount > 0,
  /** The CEILING (Pro 3), a DIFFERENT number from the inclusion. `null` is
   *  unlimited, same wire spelling. */
  ceilingCount: number | null = null,
) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        available: true,
        eligible,
        entitledCount,
        ceilingCount,
        campaigns,
      }),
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
      /doesn't include boosted UGC Deals/i,
    );
    await expectUpgradeLink("boosted-ineligible-upgrade");
  });
});

describe("the campaign's boost panel", () => {
  it("PLAN_NOT_ELIGIBLE carries the way out", async () => {
    mountPanel(preview({ eligible: false, blockedReason: "PLAN_NOT_ELIGIBLE" }));
    // ⬅️ CHANGED 2026-08-31. This asserted /Pro includes one/i. Owner,
    // verbatim: *"For Pro Yeah limited to three boosted campaigns. Once they
    // meet the three, then obviously make them upgrade to max, which is
    // unlimited boosted campaigns."* The refusal now has to name BOTH new
    // numbers, because the ladder it points at is the whole reason the
    // refusal exists.
    expect((await screen.findByTestId("boost-ineligible")).textContent).toMatch(
      /Pro\s+includes one boosted UGC Deal and allows up to three/i,
    );
    // ⬅️ RE-POINTED 2026-08-31 (later the same day). MAX's INCLUSION is a
    // finite 3 and only its CEILING is unbounded, so the refusal names both.
    expect((await screen.findByTestId("boost-ineligible")).textContent).toMatch(
      /Max includes three and has no limit on how many more/i,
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

  it("a SPENT INCLUSION under the ceiling names the PRICE, not an upgrade", async () => {
    // Owner, 2026-08-31: *"no for pro it's 1 boosted campaign included, with a
    // ceiling of 3"*. A PRO creator who has used their ONE free deal can still
    // buy the 2nd and 3rd from that deal's own page, so sending them to
    // checkout for a plan would be a lie about what would change. The exit
    // here is navigation.
    mountPicker(1, [{ id: "a", name: "a", color: null, boosted: true }], true, 3);
    const spent = await screen.findByTestId("picker-inclusion-spent");
    expect(spent.textContent).toContain("already used all 1");
    expect(spent.textContent).toMatch(/credits a month/i);
    expect(screen.queryByTestId("picker-upgrade")).toBeNull();
  });

  it("AT THE CEILING it IS an upgrade prompt — Max is the only way past three", async () => {
    // The other half. Once the ceiling is reached there is nothing left to
    // buy, so withholding the link would be the dead end this whole file
    // exists to delete. The SHARED sentence, not a hand-typed one: the same
    // string the server refuses a POST with, so the screen and the 400 cannot
    // drift.
    mountPicker(
      1,
      [
        { id: "a", name: "a", color: null, boosted: true },
        { id: "b", name: "b", color: null, boosted: true },
        { id: "c", name: "c", color: null, boosted: true },
      ],
      true,
      3,
    );
    expect((await screen.findByTestId("picker-back")).getAttribute("href")).toBe(
      "/campaigns",
    );
    const spent = await screen.findByTestId("picker-inclusion-spent");
    expect(spent.textContent).toContain(planBoostCapMessage(3));
    // ⛔ And no price anywhere near it — past the ceiling there is nothing to
    // buy, so a credit figure would advertise a purchase the server refuses.
    expect(spent.textContent).not.toMatch(/credits/i);
    await expectUpgradeLink("picker-upgrade");
  });

  it("MAX (entitledCount null on the wire) is unlimited, and can never reach the spent dead end", async () => {
    // The other half of the same ruling, and the `?? 0` trap it created:
    // `JSON.stringify(Infinity)` is `null`, so a client reading this wire as
    // zero would show a MAX subscriber a "you have none" dead end. Three
    // already-boosted deals is exactly the fixture that would trip it.
    mountPicker(null, [
      { id: "a", name: "a", color: null, boosted: true },
      { id: "b", name: "b", color: null, boosted: true },
      { id: "c", name: "c", color: null, boosted: true },
    ]);
    expect(
      await screen.findByRole("heading", { name: /unlimited free boosted UGC Deals/i }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("picker-inclusion-spent")).toBeNull();
    expect(screen.queryByTestId("picker-ineligible")).toBeNull();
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
