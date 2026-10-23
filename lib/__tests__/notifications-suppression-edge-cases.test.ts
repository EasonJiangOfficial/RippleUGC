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
 *   - isSuppressed across EVERY outbox sender (token-expiry, trial-ending,
 *     post-success, post-failure, payment-failed) — including "complained",
 *     fail-open on DB error, and the lowercasing of the lookup.
 *   - messageKey idempotency-key FORMAT for each sender (day-bucket vs id).
 *   - trial-ending subject/headline pluralization at the 0 / 1 / 2 boundary.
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

import {
  sendTokenExpiryEmail,
  sendTrialEndingEmail,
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

  it("trial-ending: complained recipient is suppressed (no enqueue)", async () => {
    userFindUnique.mockResolvedValue({ emailDeliveryStatus: "complained" });
    await sendTrialEndingEmail("complainer@example.com", 3);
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
    await sendTrialEndingEmail("weird@example.com", 1);
    expect(enqueueEmailMock).not.toHaveBeenCalled();
  });

  it("status 'ok' allows the send through", async () => {
    userFindUnique.mockResolvedValue({ emailDeliveryStatus: "ok" });
    await sendTrialEndingEmail("good@example.com", 1);
    expect(enqueueEmailMock).toHaveBeenCalledTimes(1);
  });

  it("unknown recipient (no User row) is NOT suppressed — falls open and enqueues", async () => {
    userFindUnique.mockResolvedValue(null);
    await sendTrialEndingEmail("stranger@example.com", 1);
    expect(enqueueEmailMock).toHaveBeenCalledTimes(1);
  });

  it("FAIL-OPEN: a suppression-lookup DB error must NOT block a legit email", async () => {
    // isSuppressed catches the error and returns false so transient DB blips
    // don't silently drop notifications. The outbox drain re-checks before
    // sending, so this is safe.
    userFindUnique.mockRejectedValue(new Error("DB connection reset"));
    await sendTrialEndingEmail("user@example.com", 1);
    expect(enqueueEmailMock).toHaveBeenCalledTimes(1);
  });

  it("suppression lookup lowercases the address before the query (mixed-case bypass guard)", async () => {
    await sendTrialEndingEmail("Mixed.Case@Example.COM", 1);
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

  // ⚠️ REKEYED FROM THE DAY TO THE REMAINING COUNT (owner ruling 2026-08-15).
  // "The trial is spent" is a STANDING condition now that there is no clock, so
  // a daily key would mail the same creator every morning until they decided.
  it("trial-ending key = trial-days:<lowercased-email>:<daysLeft>", async () => {
    await sendTrialEndingEmail("Owner@Example.com", 2);
    const { messageKey } = lastEnqueue();
    expect(messageKey).toMatch(
      /^trial-days:owner@example\.com:2$/,
    );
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
    expect(lastEnqueue().html).toContain(">Unsubscribe</a>");
    expect(lastEnqueue().html).toContain("/settings#emails");
  });

  it("payment-failed falls back to <email>:<day> when no invoice id (no per-call uniqueness leak)", async () => {
    await sendPaymentFailedEmail("Owner@Example.com");
    const { messageKey } = lastEnqueue();
    expect(messageKey).toMatch(
      /^payment-failed:owner@example\.com:\d{4}-\d{2}-\d{2}$/,
    );
  });

  it("two trial-ending sends at the SAME day count share a key (each threshold mails once, ever)", async () => {
    await sendTrialEndingEmail("u@example.com", 1);
    await sendTrialEndingEmail("u@example.com", 1); // next cron tick, still 1 day
    const first = enqueueEmailMock.mock.calls[0][0] as EnqueueArg;
    const second = enqueueEmailMock.mock.calls[1][0] as EnqueueArg;
    expect(first.messageKey).toBe(second.messageKey);
  });

  it("a DIFFERENT day count gets its own key, so the last day and zero both mail", async () => {
    await sendTrialEndingEmail("u@example.com", 1);
    await sendTrialEndingEmail("u@example.com", 0);
    const first = enqueueEmailMock.mock.calls[0][0] as EnqueueArg;
    const second = enqueueEmailMock.mock.calls[1][0] as EnqueueArg;
    expect(first.messageKey).not.toBe(second.messageKey);
  });
});

// ─── trial-ending copy at the 0 / 1 / 2 day boundary ───────────────────────
//
// ⚠️ REWRITTEN TWICE, NEVER DELETED. These cases pinned "your trial expires in
// N days" until 2026-08-15, then the videos-remaining copy after the owner
// deleted the clock, and now the day countdown again — owner, 2026-08-31:
// *"it should be 7 days, theres no 5 posts and the trial is over, the person
// can use normal api posting, they have enough credits for 5 boosted posts"*.
// The boundary being checked never moved: zero must not render as "0 days",
// and one must not render a plural.

describe("trial-ending subject/headline pluralization (0 / 1 / 2 day boundary)", () => {
  it("daysLeft = 0 → 'has ended' copy, never '0 days left'", async () => {
    await sendTrialEndingEmail("u@example.com", 0);
    const { subject, html } = lastEnqueue();
    expect(subject).toBe("Your RippleUGC free trial has ended");
    expect(html).toContain("Your free trial has ended");
    expect(html).not.toContain("0 day");
  });

  it("a negative daysLeft is also treated as ended (a late cron tick)", async () => {
    await sendTrialEndingEmail("u@example.com", -2);
    expect(lastEnqueue().subject).toBe("Your RippleUGC free trial has ended");
  });

  it("daysLeft = 1 → singular 'day' (no trailing s)", async () => {
    await sendTrialEndingEmail("u@example.com", 1);
    const { subject } = lastEnqueue();
    expect(subject).toBe("Your RippleUGC free trial ends in 1 day");
    expect(subject).not.toContain("1 days");
  });

  it("daysLeft = 2 → plural 'days'", async () => {
    await sendTrialEndingEmail("u@example.com", 2);
    expect(lastEnqueue().subject).toBe(
      "Your RippleUGC free trial ends in 2 days",
    );
  });

  it("⛔ no trial-ending string sells a five-post allowance", async () => {
    // INVERTED, NOT DELETED: this banned DAYS while the trial had no clock.
    // The days are the honest bound now, so what must never reach an inbox is
    // the retired post budget — an email telling a creator to pay because they
    // published five videos, when posting is free on every plan.
    for (const n of [0, 1, 2]) {
      await sendTrialEndingEmail("u@example.com", n);
      const { subject, html } = lastEnqueue();
      expect(subject.toLowerCase()).not.toMatch(/free (post|video)/);
      expect(html.toLowerCase()).not.toMatch(/posted all/);
      expect(html.toLowerCase()).not.toMatch(/free video/);
    }
  });
});
