// @vitest-environment jsdom
/**
 * THE PRICE A CREATOR SEES IS THE PRICE THE LEDGER TAKES — AND IT NAMES ITS UNIT.
 *
 * Owner, 2026-08-14, verbatim: *"also make sure it's pretty obvious editing
 * costs 4 credits while posting costs .50 per platform"*.
 *
 * ═══ WHAT THIS FILE ACTUALLY PROVES, AND WHY THE OBVIOUS TEST DOESN'T ══════
 * Asserting `screen.getByText("4 credits")` proves the string "4 credits" is on
 * screen. It does NOT prove the 4 came from the rate table — a hard-coded `4`
 * in JSX passes that assertion forever, and keeps passing on the day a v4 table
 * reprices editing. That is not a hypothetical in this repo: rate table v3
 * (2026-08-12) moved `PREMIUM_POST` from a flat 2 to 0.5 PER PLATFORM, so every
 * literal `2` in a component would now be wrong by 4× at the fan-out ceiling.
 *
 * So the derivation is proved the only way it can be: `vi.mock` the rate table
 * to a DIFFERENT set of prices, re-import the copy module, and assert the
 * rendered words MOVED. A literal cannot move. See "the moving-rate proof".
 *
 * ═══ THE UNIT IS THE PART THAT IS EASY TO GET WRONG ════════════════════════
 * `EDIT` is 4 credits PER VIDEO and does NOT multiply with fan-out.
 * `PREMIUM_POST` is 0.5 credits PER PLATFORM TARGET and DOES. One video, edited,
 * premium-posted to three platforms is 4 + 1.5 = 5.5 credits — not 4 × 3, not
 * 4 + 0.5. Copy that blurs the two units makes a creator mis-predict their bill,
 * which is worse than saying nothing, so every surface is pinned to state its
 * unit explicitly.
 *
 * ═══ AND STANDARD POSTING IS FREE ══════════════════════════════════════════
 * `PREMIUM_POST` prices the phone-farm rail ONLY. Ordinary auto-posting through
 * the API is unmetered on every plan and LITE holds no credits at all while
 * posting 40×/day. A surface that says "posting costs 0.5 credits" full stop is
 * describing a product Ripple does not sell.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import path from "node:path";

import { priceCredits } from "@/lib/credits/rates";
import {
  EDIT_UNIT_CREDITS,
  EDIT_UNIT_NOTE,
  PREMIUM_POST_UNIT_CREDITS,
  STANDARD_POSTING_FREE_NOTE,
  balanceAfterNote,
  creditsLabel,
  premiumPostTotalCredits,
  premiumPostUnitNote,
  shortfallNote,
  trialEditsNote,
} from "@/lib/plan/cost-copy";
import { PremiumRailControl } from "@/components/posts/composer/PremiumRailControl";
import { PostEditRequestPanel } from "@/components/editing/PostEditRequestPanel";
import { SidebarCredits } from "@/components/credits/SidebarCredits";
import type { PremiumRailGate } from "@/lib/plan/premium-rail";
import type { EditRequestGateDto } from "@/components/editing/edit-request-dto";
import type { CreditBalanceView } from "@/components/credits/use-credit-balance";

const REPO_ROOT = path.resolve(__dirname, "..", "..");

afterEach(cleanup);

// ═══════════════════════════════════════════════════════════════════════════
// Fixtures — every price comes from the table, never from a literal.
// ═══════════════════════════════════════════════════════════════════════════

function railGate(over: Partial<PremiumRailGate> = {}): PremiumRailGate {
  return {
    plan: "PRO",
    planEligible: true,
    railAvailable: true,
    creditMetered: true,
    balanceCredits: 90,
    requiredCredits: PREMIUM_POST_UNIT_CREDITS,
    accountStatus: "ACTIVE",
    ...over,
  };
}

function editGate(over: Partial<EditRequestGateDto> = {}): EditRequestGateDto {
  return {
    plan: "PRO",
    planEligible: true,
    creditMetered: true,
    balanceCredits: 90,
    requiredCredits: EDIT_UNIT_CREDITS,
    accountStatus: "ACTIVE",
    trialEditsRemaining: null,
    ...over,
  };
}

/** The edit panel's create branch, opened, with the toggle already on. */
function renderEditPanel(gate: EditRequestGateDto) {
  return render(
    <PostEditRequestPanel
      gate={gate}
      request={null}
      postId="post-1"
      campaignId="camp-1"
      hasReferenceVideo
      postHasVideo={false}
      assets={[]}
      autoEdit
      notes=""
      uploading={false}
      submitting={false}
      error={null}
      onPickFiles={vi.fn()}
      onRemoveAsset={vi.fn()}
      onToggleAutoEdit={vi.fn()}
      onNotesChange={vi.fn()}
      onSubmit={vi.fn()}
      initialComposerOpen
    />,
  );
}

