/**
 * PRO KEEPS EVERYTHING IT HAS — THE RATCHET. (⬅️ INVERTED 2026-08-08.)
 *
 * ═══ WHAT THIS FILE USED TO ASSERT, AND WHY IT MOVED ═══════════════════════
 * It was titled "PRO AND MAX HAVE THE SAME FEATURE ACCESS", on this premise,
 * stated verbatim in its own header:
 *
 *   "every account currently on PRO or MAX sits on the SAME pre-V2 legacy plan
 *    at $49/mo (lib/pricing-legacy.ts). They pay the same, so they must get the
 *    same."
 *
 * That premise was TRUE and is now VOID FOR ANYONE WHO BUYS THE NEW PRICES.
 * The V2 ladder sells PRO at $149 and MAX at $349 (lib/pricing-display.ts), and
 * the owner has since modelled every usage volume and found the consequence:
 *
 *   *"MAX IS DOMINATED BY 'PRO PLUS TOP-UPS' AT EVERY LEVEL OF USAGE. There is
 *     no volume at which a rational creator picks MAX."*
 *
 * A tier whose whole advantage is credits — which the tier below can buy — is a
 * tier nobody should buy, and a ratchet that forbids ANY MAX-only entitlement
 * is what guarantees that stays true. So the owner directed the opposite for
 * MAX specifically: add value that is not purchasable à la carte, while *"NOT
 * taking anything away from LITE or PRO"*.
 *
 * ═══ WHAT SURVIVED, AND IT IS THE PART THAT MATTERED ═══════════════════════
 * The invariant this file really protected was never "PRO === MAX". It was:
 * **a capability PRO has must never become MAX-only.** Every widening the
 * original commit performed is still asserted below, by name. What is now
 * permitted is strictly ADDITIVE MAX-only entitlement, and only through the one
 * enumerable registry (lib/plan/max-benefits.ts) whose own guard
 * (lib/plan/__tests__/max-benefits.test.ts) proves each entry is server-enforced,
 * not credit-purchasable, and took nothing from a lower tier.
 *
 * INVERTED, NOT DELETED. Section 1's file scan is the piece that changed: it
 * went from "zero call sites anywhere" to "call sites only in the registry",
 * which is a strictly smaller allowance than deleting the scan.
 *
 * Three gates were MAX-only and are now PRO-or-above:
 *   · the Inspiration Ask research agent  — app/api/inspiration/ask(/[id])
 *   · AI Video Feedback                   — lib/sapient/access.ts
 *   · Discord/Slack auto-feedback         — the setup route AND the send path
 *
 * Unit tests on each of those live beside them and pin the behaviour. What they
 * structurally CANNOT pin is the thing that actually regresses: a FOURTH gate
 * appearing somewhere else. So this file walks the tree.
 *
 * ═══ WHAT "SAME FEATURES" DOES *NOT* MEAN ══════════════════════════════════
 * It is not "same quota". PRO gets 100 credits/month and MAX 500
 * (lib/credits/plans.ts); PLAN_LIMITS still gives them different campaign,
 * post and view-refresh caps. Those are volume, they are the owner's stated
 * differentiator, and equalising them silently would be a real money change.
 * This guard deliberately asserts NOTHING about them — see the explicit
 * "still differ on purpose" block at the bottom, which pins that they are
 * still different so a later pass cannot flatten them by accident either.
 *
 * ═══ THE OTHER DIRECTION IS THE DANGEROUS ONE ══════════════════════════════
 * Every change here WIDENS access. The failure mode is not "PRO still can't do
 * X", which a customer reports in an hour; it is a gate that goes from "MAX
 * only" to "everyone" and hands a FREE or LITE account a paid feature silently.
 * So every parity assertion below is paired with a refusal assertion naming
 * FREE and LITE.
 *
 * LITE especially: it is a PAID tier, so "paid ⇒ allowed" reasoning admits it,
 * and it is outside the credit system entirely (spec Q8 — it must never see a
 * credit check or an insufficient-credits block). It is not in PRO_TIER_PLANS
 * and must stay out.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import {
  PRO_TIER_PLANS,
  MAX_TIER_PLANS,
  isProTierPlan,
  isMaxTierPlan,
} from "@/lib/plan-entitlement";
import { PLAN_FEATURES, PLAN_LIMITS } from "@/lib/plan-features";
import { PLAN_LANDING_INCLUDED } from "@/lib/pricing-display";
import { MONTHLY_CREDIT_ALLOTMENT, isCreditMeteredPlan } from "@/lib/credits/plans";
import { INCLUDED_BOOSTED_CAMPAIGNS } from "@/lib/plan/boosted-campaigns";
import { MAX_ONLY_BENEFITS } from "@/lib/plan/max-benefits";
import { isEditRequestEligiblePlan } from "@/lib/editor/requests";
import { isExternalHandoffPlan } from "@/lib/plan/publish-routing";
import { PLAN_TIERS } from "@/lib/plan-tiers";

const REPO_ROOT = path.resolve(__dirname, "../..");

// ═══════════════════════════════════════════════════════════════════════════
// The derived file set. Everything below scans THIS, never a hand-written list.
// ═══════════════════════════════════════════════════════════════════════════

const SCAN_ROOTS = ["app", "lib", "components", "hooks", "worker"] as const;
const SKIP_DIRS = new Set(["node_modules", ".next", "__tests__", "_generated"]);

function listSourceFiles(absDir: string): string[] {
  const out: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(absDir);
  } catch {
    return out; // an optional root (e.g. hooks/) may not exist
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = path.join(absDir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...listSourceFiles(full));
      continue;
    }
    if (!/\.(ts|tsx)$/.test(entry)) continue;
    if (/\.test\.(ts|tsx)$/.test(entry)) continue;
    if (/\.d\.ts$/.test(entry)) continue;
    out.push(full);
  }
  return out;
}

/**
 * STRIP COMMENTS BEFORE MATCHING.
 *
 * Non-negotiable here: the whole point of the change was to leave a paper
 * trail, so `isMaxTierPlan`, `requireMaxUser` and "Max-only" appear in a dozen
 * docblocks EXPLAINING that they must not be used. A raw substring scan would
 * flag every one of those explanations and nothing else — the guard would fire
 * on the documentation and stay silent on the code. Comments have outranked
 * real code in this repo's scans more than once.
 */
