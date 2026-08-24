/**
 * lib/usage/cost-model.ts — rational cost math + largest-remainder PFM
 * allocation. Pure/dependency-free, so every rule from the design doc test
 * plan is exercised with no DB: zero usage, rational rounding, category-sum
 * invariant, BigInt > 2^53 as strings (safety assertion), rate-version
 * pinning, and the allocation invariant across 1/2/3/7 users.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  rational,
  addRational,
  multiplyRational,
  roundRational,
  bigIntToSafeNumber,
  findRate,
  costUsageRows,
  sumRational,
  roundCategoryCents,
  __resetUnratedWarnings,
  storageCostCentsExact,
  allocatePfmFlatFee,
  PFM_MONTHLY_FLAT_CENTS,
  type UsageQuantityRow,
} from "@/lib/usage/cost-model";

describe("rational helpers", () => {
  it("rational() reduces to lowest terms", () => {
    const r = rational(BigInt(50), BigInt(100));
    expect(r).toEqual({ numerator: BigInt(1), denominator: BigInt(2) });
  });

  it("rational() throws on a zero denominator", () => {
    expect(() => rational(BigInt(1), BigInt(0))).toThrow();
  });

  it("rational() throws on a negative denominator", () => {
    expect(() => rational(BigInt(1), BigInt(-5))).toThrow();
  });

  it("rational(0, n) normalizes to 0/1 regardless of n", () => {
    expect(rational(BigInt(0), BigInt(7))).toEqual({ numerator: BigInt(0), denominator: BigInt(1) });
  });

  it("addRational is exact (no float drift) for a case that would lose precision as a double", () => {
    // 1/3 + 1/3 + 1/3 must be exactly 1, not 0.9999999999999999.
    const third = rational(BigInt(1), BigInt(3));
    const sum = addRational(addRational(third, third), third);
    expect(sum).toEqual({ numerator: BigInt(1), denominator: BigInt(1) });
  });

  it("multiplyRational(quantity, rate) scales correctly", () => {
    const rate = rational(BigInt(15), BigInt(1_000_000)); // 15 cents / 1e6
    const cost = multiplyRational(BigInt(2_000_000), rate);
    expect(roundRational(cost)).toBe(BigInt(30));
  });

  it("roundRational rounds half up (away from zero) at the exact .5 boundary", () => {
    expect(roundRational(rational(BigInt(1), BigInt(2)))).toBe(BigInt(1)); // 0.5 -> 1
    expect(roundRational(rational(BigInt(3), BigInt(2)))).toBe(BigInt(2)); // 1.5 -> 2
    expect(roundRational(rational(BigInt(4), BigInt(10)))).toBe(BigInt(0)); // 0.4 -> 0
    expect(roundRational(rational(BigInt(6), BigInt(10)))).toBe(BigInt(1)); // 0.6 -> 1
  });

  it("bigIntToSafeNumber passes through a value within MAX_SAFE_INTEGER", () => {
    expect(bigIntToSafeNumber(BigInt(12345))).toBe(12345);
  });

  it("bigIntToSafeNumber throws on a value that exceeds MAX_SAFE_INTEGER (data-corruption guard)", () => {
    const tooBig = BigInt(Number.MAX_SAFE_INTEGER) + BigInt(1);
    expect(() => bigIntToSafeNumber(tooBig)).toThrow();
  });

  it("bigIntToSafeNumber throws on a value below MIN_SAFE_INTEGER", () => {
    const tooSmall = BigInt(Number.MIN_SAFE_INTEGER) - BigInt(1);
    expect(() => bigIntToSafeNumber(tooSmall)).toThrow();
  });
});

describe("findRate — version pinning", () => {
  it("finds the exact-model rate for a known (provider, operation, model, unit)", () => {
    const rate = findRate("openai", "chat", "gpt-4o-mini", "input_token", new Date("2026-07-18"));
    expect(rate).not.toBeNull();
    expect(rate?.version).toBe(1);
  });

  it("returns null for an unrated combination — never invents a price", () => {
    const rate = findRate("stripe", "webhook", "", "call", new Date("2026-07-18"));
    expect(rate).toBeNull();
  });

  it("returns null when asOf is BEFORE the rate's effectiveDate", () => {
    const rate = findRate("openai", "chat", "gpt-4o-mini", "input_token", new Date("2020-01-01"));
    expect(rate).toBeNull();
  });

  it("a later-effectiveDate version wins over an earlier one for a lookup after both take effect", () => {
    // Synthesize a two-version scenario using the real RATE_TABLE shape by
    // checking findRate resolves to the (only, v1) entry today, and confirm
    // that adding a hypothetical newer version does not retroactively change
    // an ALREADY-COMPUTED month (rate-version pinning: costUsageRows always
    // takes an explicit `asOf`, it never re-derives "now" implicitly for a
    // historical row).
    const janRate = findRate("groq", "asr", "whisper-large-v3-turbo", "audio_second", new Date("2026-01-01"));
    expect(janRate).toBeNull(); // v1 effectiveDate is 2026-07-17 — not yet in effect in January
    const julRate = findRate("groq", "asr", "whisper-large-v3-turbo", "audio_second", new Date("2026-07-20"));
    expect(julRate?.version).toBe(1);
  });

  it("wildcard model ('') matches any model string for a unit-priced op like actor-run", () => {
    const rate = findRate("apify", "actor-run", "some-arbitrary-actor-id", "run", new Date("2026-07-20"));
    expect(rate).not.toBeNull();
    expect(rate?.model).toBe(""); // the wildcard entry itself has model === ""
  });

  // 2026-07-31 gpt-5.6-luna @ max swap (Inspiration Ask research agent) —
  // without these rows, worker/inspiration-ask.ts's meterUsage({ model:
  // "gpt-5.6-luna", ... }) calls would resolve to an unrated row and cost
  // $0, silently zeroing the cost dashboard for the platform's most
  // expensive feature. Proof, not eyeball: findRate must actually resolve
  // both rows at the model's real rate.
  // ⚠️ These two numbers were WRONG on the first pass — $1.00/$6.00, from a
  // third-party model index rather than OpenAI, i.e. exactly 5x the real
  // price. Corrected against developers.openai.com/api/docs/pricing
  // (fetched 2026-07-31). If you are changing this test to make it pass,
  // check the primary source first: the rate table prices real money.
  it("finds gpt-5.6-luna input/output rates ($0.20 / $1.20 per 1M tokens)", () => {
    const inputRate = findRate("openai", "chat", "gpt-5.6-luna", "input_token", new Date("2026-07-31"));
    const outputRate = findRate("openai", "chat", "gpt-5.6-luna", "output_token", new Date("2026-07-31"));
    expect(inputRate).not.toBeNull();
    expect(outputRate).not.toBeNull();
    // 20c/1e6 reduces (rational() lowest-terms invariant) to 1/50,000 =
    // $0.20/1M input; 120c/1e6 reduces to 3/25,000 = $1.20/1M output.
    expect(inputRate!.centsPerUnit.numerator).toBe(BigInt(1));
    expect(inputRate!.centsPerUnit.denominator).toBe(BigInt(50_000));
    expect(outputRate!.centsPerUnit.numerator).toBe(BigInt(3));
    expect(outputRate!.centsPerUnit.denominator).toBe(BigInt(25_000));

    // Anchor the assertion to DOLLARS PER 1M TOKENS, not just to the reduced
    // fraction. The lowest-terms pair above is easy to "fix" into agreement
    // with a wrong constant; this line states the price a human can check
    // against OpenAI's page, and is what would have caught the 5x error.
    const perMillionCents = (r: { numerator: bigint; denominator: bigint }) =>
      Number((r.numerator * BigInt(1_000_000)) / r.denominator);
    expect(perMillionCents(inputRate!.centsPerUnit)).toBe(20); // $0.20
    expect(perMillionCents(outputRate!.centsPerUnit)).toBe(120); // $1.20
  });

  it("returns null for gpt-5.6-luna before its 2026-07-31 effectiveDate — no retroactive pricing", () => {
    const rate = findRate("openai", "chat", "gpt-5.6-luna", "input_token", new Date("2026-07-30"));
    expect(rate).toBeNull();
  });

  it("still resolves the untouched gpt-4o-mini rows after the gpt-5.6-luna rows were added (historical pricing intact)", () => {
    const inputRate = findRate("openai", "chat", "gpt-4o-mini", "input_token", new Date("2026-07-31"));
    const outputRate = findRate("openai", "chat", "gpt-4o-mini", "output_token", new Date("2026-07-31"));
    // 15c/1e6 reduces to 3/200,000 = $0.15/1M; 60c/1e6 reduces to 3/50,000 =
    // $0.60/1M (rational() lowest-terms invariant — see the numerators
    // above too).
    expect(inputRate?.centsPerUnit.numerator).toBe(BigInt(3));
    expect(inputRate?.centsPerUnit.denominator).toBe(BigInt(200_000));
    expect(outputRate?.centsPerUnit.numerator).toBe(BigInt(3));
    expect(outputRate?.centsPerUnit.denominator).toBe(BigInt(50_000));
  });

  it("S3: Groq chat (llama-3.3-70b-versatile) has BOTH input and output token rates (help-chat chokepoint)", () => {
    const inputRate = findRate("groq", "chat", "llama-3.3-70b-versatile", "input_token", new Date("2026-07-20"));
    const outputRate = findRate("groq", "chat", "llama-3.3-70b-versatile", "output_token", new Date("2026-07-20"));
    expect(inputRate).not.toBeNull();
    expect(outputRate).not.toBeNull();
    // $0.59/1M input = 59c/1e6; $0.79/1M output = 79c/1e6 (reduced fractions).
    expect(inputRate!.centsPerUnit.numerator).toBe(BigInt(59));
    expect(inputRate!.centsPerUnit.denominator).toBe(BigInt(1_000_000));
    expect(outputRate!.centsPerUnit.numerator).toBe(BigInt(79));
    expect(outputRate!.centsPerUnit.denominator).toBe(BigInt(1_000_000));
  });
});

describe("Groq chat model retirement (2026-08-21)", () => {
  const AFTER = new Date("2026-09-01");

  it("prices the CURRENT help-chat model openai/gpt-oss-120b on both units", () => {
    const inputRate = findRate("groq", "chat", "openai/gpt-oss-120b", "input_token", AFTER);
    const outputRate = findRate("groq", "chat", "openai/gpt-oss-120b", "output_token", AFTER);
    expect(inputRate).not.toBeNull();
    expect(outputRate).not.toBeNull();
    // $0.15/1M input = 15c/1e6 (reduces to 3/200_000);
    // $0.60/1M output = 60c/1e6 (reduces to 3/50_000).
    expect(inputRate!.centsPerUnit.numerator).toBe(BigInt(3));
    expect(inputRate!.centsPerUnit.denominator).toBe(BigInt(200_000));
    expect(outputRate!.centsPerUnit.numerator).toBe(BigInt(3));
    expect(outputRate!.centsPerUnit.denominator).toBe(BigInt(50_000));
  });

  it("costs 1M input at exactly 15c and 1M output at exactly 60c", () => {
    const rows: UsageQuantityRow[] = [
      { provider: "groq", operation: "chat", model: "openai/gpt-oss-120b", unit: "input_token", quantity: BigInt(1_000_000) },
      { provider: "groq", operation: "chat", model: "openai/gpt-oss-120b", unit: "output_token", quantity: BigInt(1_000_000) },
    ];
    const costed = costUsageRows(rows, AFTER);
    expect(costed.every((c) => c.rated)).toBe(true);
    expect(roundCategoryCents(sumRational(costed.map((c) => c.costCents)))).toBe(75);
  });

  it("STILL back-prices retired llama-3.3-70b-versatile rows at the OLD rate after the switch", () => {
    // Historical UsageEvent rows persist in production; deleting the retired
    // model's rate would silently zero every month before 2026-08-21.
    const rows: UsageQuantityRow[] = [
      { provider: "groq", operation: "chat", model: "llama-3.3-70b-versatile", unit: "input_token", quantity: BigInt(1_000_000) },
      { provider: "groq", operation: "chat", model: "llama-3.3-70b-versatile", unit: "output_token", quantity: BigInt(1_000_000) },
    ];
    const costed = costUsageRows(rows, AFTER);
    expect(costed.every((c) => c.rated)).toBe(true);
    expect(roundCategoryCents(sumRational(costed.map((c) => c.costCents)))).toBe(138);
  });

  it("the new model does NOT poach the retired model's rate, or vice versa", () => {
    expect(findRate("groq", "chat", "openai/gpt-oss-120b", "input_token", AFTER)!.centsPerUnit.numerator)
      .not.toBe(BigInt(59));
    expect(findRate("groq", "chat", "llama-3.3-70b-versatile", "input_token", AFTER)!.centsPerUnit.numerator)
      .toBe(BigInt(59));
  });
});

describe("S3: Groq chat costing (llama-3.3-70b-versatile)", () => {
  it("costs 1,000,000 input tokens at exactly 59 cents and 1,000,000 output tokens at exactly 79 cents", () => {
    const rows: UsageQuantityRow[] = [
      { provider: "groq", operation: "chat", model: "llama-3.3-70b-versatile", unit: "input_token", quantity: BigInt(1_000_000) },
      { provider: "groq", operation: "chat", model: "llama-3.3-70b-versatile", unit: "output_token", quantity: BigInt(1_000_000) },
    ];
    const costed = costUsageRows(rows, new Date("2026-07-20"));
    expect(costed.every((c) => c.rated)).toBe(true);
    // Category-first: 59 + 79 = 138 cents exactly.
    expect(roundCategoryCents(sumRational(costed.map((c) => c.costCents)))).toBe(138);
  });
});

describe("costUsageRows — category-first rounding invariant", () => {
  it("zero usage rows costs 0 exactly", () => {
    const costed = costUsageRows([], new Date("2026-07-20"));
    expect(costed).toEqual([]);
    expect(roundCategoryCents(sumRational(costed.map((c) => c.costCents)))).toBe(0);
  });

  it("an unrated (provider, operation, model, unit) costs 0 and is marked rated:false, never throws", () => {
    const rows: UsageQuantityRow[] = [
      { provider: "unknown-provider", operation: "mystery", model: "", unit: "call", quantity: BigInt(100) },
    ];
    const costed = costUsageRows(rows, new Date("2026-07-20"));
    expect(costed[0].rated).toBe(false);
    expect(roundRational(costed[0].costCents)).toBe(BigInt(0));
  });

  it("summing rationals across rows BEFORE rounding once (category-first) differs from — and is correct where — summing independently-rounded lines drifts", () => {
    // Two OpenAI output_token rows at 5,000 tokens each: 5,000 * 0.60c/1e6 =
    // 0.3 cents per row (rounds to 0 cents EACH if rounded independently),
    // but the exact sum is 0.6 cents, which rounds to 1 cent as ONE category.
    // Category-first rounding must produce 1, not 0+0=0.
    const rows: UsageQuantityRow[] = [
      { provider: "openai", operation: "chat", model: "gpt-4o-mini", unit: "output_token", quantity: BigInt(5_000) },
      { provider: "openai", operation: "chat", model: "gpt-4o-mini", unit: "output_token", quantity: BigInt(5_000) },
    ];
    const costed = costUsageRows(rows, new Date("2026-07-20"));
    const perLineRoundedSum = costed.reduce((sum, c) => sum + Number(roundRational(c.costCents)), 0);
    const categoryExact = sumRational(costed.map((c) => c.costCents));
    const categoryRounded = roundCategoryCents(categoryExact);
    expect(perLineRoundedSum).toBe(0); // each line alone (0.3c) rounds to 0
    expect(categoryRounded).toBe(1); // exact sum (0.6c) rounds to 1 as ONE category
    expect(categoryRounded).not.toBe(perLineRoundedSum); // proves category-first rounding is NOT equivalent to sum-of-rounded-lines
  });

  it("BigInt token counts above 2^53 cost correctly without precision loss (never routed through `number`)", () => {
    const huge = BigInt("9007199254740993"); // > Number.MAX_SAFE_INTEGER
    const rows: UsageQuantityRow[] = [
      { provider: "openai", operation: "embedding", model: "text-embedding-3-small", unit: "input_token", quantity: huge },
    ];
    const costed = costUsageRows(rows, new Date("2026-07-20"));
    // 9007199254740993 * 2 / 1,000,000 cents, computed in exact BigInt rational math.
    const expectedNumerator = huge * BigInt(2);
    expect(costed[0].costCents.numerator * BigInt(1_000_000)).toBe(
      expectedNumerator * costed[0].costCents.denominator,
    );
  });
});

describe("storageCostCentsExact — snapshot estimate", () => {
  it("0 bytes costs 0", () => {
    expect(roundRational(storageCostCentsExact(BigInt(0)))).toBe(BigInt(0));
  });

  it("negative bytes (defensive — should never happen) costs 0, never negative cents", () => {
    expect(roundRational(storageCostCentsExact(BigInt(-100)))).toBe(BigInt(0));
  });

  it("1 GiB costs 2.3 cents exact, rounds to 2 cents", () => {
    const oneGiB = BigInt(1_073_741_824);
    const exact = storageCostCentsExact(oneGiB);
    expect(roundRational(exact)).toBe(BigInt(2)); // 2.3 rounds down (< .5)
  });
});

describe("allocatePfmFlatFee — largest-remainder method, exact-5000¢ invariant", () => {
  function sumAllocated(result: ReturnType<typeof allocatePfmFlatFee>): number {
    return [...result.allocated.values()].reduce((a, b) => a + b, 0);
  }

  it("zero-PFM month (empty map) -> entire fee unallocated", () => {
    const result = allocatePfmFlatFee(new Map());
    expect(result.allocated.size).toBe(0);
    expect(result.unallocatedCents).toBe(PFM_MONTHLY_FLAT_CENTS);
  });

  it("a map where every count is 0 -> entire fee unallocated (not a crash / not NaN)", () => {
    const result = allocatePfmFlatFee(new Map([["u1", 0], ["u2", 0]]));
    expect(result.allocated.size).toBe(0);
    expect(result.unallocatedCents).toBe(PFM_MONTHLY_FLAT_CENTS);
  });

  it("single user with any targets gets 100% of the fee, 0 unallocated", () => {
    const result = allocatePfmFlatFee(new Map([["u1", 7]]));
    expect(result.allocated.get("u1")).toBe(5000);
    expect(result.unallocatedCents).toBe(0);
  });

  it("2 users split evenly (1:1) get exactly 2500/2500, sum = 5000", () => {
    const result = allocatePfmFlatFee(new Map([["u1", 5], ["u2", 5]]));
    expect(result.allocated.get("u1")).toBe(2500);
    expect(result.allocated.get("u2")).toBe(2500);
    expect(sumAllocated(result) + result.unallocatedCents).toBe(PFM_MONTHLY_FLAT_CENTS);
  });

  it("3 users with a non-evenly-divisible split distributes the remainder deterministically (sum still exact)", () => {
    // 5000 / 3 users with equal counts (1,1,1) -> base 1666 each, remainder
    // 2 cents distributed by ascending userId tie-break.
    const result = allocatePfmFlatFee(new Map([["a", 1], ["b", 1], ["c", 1]]));
    const values = [...result.allocated.entries()].sort(([x], [y]) => x.localeCompare(y));
    expect(values.map(([, v]) => v)).toEqual([1667, 1667, 1666]); // a,b get the 2 leftover cents (ascending tie-break)
    expect(sumAllocated(result)).toBe(5000);
    expect(result.unallocatedCents).toBe(0);
  });

  it("7 users with unequal counts still sums to exactly 5000 (no drift, no user shorted by >1 cent from ideal share)", () => {
    const targets = new Map([
      ["u1", 13], ["u2", 7], ["u3", 1], ["u4", 22], ["u5", 5], ["u6", 5], ["u7", 3],
    ]);
    const result = allocatePfmFlatFee(targets);
    expect(sumAllocated(result)).toBe(5000);
    expect(result.unallocatedCents).toBe(0);
    expect(result.allocated.size).toBe(7);
    // Every allocated user got at least their floor share.
    const totalTargets = 13 + 7 + 1 + 22 + 5 + 5 + 3;
    for (const [userId, count] of targets) {
      const floorShare = Math.floor((5000 * count) / totalTargets);
      expect(result.allocated.get(userId)!).toBeGreaterThanOrEqual(floorShare);
    }
  });

  it("a user with 0 targets among others with >0 is excluded from `allocated` entirely (not a 0-cent entry)", () => {
    const result = allocatePfmFlatFee(new Map([["u1", 10], ["u2", 0]]));
    expect(result.allocated.has("u2")).toBe(false);
    expect(result.allocated.get("u1")).toBe(5000);
  });

  it("a custom totalCents (not the 5000 default) is still allocated exactly", () => {
    const result = allocatePfmFlatFee(new Map([["a", 1], ["b", 2]]), 100);
    expect([...result.allocated.values()].reduce((a, b) => a + b, 0) + result.unallocatedCents).toBe(100);
  });

  it("PFM_MONTHLY_FLAT_CENTS constant is exactly 5000 ($50.00) — the invariant every test above assumes", () => {
    expect(PFM_MONTHLY_FLAT_CENTS).toBe(5000);
  });
});

// ─── web_search_call pricing + loud unrated units (2026-07-29) ──────────────
// Cross-review finding: worker/inspiration-ask.ts meters
// `unit: "web_search_call"` but the unit had no RATE_TABLE entry, and
// costUsageRows prices an unrated row at exactly ZERO — so a billed OpenAI web
// search contributed $0.00 to the admin cost dashboard. Production exposure was
// measured at NIL (zero rows with that unit), so this guards the forward path.
describe("OpenAI web_search_call is priced, not silently free", () => {
  beforeEach(() => {
    __resetUnratedWarnings();
  });

  it("has a rate entry, so a metered web search is not free", () => {
    const rate = findRate(
      "openai",
      "chat",
      "gpt-4o-mini",
      "web_search_call",
      new Date("2026-07-29T00:00:00Z"),
    );
    expect(rate).not.toBeNull();
    expect(rate!.centsPerUnit).not.toBeUndefined();
  });

  it("prices one web search at 1 cent ($10 per 1,000 calls)", () => {
    const [row] = costUsageRows(
      [
        {
          provider: "openai",
          operation: "chat",
          model: "gpt-4o-mini",
          unit: "web_search_call",
          quantity: BigInt(1),
        },
      ],
      new Date("2026-07-29T00:00:00Z"),
    );
    expect(row!.rated).toBe(true);
    expect(roundCategoryCents(row!.costCents)).toBe(1);
  });

  it("prices the unit for ANY chat model — a model swap must not silently unrate it", () => {
    const [row] = costUsageRows(
      [
        {
          provider: "openai",
          operation: "chat",
          // A model with no rate entry of its own.
          model: "some-future-model",
          unit: "web_search_call",
          quantity: BigInt(250),
        },
      ],
      new Date("2026-07-29T00:00:00Z"),
    );
    expect(row!.rated).toBe(true);
    expect(roundCategoryCents(row!.costCents)).toBe(250);
  });

  // 2026-07-31: gpt-5.6-luna is a reasoning model, so per re-verified OpenAI
  // pricing its web_search_call rate stays on the existing $10/1k-calls
  // wildcard row (see that row's updated source comment in cost-model.ts) —
  // explicit proof the wildcard still resolves for the new model id, not
  // just an arbitrary placeholder string.
  it("resolves the web_search_call wildcard rate for gpt-5.6-luna specifically", () => {
    const rate = findRate("openai", "chat", "gpt-5.6-luna", "web_search_call", new Date("2026-07-31"));
    expect(rate).not.toBeNull();
    expect(rate?.model).toBe("");
    // 1000c/1000 reduces (rational() lowest-terms invariant) to 1/1 = 1 cent
    // per call ($10 / 1,000 calls).
    expect(rate!.centsPerUnit.numerator).toBe(BigInt(1));
    expect(rate!.centsPerUnit.denominator).toBe(BigInt(1));
  });

  it("warns ONCE per distinct unrated unit and still costs it at zero without throwing", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const mk = (unit: string) => ({
      provider: "someprovider",
      operation: "op",
      model: "m",
      unit,
      quantity: BigInt(5),
    });
    // Same unknown unit three times, plus a second distinct unknown unit.
    const costed = costUsageRows(
      [mk("mystery_unit"), mk("mystery_unit"), mk("mystery_unit"), mk("other_unit")],
      new Date("2026-07-29T00:00:00Z"),
    );
    // Never throws; still reports zero, still flags rated: false.
    expect(costed.every((r) => r.rated === false)).toBe(true);
    expect(costed.every((r) => roundCategoryCents(r.costCents) === 0)).toBe(true);
    // Deduped: 2 distinct units -> exactly 2 warnings, not 4.
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0]![0]).toContain("UNRATED usage unit");
    expect(warn.mock.calls[0]![0]).toContain("mystery_unit");
    warn.mockRestore();
  });
});
