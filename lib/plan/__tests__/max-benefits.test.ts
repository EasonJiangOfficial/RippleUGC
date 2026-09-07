/**
 * MAX'S NON-METERED DIFFERENTIATORS — THE RATCHET.
 *
 * ═══ WHY THIS FILE EXISTS ══════════════════════════════════════════════════
 * Owner, 2026-08-08, after modelling every usage volume against the shipped
 * ladder: *"MAX IS DOMINATED BY 'PRO PLUS TOP-UPS' AT EVERY LEVEL OF USAGE."*
 * MAX's step-up was credits + bundled boosted campaigns, both of which a PRO
 * customer can simply buy. `lib/plan/max-benefits.ts` is the registry of what
 * MAX gives that a top-up cannot, and this file is what stops that registry
 * decaying into a marketing list.
 *
 * Three failure modes, each with a section below:
 *   1. A benefit with NO server enforcement — a pricing bullet the API ignores.
 *   2. A benefit that quietly becomes PURCHASABLE — someone prices the axis in
 *      a new credit rate table and the differentiator evaporates without a
 *      single line of this module changing.
 *   3. A benefit built by TAKING SOMETHING FROM LITE OR PRO — recorded, or
 *      silently. The owner's standing instruction is "differentiate UP, never
 *      down"; the planner runway is the only new allowance here and its non-MAX
 *      value must stay byte-identical to the constant that shipped before it.
 *
 * ⛔ SECTION 3 WAS REFRAMED ON 2026-08-31, NOT WEAKENED. It used to assert that
 * EVERY entry's `takenFrom` is `"nothing"`. The owner then reversed the rule for
 * exactly one capability — *"Allow the new pro plan to have the inspiration page
 * but don't allow them to have the ripple agent"* — pulling the Inspiration
 * research agent off PRO (it had it since 2026-08) and off LITE (since
 * 2026-08-15, and it moves with PRO because a cheaper tier cannot keep a feature
 * the tier above it is denied). So the assertion is now the stronger one: every
 * entry is `"nothing"` EXCEPT `research-agent`, which must say out loud what it
 * took and when. A future removal that tries to pass itself off as `"nothing"`
 * fails here, and a second reversal has to add its own dated member and pin it
 * below rather than reuse this one.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

import {
  MAX_ONLY_BENEFITS,
  MAX_ONLY_BENEFIT_LABELS,
  PLANNER_RUNWAY_ROWS_BASE,
  PLANNER_RUNWAY_ROWS_MAX,
  hasMaxOnlyBenefits,
  maxBenefit,
  plannerRunwayRows,
} from "@/lib/plan/max-benefits";
import { MAX_UNFILLED_AUTO_ROWS } from "@/lib/posts/ensure-daily-rows";
import {
  BILLABLE_ACTIONS,
  CURRENT_BILLABLE_ACTIONS,
} from "@/lib/credits/rates";
import { PLAN_LIMITS } from "@/lib/plan-features";
import { PLAN_TIERS } from "@/lib/plan-tiers";

const REPO_ROOT = path.resolve(__dirname, "../../..");

describe("the registry is real (anti-vacuity)", () => {
  it("has entries, and every field is populated", () => {
    expect(MAX_ONLY_BENEFITS.length).toBeGreaterThanOrEqual(3);
    for (const b of MAX_ONLY_BENEFITS) {
      expect(b.id, "id").toMatch(/^[a-z][a-z0-9-]+$/);
      expect(b.label.length, `${b.id} label`).toBeGreaterThan(15);
      expect(b.enforcedAt.length, `${b.id} enforcedAt`).toBeGreaterThan(10);
      expect(b.costNote.length, `${b.id} costNote`).toBeGreaterThan(40);
    }
  });

  it("ids are unique and looking one up works", () => {
    const ids = MAX_ONLY_BENEFITS.map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(maxBenefit(ids[0])!.id).toBe(ids[0]);
    expect(maxBenefit("no-such-benefit")).toBeUndefined();
  });

  it("the marketed labels are DERIVED from the registry, not a parallel list", () => {
    expect([...MAX_ONLY_BENEFIT_LABELS]).toEqual(
      MAX_ONLY_BENEFITS.map((b) => b.label),
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 1. EVERY BENEFIT NAMES A REAL FILE THAT REALLY REFUSES PRO.
// ═══════════════════════════════════════════════════════════════════════════

describe("every benefit is ENFORCED somewhere that exists", () => {
  /** `"lib/plan.ts (canCreatePost → …)"` → `"lib/plan.ts"`. */
  const filePart = (enforcedAt: string) => enforcedAt.split(" ")[0];

  it.each(MAX_ONLY_BENEFITS.map((b) => [b.id, b] as const))(
    "%s — its enforcement module is on disk",
    (_id, b) => {
      const abs = path.join(REPO_ROOT, filePart(b.enforcedAt));
      expect(existsSync(abs), `${b.enforcedAt} does not exist`).toBe(true);
      // …and it is a real module, not an empty placeholder.
      expect(readFileSync(abs, "utf8").length).toBeGreaterThan(200);
    },
  );

  it("no benefit is 'enforced' by a React component", () => {
    // A client component is a suggestion, not a gate. Every entry must name a
    // server module — this is the exact defect that produced the historical
    // "enabled button that 403s" (and its mirror, a bullet nothing refuses).
    for (const b of MAX_ONLY_BENEFITS) {
      expect(b.enforcedAt, b.id).not.toMatch(/^components\//);
      expect(b.enforcedAt, b.id).not.toMatch(/\.tsx\b/);
    }
  });

  it("the three named enforcement points still contain their gate", () => {
    // Positive half: the file existing is not the same as it still gating.
    const read = (f: string) => readFileSync(path.join(REPO_ROOT, f), "utf8");
    expect(read("lib/plan.ts")).toContain("PLAN_LIMITS[plan].postsPerDay");
    expect(read("lib/refresh-cap.ts")).toContain(
      "export async function claimDailyRefresh",
    );
    expect(read("lib/posts/ensure-daily-rows.ts")).toContain(
      "plannerRunwayRows(",
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. NONE OF IT MAY BECOME BUYABLE. THIS IS THE WHOLE POINT OF THE TIER.
// ═══════════════════════════════════════════════════════════════════════════

describe("no benefit is purchasable with credits", () => {
  it("every entry declares itself unpurchasable", () => {
    for (const b of MAX_ONLY_BENEFITS) expect(b.purchasable).toBe(false);
  });

  it("…and the live rate table AGREES — no axis here has a price", () => {
    // The declaration above is a claim; this is the proof. v2 prices EDIT,
    // PREMIUM_POST and BOOSTED_CAMPAIGN and nothing else — in particular `POST`
    // was REMOVED (not zeroed), which is what makes API-post headroom
    // unbuyable, and there has never been a refresh or planner-row action.
    expect([...CURRENT_BILLABLE_ACTIONS].sort()).toEqual([
      "BOOSTED_CAMPAIGN",
      "EDIT",
      "PREMIUM_POST",
    ]);
    for (const forbidden of [
      "POST",
      "REFRESH",
      "PLANNER_ROW",
      "VIEW_REFRESH",
    ]) {
      expect(
        (CURRENT_BILLABLE_ACTIONS as readonly string[]).includes(forbidden),
        `${forbidden} is priceable — a MAX differentiator just became a top-up`,
      ).toBe(false);
    }
    // `POST` still exists as a HISTORICAL action (v1 ledger rows reprice
    // through it), so the assertion above must be about the CURRENT set — this
    // pins that distinction so a future reader does not "simplify" it away.
    expect((BILLABLE_ACTIONS as readonly string[]).includes("POST")).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. LITE AND PRO GAVE UP NOTHING. THE OWNER'S ONE HARD RULE.
// ═══════════════════════════════════════════════════════════════════════════

describe("differentiate UP, never down", () => {
  it("every entry except the one owner-directed removal records that nothing was taken", () => {
    for (const b of MAX_ONLY_BENEFITS) {
      if (b.id === "research-agent") continue;
      expect(b.takenFrom, b.id).toBe("nothing");
    }
  });

  it("the research agent records EXACTLY what it took, from whom, and when", () => {
    // The honesty assertion. `"nothing"` here would be a lie: PRO held this
    // capability from 2026-08 and LITE from 2026-08-15, and both lost it on
    // 2026-08-31 by owner direction — *"Allow the new pro plan to have the
    // inspiration page but don't allow them to have the ripple agent"*.
    const agent = maxBenefit("research-agent")!;
    expect(agent, "the registry must carry the removal").toBeDefined();
    expect(agent.takenFrom).toBe("pro-and-lite-2026-08-31");
    // Pinned by id so the value cannot drift onto some other entry, and so a
    // second reversal must mint its own dated member instead of reusing this.
    for (const b of MAX_ONLY_BENEFITS) {
      if (b.id !== "research-agent") {
        expect(
          b.takenFrom,
          `${b.id} must not borrow the reversal marker`,
        ).not.toBe("pro-and-lite-2026-08-31");
      }
    }
    // It is a MAX-only gate on the SERVER, not a hidden button.
    expect(agent.enforcedAt).toContain("app/api/inspiration/ask/route.ts");
    expect(agent.enforcedAt).toContain("requireResearchAgentUser");
    expect(
      readFileSync(
        path.join(REPO_ROOT, "app/api/inspiration/ask/route.ts"),
        "utf8",
      ),
    ).toContain("requireResearchAgentUser");
    // And it costs a provider per query, so it may never be marketed as free.
    expect(agent.marginalCost).toBe("provider");
  });

  it("the label sits at index 1 so the MAX card's derived bullets do not move", () => {
    // MAX's pricing card reads `MAX_ONLY_BENEFIT_LABELS[0]` for its headline
    // bullet and `.slice(3)` for the rest (lib/pricing-display.ts). Index 0
    // must stay the API-post headroom, and the research agent must sit inside
    // the skipped prefix — the card already prints "AI research agent" in its
    // own words and would otherwise say it twice.
    expect(MAX_ONLY_BENEFITS[0].id).toBe("api-post-headroom");
    expect(MAX_ONLY_BENEFITS[1].id).toBe("research-agent");
    expect(MAX_ONLY_BENEFITS[2].id).toBe("view-refresh-headroom");
    expect(MAX_ONLY_BENEFIT_LABELS.slice(3)).not.toContain(
      maxBenefit("research-agent")!.label,
    );
  });

  it("the planner runway for every non-MAX tier is the ORIGINAL constant", () => {
    // ⚠️ THE LOAD-BEARING ASSERTION OF THIS WHOLE CHANGE. 30 is the flat
    // `MAX_UNFILLED_AUTO_ROWS` every tier shared before the runway became
    // per-plan. If someone ever lowers it "so Max looks better", this fails.
    expect(PLANNER_RUNWAY_ROWS_BASE).toBe(30);
    expect(MAX_UNFILLED_AUTO_ROWS).toBe(PLANNER_RUNWAY_ROWS_BASE);
    for (const plan of PLAN_TIERS) {
      if (plan === "MAX" || plan === "ADMIN") continue;
      expect(plannerRunwayRows(plan), plan).toBe(PLANNER_RUNWAY_ROWS_BASE);
    }
  });

  it("MAX and ADMIN get strictly more, and it is a real increase", () => {
    expect(plannerRunwayRows("MAX")).toBe(PLANNER_RUNWAY_ROWS_MAX);
    expect(plannerRunwayRows("ADMIN")).toBe(PLANNER_RUNWAY_ROWS_MAX);
    expect(PLANNER_RUNWAY_ROWS_MAX).toBeGreaterThan(PLANNER_RUNWAY_ROWS_BASE);
  });

  it("`hasMaxOnlyBenefits` admits MAX/ADMIN and refuses everyone else", () => {
    expect(hasMaxOnlyBenefits("MAX")).toBe(true);
    expect(hasMaxOnlyBenefits("ADMIN")).toBe(true);
    for (const plan of ["FREE", "LITE", "PRO"] as const) {
      expect(hasMaxOnlyBenefits(plan), plan).toBe(false);
    }
  });

  it("the two QUOTA benefits still describe the shipped PLAN_LIMITS", () => {
    // The labels quote numbers. Numbers in prose drift; these are pinned to the
    // table so a cap change makes the marketing line fail rather than lie.
    expect(maxBenefit("api-post-headroom")!.label).toContain(
      String(PLAN_LIMITS.max.postsPerDay),
    );
    expect(maxBenefit("view-refresh-headroom")!.label).toContain(
      String(PLAN_LIMITS.max.refreshesPerDay),
    );
    expect(PLAN_LIMITS.max.postsPerDay).toBeGreaterThan(
      PLAN_LIMITS.pro.postsPerDay,
    );
    expect(PLAN_LIMITS.max.refreshesPerDay).toBeGreaterThan(
      PLAN_LIMITS.pro.refreshesPerDay,
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. THE COST CLAIMS ARE NOT ALLOWED TO BE FLATTERING.
// ═══════════════════════════════════════════════════════════════════════════

describe("marginal cost is stated honestly", () => {
  it("at least one benefit is genuinely zero-marginal-cost", () => {
    // Otherwise the whole exercise ("find what costs the owner ~nothing")
    // produced nothing and the registry is just a re-labelling of quota.
    expect(MAX_ONLY_BENEFITS.some((b) => b.marginalCost === "none")).toBe(true);
  });

  it("the two rails that spend a PROVIDER budget say so — no free-lunch claims", () => {
    // API posting bills Post-for-Me; view refresh bills RapidAPI. Marking
    // either "none" would tell the owner his margin is safe when it is not.
    expect(maxBenefit("api-post-headroom")!.marginalCost).toBe("provider");
    expect(maxBenefit("view-refresh-headroom")!.marginalCost).toBe("provider");
    expect(maxBenefit("planner-runway")!.marginalCost).toBe("none");
  });
});
