/**
 * The FAQ answers quote prices and limits. A wrong number in a string cannot
 * fail — it just lies to a customer, which is exactly how this repo has shipped
 * copy that promised what the code does not do. These assertions tie the copy
 * to the SAME constants the ledger and the trial gate actually use, so moving a
 * price moves the answer or turns the suite red.
 */
import { describe, it, expect } from "vitest";

import { buildSupportFaqs } from "@/lib/support/faqs";
import { priceCredits } from "@/lib/credits/rates";
import { TRIAL_FREE_POSTS } from "@/lib/trial-gate";
import { TRIAL_DURATION_MS } from "@/lib/stripe";
import {
  BOOSTED_BENEFIT_HEADLINE,
  BOOSTED_BENEFIT_POINTS,
} from "@/lib/plan/boosted-campaigns";

function answerText(id: string): string {
  const faq = buildSupportFaqs()
    .flatMap((s) => s.items)
    .find((f) => f.id === id);
  if (faq === undefined) throw new Error(`no FAQ with id "${id}"`);
  return faq.answer.join(" ");
}

describe("support FAQs — every number is read, never typed", () => {
  it("quotes the live rate table for editing, boosted posts and boosted campaigns", () => {
    const text = answerText("what-costs-credits");
    expect(text).toContain(`${priceCredits("EDIT")} credits ($4.00)`);
    expect(text).toContain(`${priceCredits("PREMIUM_POST")} credits ($0.50)`);
    // ⚠️ DERIVE BOTH HALVES. This line took the credit count from the rate
    // table but wrote the DOLLARS out as "$50.00", so when the owner moved the
    // price to 30 on 2026-08-26 it started demanding "30 credits ($50.00)" —
    // a figure the product never renders. Half-derived is worse than
    // hard-coded: it looks safe. One credit is exactly $1.00
    // (lib/credits/cash-value.ts), which is the whole conversion.
    const boosted = priceCredits("BOOSTED_CAMPAIGN");
    expect(text).toContain(
      `${boosted} credits ($${boosted.toFixed(2)})`,
    );
    // Standard posting is free, and the answer says so.
    expect(text).toMatch(/Normal auto-posting is free on every plan/);
  });

  it("uses the ONE canonical boosted benefit copy, not a fourth phrasing", () => {
    const faq = buildSupportFaqs()
      .flatMap((s) => s.items)
      .find((f) => f.id === "normal-vs-boosted");
    if (faq === undefined) throw new Error("no FAQ with id \"normal-vs-boosted\"");
    expect(faq.answer).toContain(`Boosted: ${BOOSTED_BENEFIT_HEADLINE}`);
    for (const point of BOOSTED_BENEFIT_POINTS) {
      expect(faq.answer).toContain(point);
    }
  });

  it("never uses internal vocabulary on the most customer-facing page we have", () => {
    // The rule lib/plan/boosted-campaigns.ts states for its own strings: these
    // are our words, not a customer's. `PLAN_RAILS_SUMMARY` carries two of them,
    // which is why it is deliberately not reused here.
    const everything = buildSupportFaqs()
      .flatMap((s) => [s.title, ...s.items.flatMap((f) => [f.question, ...f.answer])])
      .join(" ");
    for (const word of ["phone farm", "phone-farm", "partner rail", "fulfilment", "auto warmup", "autoWarmup"]) {
      expect(everything.toLowerCase(), `"${word}" is internal vocabulary`).not.toContain(
        word.toLowerCase(),
      );
    }
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was "states BOTH trial bounds, and
  // that whichever lands first ends it" — it asserted the answer contained the
  // day count derived from `TRIAL_DURATION_MS` plus the phrase "whichever comes
  // first". Correct while the trial had two bounds. Owner ruling: *"for trial
  // contradctions fix them it should be 5 free psots"*. There is ONE bound now,
  // so a support page quoting a second one tells a creator a false thing about
  // their own account. Same concern, asserted the other way round.
  it("states the ONE trial bound and explicitly denies a day bound", () => {
    const text = answerText("trial-length");
    expect(text).toContain(`${TRIAL_FREE_POSTS} videos`);
    expect(text).toMatch(/no time limit/i);
    expect(text).not.toMatch(/whichever comes first/i);
    // No day number may reappear — including the real `TRIAL_DURATION_MS` one,
    // which still exists and still stamps `trialEndsAt` as a has-a-trial marker.
    const days = Math.round(TRIAL_DURATION_MS / (24 * 60 * 60 * 1000));
    expect(text).not.toContain(`${days} days`);
    expect(text).not.toMatch(/\d+[\s-]days?\b/i);
    // The other half-truth that must not reappear here either.
    expect(text).not.toMatch(/not a countdown/i);
  });

  it("says credits roll over and do not expire", () => {
    expect(answerText("credits-expire")).toMatch(/roll over/i);
    expect(answerText("credits-expire")).toMatch(/never replace it/i);
  });

  it("says revisions are unlimited and free", () => {
    const text = answerText("revisions");
    expect(text).toMatch(/unlimited/i);
    expect(text).toMatch(/no cap and no second charge/i);
  });

  it("every FAQ id is unique — the ids are anchors a Discord reply can link at", () => {
    const ids = buildSupportFaqs().flatMap((s) => s.items.map((f) => f.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThan(0);
  });
});
