/**
 * REGRESSION GUARD: the V2 price change must not strand existing subscribers.
 *
 * On 2026-07-31 the list prices moved to Lite $49 / Pro $129 / Max $349, and a
 * brand-new LITE tier was added to `planForPriceId`. The owner's decision was
 * explicitly **no migration of existing users** — so a creator still renewing
 * on the retired $69 Pro price or the $99 Max price MUST keep resolving to PRO
 * / MAX on every webhook, plan-sync and reconcile.
 *
 * Two distinct ways that could break, both asserted here:
 *
 *   1. The retired ids stop matching (someone drops `STRIPE_PRICE_LEGACY_*`
 *      while "cleaning up" the env). `planForPriceId` returns null, the webhook
 *      logs "unmapped price id" and the user's plan is never written.
 *   2. **A new tier CAPTURES an id belonging to an older one.** This is the
 *      subtle one and it is why LITE is matched LAST: if the same price id ever
 *      appears in both `STRIPE_LITE_PRICE_MONTHLY` and `STRIPE_PRICE_MONTHLY`
 *      (a plausible copy-paste when creating the V2 prices in the Stripe
 *      dashboard), order decides whether a paying Pro subscriber is silently
 *      demoted to Lite. It must resolve to the HIGHER tier.
 *
 * Env is stubbed and the module re-imported because `lib/stripe.ts` reads
 * `process.env` at module scope (same pattern as lib/__tests__/stripe-plan.test.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type PlanForPriceId = (id: string) => "LITE" | "PRO" | "MAX" | null;

// Current (V2) price ids.
const LITE_M = "price_v2_lite_monthly";
const LITE_Y = "price_v2_lite_yearly";
const PRO_M = "price_v2_pro_monthly";
const PRO_Y = "price_v2_pro_yearly";
const MAX_M = "price_v2_max_monthly";
const MAX_Y = "price_v2_max_yearly";

// RETIRED ids — the ones live subscribers are still renewing on. Named after
// the prices they represent so a failure reads plainly.
const LEGACY_PRO_69 = "price_legacy_pro_69_monthly";
const LEGACY_PRO_49_Y = "price_legacy_pro_49_yearly";
const LEGACY_MAX_99 = "price_legacy_max_99_monthly";
const LEGACY_MAX_79_Y = "price_legacy_max_79_yearly";

async function loadPlanForPriceId(): Promise<PlanForPriceId> {
  vi.resetModules();
  const mod = await import("@/lib/stripe");
  return mod.planForPriceId;
}

function stubCurrentPrices() {
  vi.stubEnv("STRIPE_LITE_PRICE_MONTHLY", LITE_M);
  vi.stubEnv("STRIPE_LITE_PRICE_YEARLY", LITE_Y);
  vi.stubEnv("STRIPE_PRICE_MONTHLY", PRO_M);
  vi.stubEnv("STRIPE_PRICE_YEARLY", PRO_Y);
  vi.stubEnv("STRIPE_PRICE_MAX_MONTHLY", MAX_M);
  vi.stubEnv("STRIPE_PRICE_MAX_YEARLY", MAX_Y);
}

describe("planForPriceId — legacy subscribers survive the V2 price change", () => {
  beforeEach(() => {
    stubCurrentPrices();
    vi.stubEnv(
      "STRIPE_PRICE_LEGACY_PRO",
      `${LEGACY_PRO_69}, ${LEGACY_PRO_49_Y}`,
    );
    vi.stubEnv(
      "STRIPE_PRICE_LEGACY_MAX",
      `${LEGACY_MAX_99},${LEGACY_MAX_79_Y}`,
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("retired PRO price ids still resolve to PRO, not null and not LITE", async () => {
    const planForPriceId = await loadPlanForPriceId();
    expect(planForPriceId(LEGACY_PRO_69)).toBe("PRO");
    expect(planForPriceId(LEGACY_PRO_49_Y)).toBe("PRO");
  });

  it("retired MAX price ids still resolve to MAX", async () => {
    const planForPriceId = await loadPlanForPriceId();
    expect(planForPriceId(LEGACY_MAX_99)).toBe("MAX");
    expect(planForPriceId(LEGACY_MAX_79_Y)).toBe("MAX");
  });

  it("tolerates whitespace in the comma-separated legacy env var", async () => {
    // The PRO var above is deliberately written with a space after the comma —
    // that is how a human pastes ids into a dashboard env field.
    const planForPriceId = await loadPlanForPriceId();
    expect(planForPriceId(LEGACY_PRO_49_Y)).toBe("PRO");
  });

  it("current V2 price ids resolve to their own tiers", async () => {
    const planForPriceId = await loadPlanForPriceId();
    expect(planForPriceId(LITE_M)).toBe("LITE");
    expect(planForPriceId(LITE_Y)).toBe("LITE");
    expect(planForPriceId(PRO_M)).toBe("PRO");
    expect(planForPriceId(PRO_Y)).toBe("PRO");
    expect(planForPriceId(MAX_M)).toBe("MAX");
    expect(planForPriceId(MAX_Y)).toBe("MAX");
  });

  it("an unmapped id is still null (callers treat it as 'not one of ours')", async () => {
    const planForPriceId = await loadPlanForPriceId();
    expect(planForPriceId("price_totally_unknown")).toBeNull();
  });

  it("never matches an empty price id against an unset env var", async () => {
    // Every unset id falls back to "". If "" could match, a runtime with no
    // Stripe config would map every empty id to a paid tier.
    vi.stubEnv("STRIPE_LITE_PRICE_MONTHLY", "");
    vi.stubEnv("STRIPE_LITE_PRICE_YEARLY", "");
    const planForPriceId = await loadPlanForPriceId();
    expect(planForPriceId("")).toBeNull();
  });
});

describe("planForPriceId — a new cheaper tier cannot capture a higher tier's id", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("resolves to PRO when the SAME id is configured as both LITE and PRO", async () => {
    stubCurrentPrices();
    const SHARED = "price_pasted_into_two_env_vars";
    vi.stubEnv("STRIPE_LITE_PRICE_MONTHLY", SHARED);
    vi.stubEnv("STRIPE_PRICE_MONTHLY", SHARED);
    const planForPriceId = await loadPlanForPriceId();
    // Fails toward honouring what the subscriber already pays for.
    expect(planForPriceId(SHARED)).toBe("PRO");
  });

  it("resolves to MAX when the SAME id is configured as both LITE and MAX", async () => {
    stubCurrentPrices();
    const SHARED = "price_pasted_into_lite_and_max";
    vi.stubEnv("STRIPE_LITE_PRICE_YEARLY", SHARED);
    vi.stubEnv("STRIPE_PRICE_MAX_YEARLY", SHARED);
    const planForPriceId = await loadPlanForPriceId();
    expect(planForPriceId(SHARED)).toBe("MAX");
  });

  it("a legacy PRO id also listed as a legacy LITE id still resolves to PRO", async () => {
    stubCurrentPrices();
    vi.stubEnv("STRIPE_PRICE_LEGACY_PRO", LEGACY_PRO_69);
    vi.stubEnv("STRIPE_PRICE_LEGACY_LITE", LEGACY_PRO_69);
    const planForPriceId = await loadPlanForPriceId();
    expect(planForPriceId(LEGACY_PRO_69)).toBe("PRO");
  });
});

describe("isLegacyPlanPriceId covers the new tier too", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("treats LITE, PRO and MAX plan prices as self-serve plan subscriptions", async () => {
    stubCurrentPrices();
    vi.stubEnv("STRIPE_WARMUP_PRICE_ID", "price_warmup_addon");
    vi.resetModules();
    const { isLegacyPlanPriceId } = await import("@/lib/stripe");
    expect(isLegacyPlanPriceId(LITE_M)).toBe(true);
    expect(isLegacyPlanPriceId(PRO_M)).toBe(true);
    expect(isLegacyPlanPriceId(MAX_M)).toBe(true);
    // The warmup ADD-ON is a different product and must never be cancelled by
    // the managed-service legacy-sub sweep.
    expect(isLegacyPlanPriceId("price_warmup_addon")).toBe(false);
    expect(isLegacyPlanPriceId("price_unknown")).toBe(false);
    expect(isLegacyPlanPriceId(null)).toBe(false);
  });
});
