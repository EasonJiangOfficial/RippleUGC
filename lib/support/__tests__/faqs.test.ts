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

function answerText(id: string): string {
  const faq = buildSupportFaqs()
    .flatMap((s) => s.items)
    .find((f) => f.id === id);
  if (faq === undefined) throw new Error(`no FAQ with id "${id}"`);
  return faq.answer.join(" ");
}

describe("support FAQs — every number is read, never typed", () => {
  // SPEC CHANGE 2026-10-23 (owner: editing only on Pro and Max, no plan credits,
  // packs for extra edits). One credits answer, priced from the live rate table.
  it("answers 'Can I get more edits?' with the pack price per edit and a link", () => {
    const faq = buildSupportFaqs().flatMap((s) => s.items).find((f) => f.id === "more-edits");
    expect(faq?.question).toBe("Can I get more edits?");
    expect(faq?.link?.href).toBe("/credits");
    const text = answerText("more-edits");
    expect(text).toContain("Pro and Max include monthly editing.");
    expect(text).toContain(`${priceCredits("EDIT")} credits an edit`);
    expect(text).not.toMatch(/boost|premium/i);
  });

  it("no longer carries the retired credit Q&As or the charge sentence", () => {
    const ids = buildSupportFaqs().flatMap((s) => s.items).map((f) => f.id);
    for (const id of ["what-are-credits", "what-costs-credits", "credits-expire"]) {
      expect(ids).not.toContain(id);
    }
    expect(answerText("how-editing-works")).not.toMatch(/come off your balance/i);
  });

  it("says Lite has no included editing, but an assigned editor works on any plan", () => {
    const text = answerText("who-can-edit");
    expect(text).toMatch(/Lite has no included editing/);
    expect(text).toMatch(/On any plan, if an editor is assigned/);
  });

  it("answers the boosted question with the retirement, not a benefit pitch", () => {
    const text = answerText("boosted-ended");
    expect(text).toContain("Boosted posting has ended.");
    expect(text).toMatch(/connect your own accounts/i);
    // No FAQ still sells the retired rail.
    const ids = buildSupportFaqs().flatMap((s) => s.items).map((f) => f.id);
    expect(ids).not.toContain("normal-vs-boosted");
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

  // ⚠️ INVERTED TWICE, NEVER DELETED. Originally "states BOTH trial bounds, and
  // that whichever lands first ends it"; 2026-08-15 flipped it to one bound
  // plus an explicit denial of the other; 2026-08-31 it is back, because the
  // owner overrode his own ruling — *"When I said there was no clock, I didn't
  // think about the system enough back then. Override that and implement the
  // seven-day trial thing again"*.
  //
  // This is the support page. Whatever it says, a confused creator believes.
  // So it must name both bounds AND say which one wins, and it must never
  // carry the 08-15 sentence "there is no time limit", which is now the most
  // expensive wrong sentence in the product: a creator who believes it idles
  // through the whole window and loses the trial without posting anything.
  // ⚠️ NARROWED 2026-08-31 (later), NOT WEAKENED. Owner: *"shorten this to
  // trial ends in 7 days, also what do you mean whichever one comes first, it
  // should be 7 days, theres no 5 posts and the trial is over, the person can
  // use normal api posting, they have enough credits for 5 boosted posts"*.
  // TWO retired sentences are now banned by name instead of one, and the day
  // number is still required to be derived rather than typed — so this is a
  // strictly harder assertion than the version it replaces.
  it("states the ONE trial bound: the days", () => {
    const text = answerText("trial-length");
    // The day number must be the REAL one, derived from the constant that
    // stamps `trialEndsAt` — not a digit somebody typed here.
    const days = Math.round(TRIAL_DURATION_MS / (24 * 60 * 60 * 1000));
    expect(text).toContain(`${days} days`);
    // ⛔ Both superseded promises must be gone.
    expect(text).not.toMatch(/no time limit/i);
    expect(text).not.toMatch(/not a countdown/i);
    expect(text).not.toMatch(/whichever comes first/i);
    expect(text).not.toContain(`${TRIAL_FREE_POSTS} published videos`);
    // …and the page must SAY that posting does not use the trial up, because
    // that is the thing a creator reading this page most needs to know.
    expect(text).toMatch(/free on every plan/i);
    // The five survives ONLY as the count of edited videos the trial includes.
    expect(text).toContain(`The trial includes ${TRIAL_FREE_POSTS} edited videos.`);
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