function meteredBalance(over: Partial<CreditBalanceView> = {}): CreditBalanceView {
  return {
    metered: true,
    balanceCredits: 90,
    monthlyAllotmentCredits: 90,
    lowBalance: false,
    accountStatus: "ACTIVE",
    postCostCredits: priceCredits("PREMIUM_POST", 1),
    editCostCredits: priceCredits("EDIT", 1),
    ...over,
  } as CreditBalanceView;
}

// ═══════════════════════════════════════════════════════════════════════════
// 1. THE UNITS ARE STATED, AND THEY ARE THE RIGHT UNITS
// ═══════════════════════════════════════════════════════════════════════════

describe("the unit is stated every time, because the two prices are in DIFFERENT units", () => {
  it("editing is priced PER VIDEO and says so, never per platform", () => {
    expect(EDIT_UNIT_NOTE).toMatch(/per video/i);
    expect(EDIT_UNIT_NOTE).not.toMatch(/per platform/i);
    // The clause that pre-empts the mis-read: an edit is one charge however
    // wide the finished cut later fans out.
    expect(EDIT_UNIT_NOTE).toMatch(/however many platforms/i);
  });

  it("a premium post is priced PER PLATFORM and says so, never per video", () => {
    const note = premiumPostUnitNote(3);
    expect(note).toMatch(/per platform/i);
    expect(note).not.toMatch(/per video/i);
  });

  it("the premium unit note names the COUNT it is being multiplied by", () => {
    expect(premiumPostUnitNote(3)).toContain("3 platforms selected");
    // Singular is not "1 platforms" — a creator with one account reads this.
    expect(premiumPostUnitNote(1)).toContain("1 platform selected");
  });

  it("EDIT does not multiply with platform count; PREMIUM_POST does", () => {
    // Restating the rate table's own invariant at the copy layer, because this
    // is the exact confusion the owner asked to be made obvious.
    expect(priceCredits("EDIT", 1)).toBe(EDIT_UNIT_CREDITS);
    expect(premiumPostTotalCredits(1)).toBe(PREMIUM_POST_UNIT_CREDITS);
    expect(premiumPostTotalCredits(4)).toBe(PREMIUM_POST_UNIT_CREDITS * 4);
    // One video edited and posted to 3 platforms: ONE edit charge, THREE post
    // charges. Not 4 × 3, and not 4 + 0.5.
    expect(EDIT_UNIT_CREDITS + premiumPostTotalCredits(3)).toBe(
      EDIT_UNIT_CREDITS + PREMIUM_POST_UNIT_CREDITS * 3,
    );
  });

  it("an empty selection quotes the 1-platform floor, never a free post", () => {
    expect(premiumPostTotalCredits(0)).toBe(PREMIUM_POST_UNIT_CREDITS);
    expect(premiumPostTotalCredits(-2)).toBe(PREMIUM_POST_UNIT_CREDITS);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. THE MULTIPLIED TOTAL IS SHOWN, NOT LEFT AS THE CREATOR'S ARITHMETIC
// ═══════════════════════════════════════════════════════════════════════════

describe("a multi-platform selection shows the multiplied TOTAL, not just the unit rate", () => {
  it.each([1, 2, 3, 4])("%i platforms renders the unit AND the total", (n) => {
    render(
      <PremiumRailControl
        gate={railGate()}
        checked={false}
        onChange={vi.fn()}
        platformCount={n}
      />,
    );
    const total = PREMIUM_POST_UNIT_CREDITS * n;
    expect(screen.getByTestId("premium-rail-toggle-cost-amount").textContent).toBe(
      creditsLabel(total),
    );
    expect(screen.getByTestId("premium-rail-toggle-cost-unit").textContent).toContain(
      `${creditsLabel(PREMIUM_POST_UNIT_CREDITS)} per platform`,
    );
  });

  it("shows the remaining balance alongside, so the total lands in context", () => {
    render(
      <PremiumRailControl
        gate={railGate({ balanceCredits: 10 })}
        checked={false}
        onChange={vi.fn()}
        platformCount={4}
      />,
    );
    expect(screen.getByTestId("premium-rail-toggle-cost-detail").textContent).toBe(
      creditsLabel(10 - PREMIUM_POST_UNIT_CREDITS * 4) + " left after this",
    );
  });

  it("is HONEST when the action would exceed the balance: the gap, not a remainder", () => {
    // Balance covers one platform, the creator has selected four.
    render(
      <PremiumRailControl
        gate={railGate({ balanceCredits: PREMIUM_POST_UNIT_CREDITS })}
        checked={false}
        onChange={vi.fn()}
        platformCount={4}
      />,
    );
    const mark = screen.getByTestId("premium-rail-toggle-cost");
    expect(mark.getAttribute("data-tone")).toBe("short");
    expect(screen.getByTestId("premium-rail-toggle-cost-detail").textContent).toBe(
      creditsLabel(PREMIUM_POST_UNIT_CREDITS * 3) + " short",
    );
    // A negative "left after this" would be the dishonest rendering.
    expect(mark.textContent).not.toMatch(/-\d/);
  });

  it("the shortfall is carried by a WORD, not only by a colour", () => {
    render(
      <PremiumRailControl
        gate={railGate({ balanceCredits: 0 })}
        checked={false}
        onChange={vi.fn()}
        platformCount={2}
      />,
    );
    // Someone who cannot tell warning-amber from ink must still read the state.
    expect(screen.getByTestId("premium-rail-toggle-cost").textContent).toMatch(
      /short/i,
    );
  });

  it("balanceAfterNote refuses to render a negative remainder", () => {
    expect(balanceAfterNote(1, 4)).toBeNull();
    expect(balanceAfterNote(4, 4)).toBe("0 credits left after this");
    expect(shortfallNote(4, 4)).toBeNull();
    expect(shortfallNote(1, 4)).toBe("3 credits short");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. THE EDIT SURFACE
// ═══════════════════════════════════════════════════════════════════════════

describe("the editing request states 4 credits PER VIDEO at the button that spends it", () => {
  it("renders the cost mark with the table's price and the per-video unit", () => {
    renderEditPanel(editGate());
    expect(screen.getByTestId("post-edit-request-cost-amount").textContent).toBe(
      creditsLabel(EDIT_UNIT_CREDITS),
    );
    expect(screen.getByTestId("post-edit-request-cost-unit").textContent).toMatch(
      /per video/i,
    );
  });

  it("the submit button still names the price, so the last thing read is the cost", () => {
    renderEditPanel(editGate());
    expect(screen.getByTestId("post-edit-request-submit").textContent).toContain(
      creditsLabel(EDIT_UNIT_CREDITS),
    );
  });

  it("never describes an edit as costing anything per platform", () => {
    const { container } = renderEditPanel(editGate());
    expect(container.textContent ?? "").not.toMatch(/per platform/i);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. STANDARD POSTING IS FREE — NO SURFACE MAY IMPLY OTHERWISE
// ═══════════════════════════════════════════════════════════════════════════

describe("standard posting is never described as metered", () => {
  it("the free-rail sentence is REUSED from lib/plan-features, not reinvented", async () => {
    const { PLAN_RAILS_SUMMARY } = await import("@/lib/plan-features");
    expect(STANDARD_POSTING_FREE_NOTE).toBe(PLAN_RAILS_SUMMARY);
    expect(STANDARD_POSTING_FREE_NOTE).toMatch(/free on every plan/i);
  });

  it("the sidebar's price list says which posting is free, and prices the other PER PLATFORM", () => {
    render(<SidebarCredits balance={meteredBalance()} />);
    const costs = screen.getByTestId("sidebar-credits-costs").textContent ?? "";
    // The premium rail is the only metered one, and it is per PLATFORM.
    expect(costs).toContain(`Premium post ${priceCredits("PREMIUM_POST", 1)}/platform`);
    // Editing is per VIDEO.
    expect(costs).toContain(`Edit ${priceCredits("EDIT", 1)}/video`);
    // And the free rail is named outright, so the balance is not read as a
    // posting budget.
    expect(costs).toMatch(/normal posting is free/i);
  });

  it("the sidebar never prints a bare 'Post <n>' that reads as a posting price", () => {
    render(<SidebarCredits balance={meteredBalance()} />);
    const costs = screen.getByTestId("sidebar-credits-costs").textContent ?? "";
    // The old line was `Post 2 · Edit 4`. An unqualified capital-P "Post"
    // followed by a figure is the defect; "Premium post 0.5/platform" is the
    // fix, so this is deliberately CASE-SENSITIVE.
    expect(costs).not.toMatch(/(^|[^a-zA-Z])Post \d/);
  });

  it("the premium rail control keeps its 'leave this off and it is free' reassurance", () => {
    render(
      <PremiumRailControl gate={railGate()} checked={false} onChange={vi.fn()} />,
    );
    expect(screen.getByTestId("premium-rail-toggle-block").textContent).toMatch(
      /free/i,
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 5. A PLAN THAT CANNOT HOLD CREDITS IS NEVER QUOTED ONE
// ═══════════════════════════════════════════════════════════════════════════

describe("a non-metered account gets honest copy, never a credit figure", () => {
  it("LITE / FREE hold no credits, so the sidebar renders NOTHING at all", () => {
    render(
      <SidebarCredits balance={{ metered: false } as unknown as CreditBalanceView} />,
    );
    expect(screen.queryByTestId("sidebar-credits")).toBeNull();
  });

  it("the premium rail shows NO cost mark on a plan outside the credit system", () => {
    render(
      <PremiumRailControl
        gate={railGate({ creditMetered: false })}
        checked={false}
        onChange={vi.fn()}
        platformCount={4}
      />,
    );
    expect(screen.queryByTestId("premium-rail-toggle-cost")).toBeNull();
    expect(
      screen.getByTestId("premium-rail-toggle-block").textContent ?? "",
    ).not.toMatch(/credit/i);
  });

  it("a TRIAL is told about its free edits, and is quoted no credit price", () => {
    // resolveCreatorEditRequestGate returns creditMetered:false WITH a real
    // trialEditsRemaining for a trialing creator — the one cohort that is both
    // outside the credit system and still bounded.
    renderEditPanel(
      editGate({ creditMetered: false, trialEditsRemaining: 3, balanceCredits: 0 }),
    );
    expect(screen.queryByTestId("post-edit-request-cost")).toBeNull();
    const note = screen.getByTestId("post-edit-request-trial-note").textContent ?? "";
    expect(note).toMatch(/free while you're on trial/i);
    expect(note).toContain("3 edits left");
    // The button must not quote a price the trial is never charged.
    expect(
      screen.getByTestId("post-edit-request-submit").textContent ?? "",
    ).not.toMatch(/credit/i);
  });

  it("a trial that has SPENT its free edits is told that, not shown a price", () => {
    expect(trialEditsNote(0)).toMatch(/used every free edit/i);
    expect(trialEditsNote(0)).not.toMatch(/credit/i);
    expect(trialEditsNote(null)).toBeNull();
  });

  it("an ADMIN-shaped gate (non-metered, no trial) shows neither price nor trial note", () => {
    renderEditPanel(editGate({ creditMetered: false, trialEditsRemaining: null }));
    expect(screen.queryByTestId("post-edit-request-cost")).toBeNull();
    expect(screen.queryByTestId("post-edit-request-trial-note")).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 6. THE MOVING-RATE PROOF — the only real evidence nothing is hard-coded
// ═══════════════════════════════════════════════════════════════════════════

describe("the moving-rate proof: change the table, and every rendered figure moves", () => {
  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(() => {
    vi.doUnmock("@/lib/credits/rates");
    vi.resetModules();
  });

  /**
   * Prices deliberately unlike today's 4 / 0.5, and unlike each other, so a
   * literal left anywhere in the chain shows up as an unchanged string rather
   * than coincidentally matching.
   */
  const FAKE_EDIT = 11;
  const FAKE_PREMIUM_POST = 1.5;

  async function copyModuleAtFakeRates() {
    vi.doMock("@/lib/credits/rates", async () => {
      const actual =
        await vi.importActual<typeof import("@/lib/credits/rates")>(
          "@/lib/credits/rates",
        );
      return {
        ...actual,
        /**
         * ⚠️ ONLY the two actions under test are faked. `BOOSTED_CAMPAIGN` must
         * keep its real WHOLE-credit price: `lib/plan/boosted-campaigns.ts`
         * runs it through `creditsToCents`, which throws on a fraction, and
         * `lib/plan-features.ts` imports that at module load — so a blanket
         * override takes down the whole import graph rather than testing it.
         */
        priceCredits: (action: string, unitCount = 1, version?: number) => {
          if (action === "EDIT") return FAKE_EDIT * unitCount;
          if (action === "PREMIUM_POST") return FAKE_PREMIUM_POST * unitCount;
          return (
            actual.priceCredits as (
              a: string,
              u: number,
              v: number,
            ) => number
          )(action, unitCount, version ?? actual.CREDIT_RATE_VERSION);
        },
      };
    });
    return import("@/lib/plan/cost-copy");
  }

  it("the EDIT copy tracks the table — a hard-coded 4 could not move", async () => {
    const copy = await copyModuleAtFakeRates();
    expect(copy.EDIT_UNIT_CREDITS).toBe(FAKE_EDIT);
    expect(copy.EDIT_UNIT_NOTE).toContain(`${FAKE_EDIT} credits per video`);
    // And it has genuinely CHANGED from the real one — a mock that silently
    // failed to apply would leave these equal and prove nothing.
    expect(copy.EDIT_UNIT_NOTE).not.toBe(EDIT_UNIT_NOTE);
  });

  it("the PREMIUM_POST copy tracks the table, unit AND multiplied total", async () => {
    const copy = await copyModuleAtFakeRates();
    expect(copy.PREMIUM_POST_UNIT_CREDITS).toBe(FAKE_PREMIUM_POST);
    expect(copy.premiumPostUnitNote(3)).toContain(
      `${FAKE_PREMIUM_POST} credits per platform`,
    );
    expect(copy.premiumPostTotalCredits(3)).toBe(FAKE_PREMIUM_POST * 3);
    expect(copy.premiumPostUnitNote(3)).not.toBe(premiumPostUnitNote(3));
  });

  it("the RENDERED premium-rail cost moves with the table too, not just the copy module", async () => {
    await copyModuleAtFakeRates();
    const { PremiumRailControl: Control } = await import(
      "@/components/posts/composer/PremiumRailControl"
    );
    render(
      <Control
        // The gate carries the server's per-unit price; the component
        // multiplies it. Both halves must be the mocked figure.
        gate={{ ...railGate(), requiredCredits: FAKE_PREMIUM_POST }}
        checked={false}
        onChange={vi.fn()}
        platformCount={2}
      />,
    );
    expect(screen.getByTestId("premium-rail-toggle-cost-amount").textContent).toBe(
      `${FAKE_PREMIUM_POST * 2} credits`,
    );
    expect(screen.getByTestId("premium-rail-toggle-cost-unit").textContent).toContain(
      `${FAKE_PREMIUM_POST} credits per platform`,
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 7. THE SOURCE GUARD — no literal where a rate belongs
// ═══════════════════════════════════════════════════════════════════════════

describe("no cost-bearing surface writes a price as a literal", () => {
  /**
   * The surfaces that RENDER a credit price. Each must reach it through
   * `priceCredits`, a `cost-copy` export, or a server-resolved gate field —
   * never by typing the number.
   *
   * ⚠️ A DENYLIST OF NUMBERS WOULD BE USELESS, because "4" appears in a hundred
   * innocent places (`w-4`, `gap-4`, `slice(0, 4)`). So this looks for a number
   * ADJACENT TO THE WORD "credit", which is the shape a hard-coded price
   * actually takes: `"4 credits"`, `{4} credits`, `credits: 0.5`.
   */
  const SURFACES = [
    "components/credits/CostMark.tsx",
    "components/credits/SidebarCredits.tsx",
    "components/posts/composer/PremiumRailControl.tsx",
    "components/editing/PostEditRequestPanel.tsx",
    "lib/plan/cost-copy.ts",
    "lib/plan/premium-rail.ts",
  ];

  /**
   * Two shapes, and only two, because a broader pattern flags honest code:
   *   • `4 credits` / `0.5 credit` — a price written out as text or JSX.
   *   • `requiredCredits: 4` / `costCredits={0.5}` — a PRICE FIELD assigned a
   *     literal. Deliberately does NOT match `balanceCredits: 0`, which is the
   *     structural "this plan holds no credits" zero (spec Q8), not a price.
   */
  const LITERAL_PRICE =
    /(\b\d+(?:\.\d+)?\s*credits?\b|\b(?:required|cost|price|unit|rate)[A-Za-z]*Credits?\s*[:=]\s*\{?\s*\d)/i;

  function codeOnly(src: string): string {
    // Strip block and line comments: these files argue about "4 credits" at
    // length in their docblocks, and a doc comment is not a rendered price.
    return src
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/(^|[^:])\/\/[^\n]*/g, "$1 ");
  }

  it("the guard's own matcher is correct (guards the guard)", () => {
    expect(LITERAL_PRICE.test('"4 credits"')).toBe(true);
    expect(LITERAL_PRICE.test("requiredCredits: 4")).toBe(true);
    expect(LITERAL_PRICE.test("creditsLabel(offer.requiredCredits)")).toBe(false);
    expect(LITERAL_PRICE.test('className="h-4 w-4"')).toBe(false);
    expect(LITERAL_PRICE.test("priceCredits('EDIT', 1)")).toBe(false);
    // Spec Q8's structural zero is not a price and must not be flagged.
    expect(LITERAL_PRICE.test("balanceCredits: 0,")).toBe(false);
  });

  it.each(SURFACES)("%s writes no price literal outside its comments", (rel) => {
    const src = codeOnly(readFileSync(path.join(REPO_ROOT, rel), "utf8"));
    const hits = src
      .split("\n")
      .map((line, i) => ({ line: line.trim(), n: i + 1 }))
      .filter(({ line }) => LITERAL_PRICE.test(line));
    expect(
      hits,
      hits.length
        ? `${rel} hard-codes a credit price:\n` +
            hits.map((h) => `  line ~${h.n}: ${h.line}`).join("\n") +
            `\nRead it from priceCredits(...) / lib/plan/cost-copy.ts instead — ` +
            `a literal cannot follow a rate-table version bump.`
        : "",
    ).toEqual([]);
  });
});