function codeOnly(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const SOURCE_FILES = SCAN_ROOTS.flatMap((root) =>
  listSourceFiles(path.join(REPO_ROOT, root)),
);

function rel(full: string): string {
  return path.relative(REPO_ROOT, full).split(path.sep).join("/");
}

const CODE_BY_FILE = new Map<string, string>(
  SOURCE_FILES.map((full) => [rel(full), codeOnly(readFileSync(full, "utf8"))]),
);

// ═══════════════════════════════════════════════════════════════════════════

describe("the walker itself is not silently empty", () => {
  it("found a realistic number of source files across every root", () => {
    // Anti-vacuity. A guard that scans zero files passes every assertion below
    // and protects nothing — which is the exact failure mode this repo calls
    // "a guard that cannot fail is worse than no guard".
    expect(SOURCE_FILES.length).toBeGreaterThan(800);
    for (const root of ["app", "lib", "components"] as const) {
      const inRoot = [...CODE_BY_FILE.keys()].filter((f) =>
        f.startsWith(`${root}/`),
      );
      expect(inRoot.length, `no files scanned under ${root}/`).toBeGreaterThan(50);
    }
  });

  it("comment stripping actually removes a known docblock mention", () => {
    // Proves `codeOnly` works on real input rather than trivially. lib/plan.ts
    // documents `requireMaxUser` as a tombstone in prose AND defines it in
    // code, so the stripped text must still contain the definition while the
    // raw text contains strictly more mentions.
    const raw = readFileSync(path.join(REPO_ROOT, "lib/plan.ts"), "utf8");
    const stripped = CODE_BY_FILE.get("lib/plan.ts")!;
    const count = (s: string) => s.split("requireMaxUser").length - 1;
    expect(count(raw)).toBeGreaterThan(count(stripped));
    expect(stripped).toContain("export async function requireMaxUser");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 1. NO SOURCE FILE MAY GATE A FEATURE ON "MAX ONLY".
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The four MAX-only access primitives. Their DEFINITION and RE-EXPORT sites are
 * allowed (they are still tier-membership helpers — see the docblock on
 * `MAX_TIER_PLANS`); a CALL from anywhere else is a feature gate by definition,
 * because there is nothing else in this codebase to use them for.
 */
const MAX_ONLY_PRIMITIVES = [
  "isMaxTierPlan",
  "MAX_TIER_PLANS",
  "requireMaxUser",
  "redirectIfNotMax",
] as const;

/** The two modules that legitimately define or re-export them. */
const PRIMITIVE_HOME_FILES = new Set(["lib/plan-entitlement.ts", "lib/plan.ts"]);

/**
 * ⬅️ NEW 2026-08-08 — THE ONE MODULE ALLOWED TO *CALL* THEM.
 *
 * `lib/plan/max-benefits.ts` is the registry of MAX's non-metered, non-
 * purchasable entitlements. It wraps `isMaxTierPlan` in a single named
 * predicate (`hasMaxOnlyBenefits`) precisely so every MAX-only decision in the
 * tree routes through ONE call site that this scan can enumerate, instead of
 * `isMaxTierPlan` reappearing in fifteen routes where nothing could audit it.
 *
 * ⚠️ THIS SET IS THE ALLOWANCE. Adding a second entry means a MAX-only gate
 * that bypasses the registry — and therefore bypasses the registry's guard,
 * which is what proves a MAX-only entitlement is enforced, unpurchasable, and
 * took nothing from LITE or PRO. Route the new gate through
 * `hasMaxOnlyBenefits` instead of widening this.
 */
const MAX_ONLY_GATE_FILES = new Set(["lib/plan/max-benefits.ts"]);

describe("MAX-only predicates are called from the registry and NOWHERE else", () => {
  it.each(MAX_ONLY_PRIMITIVES)(
    "`%s` has no call site outside its defining module or the registry",
    (name) => {
      const offenders = [...CODE_BY_FILE.entries()]
        .filter(([file]) => !PRIMITIVE_HOME_FILES.has(file))
        .filter(([file]) => !MAX_ONLY_GATE_FILES.has(file))
        .filter(([, code]) => new RegExp(`\\b${name}\\b`).test(code))
        .map(([file]) => file)
        .sort();

      // If you are here because you ADDED a Max-only feature: it belongs in
      // lib/plan/max-benefits.ts, behind `hasMaxOnlyBenefits`, with a registry
      // entry naming its enforcement point and its marginal cost. Do not widen
      // MAX_ONLY_GATE_FILES, and do not delete this guard.
      expect(offenders).toEqual([]);
    },
  );

  it("the registry REALLY calls one — the allowance is not dead weight", () => {
    // Anti-vacuity for the exemption itself. If max-benefits.ts stopped using
    // the primitive, the allowance above would silently permit any future file
    // that got added to the set for the wrong reason.
    const registry = CODE_BY_FILE.get("lib/plan/max-benefits.ts");
    expect(registry, "the registry was not scanned").toBeDefined();
    expect(registry).toMatch(/\bisMaxTierPlan\b/);
    expect(registry).toContain("export function hasMaxOnlyBenefits");
  });

  it("the three widened gates route through a USER-level entitlement predicate", () => {
    // Positive half — without this, deleting the gates entirely would pass the
    // negative assertions above. Each file must still HAVE a gate.
    //
    // ⚠️ UPDATED 2026-08-14 — the literal call changed from `isProTierPlan(plan)`
    // to a USER-level predicate, and that is a STRENGTHENING, not a gate
    // removal: the owner ruled the trial is "5 videos with auto-posting,
    // auto-warmup and auto-editing", not the feature set these three gates
    // protect, so the user-level predicate additionally excludes a trial-funded
    // MAX that a plan-name check alone would have admitted.
    //
    // ⚠️ UPDATED AGAIN 2026-08-15 — the predicate is now
    // `isSoftwareFeatureEligible`, because all three gates WIDENED TO LITE
    // (owner: "give LITE everything except boosted"). What this test pins is
    // unchanged in substance: each file still calls a predicate that takes the
    // USER, so the trial-funded exclusion survives. Asserting the plain
    // `isSoftwareFeaturePlan(` name here would NOT be equivalent — that one
    // takes a resolved plan and would re-admit the trial.
    const sapient = CODE_BY_FILE.get("lib/sapient/access.ts")!;
    expect(sapient).toContain("isSoftwareFeatureEligible(");

    const feedbackSend = CODE_BY_FILE.get("lib/messaging/feedback.ts")!;
    expect(feedbackSend).toContain("isSoftwareFeatureEligible(");

    const feedbackSetup = CODE_BY_FILE.get(
      "app/api/brand/messaging/[platform]/feedback-channel/route.ts",
    )!;
    expect(feedbackSetup).toContain("isSoftwareFeatureEligible(");
  });

  it("both Ask routes call the RESEARCH-AGENT guard, and neither resurrects requireMaxUser", () => {
    // Their own suites MOCK the gate, so only a source-level check can pin
    // WHICH gate the route reaches for.
    //
    // ⚠️ 2026-08-31 — `requireResearchAgentUser()`, was
    // `requireSoftwareFeatureUser()` (which was `requireProUser()` before
    // that). Owner, verbatim: *"Allow the new pro plan to have the inspiration
    // page but don't allow them to have the ripple agent"*. So the agent is
    // MAX / ADMIN / trial, while every OTHER /api/inspiration/* route stays on
    // the software guard — the corpus is not what narrowed.
    //
    // ⛔ `requireMaxUser` is STILL asserted absent, and that is the assertion
    // that has never been allowed to regress. A new MAX-only rule gets its own
    // named guard over its own named set (`RESEARCH_AGENT_PLANS`); it does not
    // revive a tombstone because the two happen to hold the same two strings.
    for (const file of [
      "app/api/inspiration/ask/route.ts",
      "app/api/inspiration/ask/[id]/route.ts",
    ]) {
      const code = CODE_BY_FILE.get(file);
      expect(code, `${file} not scanned`).toBeDefined();
      expect(code).toContain("requireResearchAgentUser()");
      expect(code).not.toContain("requireMaxUser");
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. THE CLIENT TWINS AGREE WITH THEIR SERVERS.
// ═══════════════════════════════════════════════════════════════════════════

describe("no client control is gated on isMax while its server is Pro-gated", () => {
  it("the Inspiration page does not read isMax at all", () => {
    const page = CODE_BY_FILE.get(
      "components/inspiration/InspirationCreatorsPage.tsx",
    )!;
    // The Ask console is the whole reason `isMax` was ever read here. Its
    // server twin is requireSoftwareFeatureUser now; reading isMax again would restore the
    // "enabled button that 403s" class of bug from the opposite direction.
    expect(page).not.toMatch(/\bisMax\b/);
    expect(page).not.toContain("ResearchAgentMaxGate");
    // …and it must still render the real console (precondition: this test
    // cannot pass by the page having lost its Ask panel).
    //
    // Matched on the OPENING TAG, not the exact zero-prop spelling
    // `<AskPanel />`. The panel gained an `access` prop on 2026-08-16 (the
    // Ripple agent's tier), and the literal match failed on a change that is
    // exactly what this guard wants: an entitlement the SERVER computed
    // (`proFeaturesAvailable` / `softwareFeaturesAvailable`, from the same
    // /api/user/plan payload this page already fetches) handed down, rather
    // than re-derived on the client. What must never regress is that the
    // console is rendered UNCONDITIONALLY here, and the `isMax` /
    // `ResearchAgentMaxGate` assertions above are what enforce that.
    expect(page).toMatch(/<AskPanel[\s/>]/);
  });

  it("no component gates rendering on a plan literal of MAX alone", () => {
    // A `plan === "MAX"` that is not ALSO accepting "PRO" on the same
    // expression is a UI-side Max-only gate — the client half of exactly what
    // section 1 forbids on the server.
    const offenders: string[] = [];
    for (const [file, code] of CODE_BY_FILE) {
      if (!file.startsWith("components/")) continue;
      for (const line of code.split("\n")) {
        if (!/===\s*"MAX"/.test(line)) continue;
        // Allowed when the surrounding expression also admits PRO (a
        // tier-badge / billing-portal style check), which is parity, not a gate.
        const window = code.split("\n");
        const idx = window.indexOf(line);
        const context = window.slice(Math.max(0, idx - 3), idx + 4).join("\n");
        if (/===\s*"PRO"/.test(context)) continue;
        offenders.push(`${file}: ${line.trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. THE PREDICATES THEMSELVES ANSWER IDENTICALLY FOR PRO AND MAX.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Every FEATURE-ACCESS predicate in the codebase, as a callable. Listed rather
 * than reflected because they live in five modules with different signatures —
 * but each entry is the REAL exported function, so a policy change inside any
 * of them fails here rather than needing this list to be updated.
 */
const FEATURE_PREDICATES: ReadonlyArray<
  readonly [name: string, fn: (plan: (typeof PLAN_TIERS)[number]) => boolean]
> = [
  ["isProTierPlan (Pro-gated routes, Drive import, VA invites)", isProTierPlan],
  ["isEditRequestEligiblePlan (AUTO EDITING)", isEditRequestEligiblePlan],
  ["isExternalHandoffPlan (AUTO POSTING / Sheet handoff)", isExternalHandoffPlan],
  ["isCreditMeteredPlan (credit system membership)", isCreditMeteredPlan],
];

describe("every feature predicate answers the same for PRO and MAX", () => {
  it.each(FEATURE_PREDICATES)("%s", (_name, fn) => {
    expect(fn("PRO")).toBe(fn("MAX"));
  });

  it("PRO_TIER_PLANS contains both PRO and MAX", () => {
    expect(PRO_TIER_PLANS).toContain("PRO");
    expect(PRO_TIER_PLANS).toContain("MAX");
  });

  it("MAX_TIER_PLANS still means MAX-or-better (it is a membership set, not a gate)", () => {
    // Pinned so the "retire it" instinct doesn't quietly redefine the set to
    // include PRO — which would make every future reader of `isMaxTierPlan`
    // wrong about what it answers.
    expect([...MAX_TIER_PLANS].sort()).toEqual(["ADMIN", "MAX"]);
    expect(isMaxTierPlan("PRO")).toBe(false);
    expect(isMaxTierPlan("MAX")).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. THE WIDENING GAVE FREE AND LITE NOTHING.
// ═══════════════════════════════════════════════════════════════════════════

describe("FREE and LITE gained nothing", () => {
  it.each(FEATURE_PREDICATES)("%s refuses FREE and LITE", (_name, fn) => {
    expect(fn("FREE")).toBe(false);
    expect(fn("LITE")).toBe(false);
  });

  it("LITE is not in PRO_TIER_PLANS or MAX_TIER_PLANS", () => {
    expect(PRO_TIER_PLANS).not.toContain("LITE");
    expect(MAX_TIER_PLANS).not.toContain("LITE");
  });

  it("LITE is still OUTSIDE the credit system, not a zero balance", () => {
    // Spec Q8. A LITE user must never reach a credit check. Asking for its
    // allotment must be a type error, which shows up at runtime as the key
    // simply not existing — never as 0.
    expect(isCreditMeteredPlan("LITE")).toBe(false);
    expect(Object.keys(MONTHLY_CREDIT_ALLOTMENT).sort()).toEqual(["MAX", "PRO"]);
  });

  it("LITE still auto-publishes via Post-for-Me rather than handing off", () => {
    // Spec Q4, verbatim: "for lite it uses postforme still". The auto-posting
    // parity work touched PRO/MAX only.
    expect(isExternalHandoffPlan("LITE")).toBe(false);
    expect(isExternalHandoffPlan("PRO")).toBe(true);
    expect(isExternalHandoffPlan("MAX")).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 5. THE MARKETED COPY MATCHES THE GATES.
// ═══════════════════════════════════════════════════════════════════════════

describe("the pricing table does not advertise a difference that no longer exists", () => {
  /**
   * Only BOOLEAN rows. A string row is a quota ("10 / day"), and quotas still
   * differ on purpose — see section 6.
   */
  /**
   * ⚠️ ONE ROW IS EXEMPT SINCE 2026-08-31, BY NAME AND BY OWNER DIRECTION.
   * *"Allow the new pro plan to have the inspiration page but don't allow them
   * to have the ripple agent"*. The Research agent is now the single feature
   * where PRO and MAX legitimately differ, and it is pinned SEPARATELY (see
   * "the research agent is marketed as MAX-only" below) rather than exempted
   * silently — an exemption with no replacement assertion is how a table stops
   * being checked. The list is a literal, so a SECOND divergence still fails
   * here and needs its own owner ruling.
   */
  const PRO_MAX_DIVERGENT_ROWS: readonly string[] = ["Research agent"];
  const booleanRows = PLAN_FEATURES.filter(
    (row) =>
      typeof row.pro === "boolean" &&
      typeof row.max === "boolean" &&
      !PRO_MAX_DIVERGENT_ROWS.includes(row.name),
  );

  it("has boolean feature rows to check (precondition)", () => {
    expect(booleanRows.length).toBeGreaterThan(3);
  });

  it.each(booleanRows.map((r) => [r.name, r] as const))(
    "%s is claimed identically for pro and max",
    (_name, row) => {
      expect(row.pro).toBe(row.max);
    },
  );

  it("every MAX-only row is REGISTERED, and none of them took a row off PRO", () => {
    // ⚠️ INVERTED TWICE. Originally: "the portfolio waiver is still MAX-only".
    // Then (2026-08-08, morning): "there is NO MAX-only row left" — the owner
    // had removed the $50 portfolio charge and every row was flat.
    //
    // Now MAX-only rows are permitted again, because the ladder that made PRO
    // and MAX cost the same is gone (see this file's header). What replaces the
    // blanket ban is the checkable rule that survives: a MAX-only row must
    // correspond to a registry entry in lib/plan/max-benefits.ts that names its
    // enforcement point.
    //
    // ⚠️ THE "MUST BE AN ADDITION" HALF IS RETIRED (2026-08-31). It read: a
    // MAX-only row must be an ADDITION, `lite`/`pro` false because the
    // capability never existed for them, and a row that gives MAX something
    // PRO used to have is forbidden. The owner then took one: *"Allow the new
    // pro plan to have the inspiration page but don't allow them to have the
    // ripple agent"*. The Research agent row is exactly the forbidden shape,
    // by direction. What is NOT retired is the registry requirement below —
    // a MAX-only claim still needs a server-side enforcement point recorded
    // beside it, and that is what makes this a downgrade we can point at
    // rather than one that quietly happened.
    const maxOnlyRows = PLAN_FEATURES.filter(
      (r) => r.max !== false && r.pro === false && r.lite === false,
    );
    // Precondition: the class is non-empty, or this guard proves nothing.
    expect(maxOnlyRows.length).toBeGreaterThan(0);
    const registeredLabels = MAX_ONLY_BENEFITS.map((b) => b.label.toLowerCase());
    for (const row of maxOnlyRows) {
      // The row's subject must appear in the registry — matched on the leading
      // noun phrase so the marketing wording may differ from the registry's.
      const subject = row.name.split(/[—(]/)[0].trim().toLowerCase();
      expect(
        registeredLabels.some((label) => label.includes(subject.split(" ")[0])),
        `MAX-only row "${row.name}" has no entry in lib/plan/max-benefits.ts`,
      ).toBe(true);
    }
  });

  it("the portfolio row is still free on every tier — the waiver stayed dead", () => {
    // Kept from the previous inversion, unchanged in substance: pinned BY NAME
    // so "flatten the table" cannot swallow the row silently, and still asserts
    // the string/boolean shape — so re-introducing a price string here fails.
    const portfolio = PLAN_FEATURES.find(
      (r) => r.name === "Creator portfolio website",
    );
    expect(portfolio).toBeDefined();
    expect(portfolio!.lite).toBe(true);
    expect(portfolio!.pro).toBe(true);
    expect(portfolio!.max).toBe(true);
    for (const tier of ["lite", "pro", "max"] as const) {
      expect(
        typeof portfolio![tier],
        `${tier} must not carry a price string`,
      ).toBe("boolean");
    }

    // And nothing else is MAX-only either: no boolean row differs, and no
    // string row quotes a one-off price (quota strings like "10 / day" are
    // fine and are what the numeric rows legitimately are).
    const stringRows = PLAN_FEATURES.filter(
      (r) => typeof r.pro === "string" || typeof r.max === "string",
    );
    for (const row of stringRows) {
      for (const value of [row.lite, row.pro, row.max]) {
        if (typeof value !== "string") continue;
        expect(value, `${row.name} must not advertise a price`).not.toMatch(
          /\$\s*\d/,
        );
        expect(value, `${row.name} must not sell a one-off`).not.toMatch(
          /one[-\s]?time/i,
        );
      }
    }
  });

  it("⬅️ INVERTED — MAX may list EXTRA bullets, but every PRO bullet is still on the MAX card", () => {
    // WAS: `expect(features(pro)).toEqual(features(max))` — the two cards had
    // to be bullet-identical apart from numbers, on the same "same price, same
    // access" premise this file's header retires.
    //
    // Equality is the wrong shape now: MAX carries non-metered entitlements PRO
    // does not (lib/plan/max-benefits.ts), so an equal-sets assertion would
    // forbid ever SAYING so on the card. What must never happen is the other
    // direction — a bullet leaving the PRO card to become a MAX exclusive. So
    // this is now a SUPERSET assertion, which fails on exactly that.
    const features = (bullets: readonly string[]) =>
      bullets.filter((b) => !/^\d/.test(b)).sort();
    const proFeatures = features(PLAN_LANDING_INCLUDED.pro);
    const maxFeatures = features(PLAN_LANDING_INCLUDED.max);
    expect(proFeatures.length).toBeGreaterThan(0);
    for (const bullet of proFeatures) {
      expect(
        maxFeatures,
        `"${bullet}" is on the Pro card but not the Max card`,
      ).toContain(bullet);
    }
    // …and LITE is untouched by any of it: it must not have LOST a bullet
    // either, so its Pro-gated exclusions stay exactly the documented four.
    expect(PLAN_LANDING_INCLUDED.lite.length).toBeGreaterThanOrEqual(4);
  });

  // ── INVERTED 2026-08-31 ─────────────────────────────────────────────────
  // WAS "no marketed surface still calls the research agent Max-only", which
  // asserted `PLAN_LANDING_INCLUDED.pro` contains "AI research agent" and that
  // the comparison row is `pro: true`. That test WAS the ratchet holding the
  // 2026-08 "Pro and Max get the same features" ruling in place.
  //
  // Owner, 2026-08-31, verbatim: *"Allow the new pro plan to have the
  // inspiration page but don't allow them to have the ripple agent"*, and for
  // what PRO gets instead: *"they should just do it on the support page and
  // also have the help or help support bot in the corner"*.
  //
  // So the research agent is the one place PRO and MAX now differ, and this is
  // the assertion that keeps the COPY honest about it in both directions.
  it("the research agent is marketed as MAX-only, and PRO's card no longer claims it", () => {
    const proClaims = PLAN_LANDING_INCLUDED.pro.join(" | ").toLowerCase();
    const maxClaims = PLAN_LANDING_INCLUDED.max.join(" | ").toLowerCase();
    expect(proClaims).not.toContain("research agent");
    expect(maxClaims).toContain("research agent");

    const researchRow = PLAN_FEATURES.find((r) => r.name === "Research agent");
    expect(researchRow).toBeDefined();
    expect(researchRow!.lite).toBe(false);
    expect(researchRow!.pro).toBe(false);
    expect(researchRow!.max).toBe(true);
  });

  it("but PRO keeps the inspiration LIBRARY — the corpus is not what the AGENT ruling narrowed", () => {
    // The failure this guards against is over-correcting ruling 2 ("don't allow
    // them to have the ripple agent") into "Pro loses inspiration". The owner
    // said the opposite in the same sentence — *"allow the new pro plan to have
    // the inspiration page"* — and that half is untouched.
    //
    // ⬅️ LITE LEFT THIS ASSERTION ON 2026-09-03, BY A DIFFERENT RULING. Owner,
    // verbatim: *"limit the inspiration page to pro and max plan no lite,
    // adjust the pricing cards throughout the interface to reflect this"*. That
    // is a separate, later decision about a separate tier; it does not touch
    // ruling 2, and PRO's row is what proves the two were not conflated.
    // LITE's `false` is pinned in lib/__tests__/pricing-v2-tiers.test.ts, so
    // nothing here is merely dropped.
    const inspiration = PLAN_FEATURES.find(
      (r) => r.name === "Video inspiration scraper",
    );
    expect(inspiration, "Video inspiration scraper").toBeDefined();
    expect(inspiration!.pro, "PRO keeps the library").toBe(true);
    expect(inspiration!.max, "MAX keeps the library").toBe(true);

    // Drive batch import is untouched by BOTH rulings and still runs the full
    // ladder — the control that shows how narrow each ruling was.
    const drive = PLAN_FEATURES.find(
      (r) => r.name === "Google Drive batch auto-import",
    );
    expect(drive, "Google Drive batch auto-import").toBeDefined();
    expect(drive!.lite).toBe(true);
    expect(drive!.pro).toBe(true);
    expect(drive!.max).toBe(true);

    // ⬅️ WAS `expect(liteClaims).toContain("inspiration")`. Inverted, not
    // deleted: the LITE card must now NOT claim the library, and a revert that
    // puts the bullet back is the same class of "card and gate disagree" bug
    // this line has always caught.
    const liteClaims = PLAN_LANDING_INCLUDED.lite.join(" | ").toLowerCase();
    expect(liteClaims).not.toContain("inspiration");
    // PRO's card still says it out loud — the positive half of ruling 2.
    expect(
      PLAN_LANDING_INCLUDED.pro.join(" | ").toLowerCase(),
    ).toContain("inspiration");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 6. WHAT STILL DIFFERS, AND MUST KEEP DIFFERING UNTIL AN OWNER SAYS OTHERWISE.
// ═══════════════════════════════════════════════════════════════════════════

describe("VOLUME still differs — equalising it is a money change, not a parity fix", () => {
  it("⬅️ INVERTED 2026-08-08 — the monthly credit allotment is PRO 90 / MAX 190", () => {
    // ═══ WHAT THIS RATCHET PINNED, AND WHY IT MOVED ════════════════════════
    // It pinned spec Q7's "lite is 0, pro 100, max 500" (2026-07-30) with the
    // note "handing every PRO account 5x its credits is real money and was NOT
    // what 'same features' asked for. Flagged to the owner rather than acted
    // on." That reasoning was right and is UNCHANGED: this is still a money
    // number that only the owner may move.
    //
    // He moved it. 2026-08-08, alongside *"im willing to increase price to 149
    // and 349"*, the allotments were RE-DERIVED from real costs rather than
    // chosen — sized so that a customer spending every credit on editing (the
    // most expensive credit, $0.875) still leaves a ~30% floor after the
    // bundled boosted campaigns:
    //     PRO  $149 − $25 −  90 × $0.875 = $45  (30% floor, ~46% realistic)
    //     MAX  $349 − $75 − 190 × $0.875 = $108 (31% floor, ~45% realistic)
    //
    // INVERTED, NOT DELETED: the ratchet's job — make an allotment change
    // impossible to land silently — is exactly as necessary at 90/190.
    expect(MONTHLY_CREDIT_ALLOTMENT.PRO).toBe(90);
    expect(MONTHLY_CREDIT_ALLOTMENT.MAX).toBe(190);
    expect(MONTHLY_CREDIT_ALLOTMENT.PRO).not.toBe(MONTHLY_CREDIT_ALLOTMENT.MAX);
  });

  it("⬅️ INVERTED — MAX still out-volumes PRO, but on FEWER axes than it used to", () => {
    // ⬅️ `campaigns` IS BACK ON THIS LIST (2026-09-02). It left on 2026-08-08
    // when both tiers went `Infinity` and was pinned as EQUAL instead of
    // dropped, precisely so "nothing would notice a tier silently regaining a
    // cap" — and one did. The owner capped PRO at 5 (*"limit the pro UGC deals
    // to Just Five total, boosted or normal"*) and left MAX unlimited, so this
    // is a real MAX-over-PRO volume axis again.
    expect(PLAN_LIMITS.pro.campaigns).toBe(5);
    expect(PLAN_LIMITS.max.campaigns).toBe(Infinity);
    expect(PLAN_LIMITS.max.campaigns).toBeGreaterThan(PLAN_LIMITS.pro.campaigns);
    // The axes that DO still separate the tiers.
    expect(PLAN_LIMITS.max.postsPerDay).toBeGreaterThan(PLAN_LIMITS.pro.postsPerDay);
    expect(PLAN_LIMITS.max.refreshesPerDay).toBeGreaterThan(
      PLAN_LIMITS.pro.refreshesPerDay,
    );
    // …and the NEW one, which is where campaign volume actually went: MAX
    // bundles 3 partner-run campaigns to PRO's 1.
    expect(INCLUDED_BOOSTED_CAMPAIGNS.MAX).toBeGreaterThan(
      INCLUDED_BOOSTED_CAMPAIGNS.PRO,
    );
  });
});
