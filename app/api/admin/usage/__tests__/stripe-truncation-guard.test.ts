/**
 * ═══ THE STRIPE COUNT IS A FLOOR, AND IT MUST SAY SO ══════════════════════
 *
 * `fetchStripeStats` calls `stripe.subscriptions.list({status:"active",
 * limit:100})` — Stripe's per-page MAXIMUM — and has never paged. At 101
 * active subscriptions the admin revenue card silently reported the first 100.
 * It UNDER-reports, so nothing ever looked alarming.
 *
 * ⚠️ THIS IS A SOURCE GUARD AND IT IS HONEST ABOUT WHAT IT PROVES. The
 * BEHAVIOUR — that the card prints "100+" and the word FLOOR rather than a
 * confident total — is pinned for real in
 * `app/admin/components/__tests__/admin-stats-money-honesty.test.tsx`, by
 * rendering the card. What this file adds is the one thing a render cannot
 * reach: that `truncated` is STRIPE'S OWN `has_more` and not a local
 * heuristic. The obvious wrong implementation is `activeSubs >= 100`, which is
 * wrong for exactly 100 in both directions — 100 subscriptions with no second
 * page would be reported as truncated, and Stripe is the only party that knows.
 *
 * `fetchStripeStats` is module-private, and exporting it purely to test it
 * would be shaping the route around the test.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import path from "path";

const SRC = readFileSync(
  path.join(process.cwd(), "app/api/admin/usage/route.ts"),
  "utf8",
);

describe("GET /api/admin/usage — the subscription count's truncation", () => {
  it("reads Stripe's own has_more", () => {
    expect(SRC).toMatch(/has_more/);
  });

  it("does NOT derive truncation from the page size", () => {
    // `subs.data.length >= 100` and friends. The page size is what CAUSED the
    // truncation; it is not evidence of it.
    expect(SRC).not.toMatch(/data\.length\s*>=?\s*100/);
    expect(SRC).not.toMatch(/activeSubs\s*>=?\s*100/);
  });

  it("puts `truncated` on the response so the card can render the caveat", () => {
    expect(SRC).toMatch(/truncated:\s*stripeStats\.truncated/);
  });

  it("reports NOT truncated when the Stripe call failed outright", () => {
    // The error branch already returns zeros; a `truncated: true` there would
    // make an outage read as "100+ subscribers".
    const errorBranch = SRC.slice(SRC.indexOf("} catch (err) {"));
    expect(errorBranch).toMatch(/truncated:\s*false/);
  });
});
