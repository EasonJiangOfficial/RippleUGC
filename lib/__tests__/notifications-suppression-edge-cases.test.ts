/**
 * Edge-case + adversarial tests for the user-facing senders in
 * lib/notifications.ts.
 *
 * These senders write to the EmailOutbox (NOT Resend directly) and each
 * computes a deterministic `messageKey` so a producer-side retry collapses
 * to a single send. They also short-circuit ("suppress") when the recipient's
 * User.emailDeliveryStatus is not "ok" (bounced/complained).
 *
 * Hunted here (under-tested in the existing suite, which only covers warmup
 * "bounced" and the now-broken pre-outbox post-publish test):
 *   - isSuppressed across EVERY outbox sender (token-expiry, trial-budget-spent,
 *     post-success, post-failure, payment-failed) — including "complained",
 *     fail-open on DB error, and the lowercasing of the lookup.
 *   - messageKey idempotency-key FORMAT for each sender (day-bucket vs id).
 *   - trial-budget-spent: the UNBUCKETED key (send-once-ever), and that no day
 *     number survives anywhere in the copy.
 *   - payment-failed keyed on invoice id when present, day-bucket otherwise.
 *   - token-expiry "Expired" vs "N day(s)" + danger/warning colour boundary.
 *
 * Prisma + the outbox are mocked — no DB, no provider, no network.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { enqueueEmailMock, userFindUnique } = vi.hoisted(() => ({
  enqueueEmailMock: vi.fn(),
  userFindUnique: vi.fn(),
}));

vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: (...a: unknown[]) => enqueueEmailMock(...a),
  // Real normaliseEmail behaviour — trim + lowercase. The senders rely on this
  // for both the suppression lookup AND the messageKey, so we mirror it exactly.
  normaliseEmail: (e: string) => e.trim().toLowerCase(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: (...a: unknown[]) => userFindUnique(...a) } },
}));

// Required env so the module's render helpers can build URLs.
process.env.NEXTAUTH_URL = "https://app.test.com";
process.env.RESEND_API_KEY = "re_test_123";

import { TRIAL_FREE_POSTS } from "@/lib/trial-gate";
import {
  sendTokenExpiryEmail,
  sendTrialBudgetSpentEmail,
  sendPostSuccessEmail,
  sendFailureEmail,
  sendPaymentFailedEmail,
  type TargetSummary,
} from "@/lib/notifications";

type EnqueueArg = { messageKey: string; to: string; subject: string; html: string };

function lastEnqueue(): EnqueueArg {
  return enqueueEmailMock.mock.calls.at(-1)![0] as EnqueueArg;
}

beforeEach(() => {
  vi.clearAllMocks();
  userFindUnique.mockResolvedValue({ emailDeliveryStatus: "ok" });
  enqueueEmailMock.mockResolvedValue({ outboxId: "o1", deduped: false });
});

const liveTarget: TargetSummary = {
  platform: "INSTAGRAM",
  username: "creator",
  status: "PUBLISHED",
  platformPostId: "CabcXYZ",
};

// ─── Suppression enforced across EVERY outbox sender ────────────────────────

describe("suppression enforcement — every outbox sender honours emailDeliveryStatus", () => {
  it("token-expiry: bounced recipient is suppressed (no enqueue)", async () => {
    userFindUnique.mockResolvedValue({ emailDeliveryStatus: "bounced" });
    await sendTokenExpiryEmail("bounced@example.com", [
      { platform: "TikTok", username: "x", daysUntilExpiry: 2 },
    ]);
    expect(enqueueEmailMock).not.toHaveBeenCalled();
  });

  it("trial-budget-spent: complained recipient is suppressed (no enqueue)", async () => {
    userFindUnique.mockResolvedValue({ emailDeliveryStatus: "complained" });
    await sendTrialBudgetSpentEmail("complainer@example.com");
    expect(enqueueEmailMock).not.toHaveBeenCalled();
  });

  it("post-success: complained recipient is suppressed (no enqueue)", async () => {
    userFindUnique.mockResolvedValue({ emailDeliveryStatus: "complained" });
    await sendPostSuccessEmail("complainer@example.com", "post-1", [liveTarget]);
    expect(enqueueEmailMock).not.toHaveBeenCalled();
  });

  it("post-failure: bounced recipient is suppressed (no enqueue)", async () => {
    userFindUnique.mockResolvedValue({ emailDeliveryStatus: "bounced" });
    await sendFailureEmail("bounced@example.com", "post-1");
    expect(enqueueEmailMock).not.toHaveBeenCalled();
  });

  it("payment-failed: bounced recipient is suppressed (no enqueue)", async () => {
    userFindUnique.mockResolvedValue({ emailDeliveryStatus: "bounced" });
    await sendPaymentFailedEmail("bounced@example.com", "in_123");
    expect(enqueueEmailMock).not.toHaveBeenCalled();
  });

  it("any non-'ok' status suppresses — even an unrecognised status string", async () => {
    // The check is `!== "ok"`, so a future/unknown status (e.g. "spam") must
    // also suppress rather than silently slip through.
    userFindUnique.mockResolvedValue({ emailDeliveryStatus: "spam-reported" });
    await sendTrialBudgetSpentEmail("weird@example.com");
    expect(enqueueEmailMock).not.toHaveBeenCalled();
  });

  it("status 'ok' allows the send through", async () => {
    userFindUnique.mockResolvedValue({ emailDeliveryStatus: "ok" });
    await sendTrialBudgetSpentEmail("good@example.com");
    expect(enqueueEmailMock).toHaveBeenCalledTimes(1);
  });

  it("unknown recipient (no User row) is NOT suppressed — falls open and enqueues", async () => {
    userFindUnique.mockResolvedValue(null);
    await sendTrialBudgetSpentEmail("stranger@example.com");
    expect(enqueueEmailMock).toHaveBeenCalledTimes(1);
  });

  it("FAIL-OPEN: a suppression-lookup DB error must NOT block a legit email", async () => {
    // isSuppressed catches the error and returns false so transient DB blips
    // don't silently drop notifications. The outbox drain re-checks before
    // sending, so this is safe.
    userFindUnique.mockRejectedValue(new Error("DB connection reset"));
    await sendTrialBudgetSpentEmail("user@example.com");
    expect(enqueueEmailMock).toHaveBeenCalledTimes(1);
  });

  it("suppression lookup lowercases the address before the query (mixed-case bypass guard)", async () => {
    await sendTrialBudgetSpentEmail("Mixed.Case@Example.COM");
    expect(userFindUnique).toHaveBeenCalledWith({
      where: { email: "mixed.case@example.com" },
      select: { emailDeliveryStatus: true },
    });
  });
});

// ─── messageKey idempotency-key format per sender ───────────────────────────

describe("messageKey idempotency keys collapse producer retries", () => {
  it("token-expiry key = token-expiry:<lowercased-email>:<YYYY-MM-DD>", async () => {
    await sendTokenExpiryEmail("Owner@Example.com", [
      { platform: "TikTok", username: "x", daysUntilExpiry: 2 },
    ]);
    const { messageKey } = lastEnqueue();
    expect(messageKey).toMatch(
      /^token-expiry:owner@example\.com:\d{4}-\d{2}-\d{2}$/,
    );
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was "trial-expiry key =
  // trial-expiry:<lowercased-email>:<YYYY-MM-DD>". The day bucket was CORRECT
  // while the cron's ±24h date window bounded how often a user could match.
  // The condition is now monotone (a settled post is never un-settled), so a
  // daily bucket would mail the same creator every morning until they decided.
  // The key must therefore carry NO date at all.
  it("trial-budget-spent key = trial-budget-spent:<lowercased-email>, NO day bucket", async () => {
    await sendTrialBudgetSpentEmail("Owner@Example.com");
    const { messageKey } = lastEnqueue();
    expect(messageKey).toBe("trial-budget-spent:owner@example.com");
    expect(messageKey).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it("post-success key is the scheduledPostId only (one per post, retry-safe)", async () => {
    await sendPostSuccessEmail("u@example.com", "post-abc", [liveTarget]);
    expect(lastEnqueue().messageKey).toBe("post-success:post-abc");
  });

  it("post-failure key is the scheduledPostId only", async () => {
    await sendFailureEmail("u@example.com", "post-abc");
    expect(lastEnqueue().messageKey).toBe("post-failure:post-abc");
  });

  it("payment-failed keyed on the Stripe invoice id when present (webhook redelivery collapses)", async () => {
    await sendPaymentFailedEmail("u@example.com", "in_1ABC");
    expect(lastEnqueue().messageKey).toBe("payment-failed:in_1ABC");
  });

  it("payment-failed falls back to <email>:<day> when no invoice id (no per-call uniqueness leak)", async () => {
    await sendPaymentFailedEmail("Owner@Example.com");
    const { messageKey } = lastEnqueue();
    expect(messageKey).toMatch(
      /^payment-failed:owner@example\.com:\d{4}-\d{2}-\d{2}$/,
    );
  });

  // ⚠️ INVERTED, NOT DELETED. Was "two trial-expiry sends ... on the same
  // day share a key (daily dedup)" — same-day only. Now it must hold for every
  // day, forever: `EmailOutbox.messageKey` is `@unique`, so an unbucketed key
  // is what makes this cron's daily re-scan send exactly one email ever.
  it("repeat trial-budget-spent sends share a key on ANY day (send-once-ever)", async () => {
    await sendTrialBudgetSpentEmail("u@example.com");
    await sendTrialBudgetSpentEmail("u@example.com"); // tomorrow's cron tick
    const first = enqueueEmailMock.mock.calls[0][0] as EnqueueArg;
    const second = enqueueEmailMock.mock.calls[1][0] as EnqueueArg;
    expect(first.messageKey).toBe(second.messageKey);
  });
});

// ─── trial-budget-spent copy: no clock survives anywhere ─────────────

// ⚠️ INVERTED, NOT DELETED. This block was "trial-expiry subject/headline
// pluralization (0 / 1 / 2 day boundary)" and it pinned, correctly, that
// daysLeft=0 rendered "has ended" and daysLeft=1 rendered a singular "day".
// There is no daysLeft any more — the sender takes no number — so the same
// concern (the copy must never render a wrong time claim) is now asserted as:
// it renders NO time claim, and the only number in it is TRIAL_FREE_POSTS.
describe("trial-budget-spent copy states posts, never days", () => {
  it("subject and body name the post budget, derived from TRIAL_FREE_POSTS", async () => {
    await sendTrialBudgetSpentEmail("u@example.com");
    const { subject, html } = lastEnqueue();
    expect(subject).toContain(String(TRIAL_FREE_POSTS));
    expect(html).toContain(String(TRIAL_FREE_POSTS));
  });

  it("says nothing about days, weeks, expiry or a trial having ended", async () => {
    await sendTrialBudgetSpentEmail("u@example.com");
    const { subject, html } = lastEnqueue();
    for (const text of [subject, html]) {
      expect(text).not.toMatch(/\bdays?\b/i);
      expect(text).not.toMatch(/\bweeks?\b/i);
      expect(text).not.toMatch(/expir/i);
      expect(text).not.toMatch(/trial has ended/i);
    }
  });

  it("renders no bare day-count literal like '7-day' or 'in 2 days'", async () => {
    await sendTrialBudgetSpentEmail("u@example.com");
    const { html } = lastEnqueue();
    expect(html).not.toMatch(/\d+[\s-]days?\b/i);
  });

  // The 4th case in this block used to be the daysLeft=2 plural. Replaced, not
  // dropped: with no number to pluralise, the equivalent "the copy is coherent"
  // check is that every part of the email agrees, and that it actually points
  // somewhere the creator can act.
  it("subject, headline, body and footnote all quote the SAME budget, and the CTA resolves", async () => {
    await sendTrialBudgetSpentEmail("u@example.com");
    const { subject, html } = lastEnqueue();
    const n = String(TRIAL_FREE_POSTS);
    expect(subject).toContain(n);
    // headline + body + footnote each name it, so none can go stale alone.
    expect(html.match(new RegExp(n, "g"))?.length ?? 0).toBeGreaterThanOrEqual(3);
    // The whole point of the send: a way to choose a plan.
    expect(html).toContain("/pricing");
    expect(html).toMatch(/Choose a plan/i);
  });
});

// ─── token-expiry HTML rendering edge cases ─────────────────────────────────

describe("token-expiry HTML — expired vs N-day rendering", () => {
  it("daysUntilExpiry <= 0 renders 'Expired' (not '0 day(s)')", async () => {
    await sendTokenExpiryEmail("u@example.com", [
      { platform: "TikTok", username: "tt", daysUntilExpiry: 0 },
    ]);
    const { html } = lastEnqueue();
    expect(html).toContain("Expired");
    expect(html).not.toContain("0 day(s)");
  });

  it("daysUntilExpiry > 0 renders 'N day(s)'", async () => {
    await sendTokenExpiryEmail("u@example.com", [
      { platform: "Instagram", username: "ig", daysUntilExpiry: 5 },
    ]);
    expect(lastEnqueue().html).toContain("5 day(s)");
  });

  it("renders a row per expiring account and escapes nothing it shouldn't drop", async () => {
    await sendTokenExpiryEmail("u@example.com", [
      { platform: "TikTok", username: "alpha", daysUntilExpiry: 1 },
      { platform: "YouTube", username: "beta", daysUntilExpiry: 3 },
    ]);
    const { html } = lastEnqueue();
    expect(html).toContain("@alpha");
    expect(html).toContain("@beta");
    expect(html).toContain("TikTok");
    expect(html).toContain("YouTube");
  });

  it("enqueues even with an EMPTY accounts list (caller decides; sender does not guard)", async () => {
    // sendTokenExpiryEmail has no length guard (unlike sendWarmupReminderEmail).
    // Documenting actual behaviour: an empty list still enqueues an email with
    // an empty table body. Caller is responsible for not calling it pointlessly.
    await sendTokenExpiryEmail("u@example.com", []);
    expect(enqueueEmailMock).toHaveBeenCalledTimes(1);
  });
});

// ─── post-success / failure: enqueue happens once with the right recipient ──

describe("post-publish senders route through the outbox (not Resend) and keep the raw recipient", () => {
  it("post-success enqueues exactly once and stores the recipient as-given", async () => {
    await sendPostSuccessEmail("Owner@Example.com", "post-1", [liveTarget]);
    expect(enqueueEmailMock).toHaveBeenCalledTimes(1);
    // `to` is stored verbatim (original capitalisation) — only the messageKey
    // + suppression lookup are lowercased.
    expect(lastEnqueue().to).toBe("Owner@Example.com");
  });

  it("legacy 2-arg post-failure (no targets) still enqueues with the no-breakdown subject", async () => {
    await sendFailureEmail("u@example.com", "post-1");
    const { subject, html } = lastEnqueue();
    expect(subject).toBe("Heads up: your scheduled post had an issue");
    expect(html).not.toContain("<table");
  });
});
