/**
 * THE MONTHLY/YEARLY CHOICE HAS TO SURVIVE THREE HOPS, AND IT DID NOT.
 *
 * The landing page's result chapter puts a Monthly/Yearly toggle over the
 * three plan cards. Before 2026-09-04 the answer died at the first click:
 *
 *   1. every card linked to `/register?plan=<tier>` — no interval
 *   2. `app/register/page.tsx` forwarded only the tier to `/pricing?plan=<t>`
 *   3. `app/pricing/page.tsx` opened on `useState<Interval>("yearly")` and
 *      never read a param at all
 *
 * So a visitor who deliberately chose Monthly, picked a plan and signed up
 * arrived on a yearly checkout card, with nothing on screen saying their
 * answer had been dropped. This file pins the parser; the three hops
 * themselves are pinned in `app/__tests__/landing-interval-travels.test.ts`.
 */
import { describe, expect, it } from "vitest";

import {
  BILLING_INTERVALS,
  parseBillingInterval,
} from "@/lib/pricing/interval";

describe("parseBillingInterval", () => {
  it("is the two intervals this product sells, and no others", () => {
    expect([...BILLING_INTERVALS]).toEqual(["monthly", "yearly"]);
  });

  it("reads either real interval back", () => {
    expect(parseBillingInterval("monthly", "yearly")).toBe("monthly");
    expect(parseBillingInterval("yearly", "monthly")).toBe("yearly");
  });

  it("trims and lower-cases, because a link is typed by hand", () => {
    expect(parseBillingInterval(" Monthly ", "yearly")).toBe("monthly");
    expect(parseBillingInterval("YEARLY", "monthly")).toBe("yearly");
  });

  it("⛔ NEVER GUESSES — junk falls back, it is not interpreted", () => {
    /*
     * "annual" is not "probably yearly". It is a value this product does not
     * sell, so the surface opens on its own default exactly as it would for a
     * visitor who passed nothing. A parser that guessed would silently put
     * somebody on a billing period they never chose.
     */
    for (const junk of ["annual", "month", "", "  ", "yearlyish", "1"]) {
      expect(parseBillingInterval(junk, "yearly"), junk).toBe("yearly");
      expect(parseBillingInterval(junk, "monthly"), junk).toBe("monthly");
    }
  });

  it("falls back on a missing param rather than throwing", () => {
    // `searchParams?.get()` returns null; `searchParams` itself can be null.
    expect(parseBillingInterval(null, "yearly")).toBe("yearly");
    expect(parseBillingInterval(undefined, "monthly")).toBe("monthly");
  });

  it("⚠️ THE DEFAULT IS THE CALLER'S, and the two surfaces differ on purpose", () => {
    /*
     * The landing cards open on MONTHLY — they sit under a monthly earnings
     * figure, and two monthly numbers compare while a yearly-effective price
     * against a monthly income does not. `/pricing` opens on YEARLY. Both are
     * owner decisions recorded where they are made; a default baked into the
     * parser would silently overrule one of them.
     */
    expect(parseBillingInterval(null, "monthly")).not.toBe(
      parseBillingInterval(null, "yearly"),
    );
  });
});
