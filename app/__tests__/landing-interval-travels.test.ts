/**
 * THE MONTHLY/YEARLY CHOICE HAS TO SURVIVE THREE HOPS, AND IT DID NOT.
 *
 * ═══ THE DEFECT ═══════════════════════════════════════════════════════════
 * The landing page's result chapter puts a Monthly/Yearly toggle over the
 * three plan cards (owner, 2026-09-04: *"Also I don't see the yearly toggle to
 * get to the yearly prices."*). Past the first click the answer was thrown
 * away, three times over:
 *
 *   1. `app/LandingClient.tsx`   every card linked to `/register?plan=<tier>`
 *   2. `app/register/page.tsx`   forwarded only the tier, to `/pricing?plan=`
 *   3. `app/pricing/page.tsx`    opened on a hard `useState<Interval>("yearly")`
 *                                and never read a param at all
 *
 * So somebody who deliberately switched to Monthly, picked a plan and signed
 * up arrived on a yearly checkout card, with nothing on screen saying their
 * answer had been dropped. Each hop looked correct in isolation, which is why
 * this is a SOURCE test across all three rather than a component test on one.
 *
 * ═══ WHY SOURCE ASSERTIONS ════════════════════════════════════════════════
 * Rendering `/pricing` here would mean standing up `next/navigation`,
 * `useSession` and a checkout mock to prove one `useState` initialiser, and
 * the interesting failure is not "does the state read the param" (that is
 * `lib/pricing/__tests__/interval.test.ts`, on the pure parser) but "is the
 * param still there when it arrives". That is a property of three files'
 * source, and it is what this asserts. ⛔ NO STRIPE SESSION IS CREATED, here
 * or anywhere near this test: the whole chain under test stops at
 * registration, and `/pricing`'s checkout POST is not touched.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parseBillingInterval } from "@/lib/pricing/interval";
import { stripComments } from "@/__tests__/design/strip-comments";

/**
 * ⚠️ COMMENT-STRIPPED, and it has to be. Every file under test DOCUMENTS the
 * shape it replaced ("it was a bare `useState<Interval>(\"yearly\")`"), so a
 * `not.toContain` on the raw source fails on the explanation rather than on
 * the code. Same reasoning as `__tests__/radius-vocabulary-guard.test.ts`.
 */
const read = (rel: string) =>
  stripComments(readFileSync(join(process.cwd(), rel), "utf8"));

const LANDING = read("app/LandingClient.tsx");
const REGISTER = read("app/register/page.tsx");
const PRICING = read("app/pricing/page.tsx");

describe("hop 1 — the landing card carries the toggle's answer", () => {
  it("every card's href is the ONE template, and it names the interval", () => {
    /*
     * ⚠️ THE RULE THAT ALREADY EXISTED IS NOT WEAKENED: every card links to
     * the SAME shape, built from the mapped card key, so a fourth tier cannot
     * silently go bare — and it is still `/register`, never a checkout.
     * `landing-pricing-lite-tier.test.ts` pins that half. What is added is the
     * interval the visitor chose on this very screen.
     */
    expect(LANDING).toContain(
      'href={`/register?plan=${card.key}&interval=${yearly ? "yearly" : "monthly"}`}',
    );
    // ⛔ AND NO CARD IS LEFT ON THE OLD BARE SHAPE.
    expect(LANDING).not.toContain("href={`/register?plan=${card.key}`}");
  });

  it("the interval it writes is the toggle's own state, not a second source", () => {
    // `yearly` is the state the Toggle drives and `readInterval` restores.
    expect(LANDING).toContain("const [yearly, setYearly] = useState(false);");
    expect(LANDING).toContain('writeInterval(next ? "yearly" : "monthly");');
  });
});

describe("hop 2 — /register forwards BOTH answers on to /pricing", () => {
  it("builds the /pricing URL in one place, and both call sites use it", () => {
    /*
     * ⚠️ ONE BUILDER. The tier reached `/pricing` from two places — the email
     * path after verification, and the Google button's `callbackUrl` — and a
     * fix applied to one of them is the same bug with better odds.
     */
    expect(REGISTER).toContain(
      "const pricingHref = (tier: string) =>\n    `/pricing?plan=${tier}${forwardedInterval}`;",
    );
    expect(REGISTER).toContain("pricingHref(selectedTier)");
    expect(REGISTER).toContain("pricingHref(requestedTier)");
    // ⛔ NEITHER CALL SITE STILL BUILDS ITS OWN.
    expect(REGISTER).not.toContain("`/pricing?plan=${selectedTier}`");
    expect(REGISTER).not.toContain("`/pricing?plan=${requestedTier}`");
  });

  it("validates the param rather than passing it through", () => {
    // A query param is never trusted here — the same rule `requestedTier`
    // already follows two lines above it.
    expect(REGISTER).toContain('searchParams?.get("interval")');
    expect(REGISTER).toContain("parseBillingInterval");
    // Junk forwards NOTHING, so `/pricing` keeps its own default.
    expect(REGISTER).toContain("BILLING_INTERVALS");
    expect(parseBillingInterval("annual", "yearly")).toBe("yearly");
  });
});

describe("hop 3 — /pricing opens on the interval it was handed", () => {
  it("reads the param into the INITIAL state, not into an effect", () => {
    /*
     * ⚠️ A LAZY INITIALISER. The param is on hand at the first render, so this
     * paints the right card once; an effect would show yearly and then flip it
     * under the reader.
     */
    expect(PRICING).toContain(
      "useState<Interval>(() =>\n    parseBillingInterval(searchParams?.get(\"interval\"), \"yearly\"),\n  )",
    );
    // ⛔ THE HARD DEFAULT IS GONE.
    expect(PRICING).not.toContain('useState<Interval>("yearly")');
  });

  it("keeps YEARLY as this surface's own default, which is unchanged", () => {
    /*
     * The two surfaces differ on purpose: the landing cards open on MONTHLY
     * (they sit under a monthly earnings figure) and `/pricing` opens on
     * YEARLY. A direct visit, a bookmark, or a junk `?interval=annual` all
     * behave exactly as they did before this change.
     */
    expect(parseBillingInterval(null, "yearly")).toBe("yearly");
    expect(parseBillingInterval("monthly", "yearly")).toBe("monthly");
    // …and the redirect it already built for a signed-out click still carries
    // the interval, which is what made the omission upstream so easy to miss.
    expect(PRICING).toContain("&interval=${interval}");
  });

  it("⛔ ONE `Interval` UNION, SHARED BY ALL THREE SURFACES", () => {
    // It was spelled out in `app/pricing/page.tsx` and again in the flow's
    // storage module; a third copy in `app/register/page.tsx` was one edit
    // away. lib/pricing/interval.ts owns it now.
    expect(PRICING).toContain("type Interval = BillingInterval;");
    expect(PRICING).not.toContain('type Interval = "monthly" | "yearly";');
    expect(read("components/pricing/flow/storage.ts")).toContain(
      'export type { BillingInterval } from "@/lib/pricing/interval";',
    );
  });
});
