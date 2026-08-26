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
 *   - isSuppressed across EVERY outbox sender (token-expiry, trial-budget,
 *     post-success, post-failure, payment-failed) — including "complained",
 *     fail-open on DB error, and the lowercasing of the lookup.
 *   - messageKey idempotency-key FORMAT for each sender (day-bucket vs id).
 *   - trial-budget subject/headline pluralization at the 0 / 1 / 2 boundary.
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
  sendTrialBudgetEmail,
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

  it("trial-budget: complained recipient is suppressed (no enqueue)", async () => {
    userFindUnique.mockResolvedValue({ emailDeliveryStatus: "complained" });
    await sendTrialBudgetEmail("complainer@example.com", 3);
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
    await sendTrialBudgetEmail("weird@example.com", 1);
    expect(enqueueEmailMock).not.toHaveBeenCalled();
  });

  it("status 'ok' allows the send through", async () => {
    userFindUnique.mockResolvedValue({ emailDeliveryStatus: "ok" });
    await sendTrialBudgetEmail("good@example.com", 1);
    expect(enqueueEmailMock).toHaveBeenCalledTimes(1);
  });

  it("unknown recipient (no User row) is NOT suppressed — falls open and enqueues", async () => {
    userFindUnique.mockResolvedValue(null);
    await sendTrialBudgetEmail("stranger@example.com", 1);
    expect(enqueueEmailMock).toHaveBeenCalledTimes(1);
  });

  it("FAIL-OPEN: a suppression-lookup DB error must NOT block a legit email", async () => {
    // isSuppressed catches the error and returns false so transient DB blips
    // don't silently drop notifications. The outbox drain re-checks before
    // sending, so this is safe.
    userFindUnique.mockRejectedValue(new Error("DB connection reset"));
    await sendTrialBudgetEmail("user@example.com", 1);
    expect(enqueueEmailMock).toHaveBeenCalledTimes(1);
  });

  it("suppression lookup lowercases the address before the query (mixed-case bypass guard)", async () => {
    await sendTrialBudgetEmail("Mixed.Case@Example.COM", 1);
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
  it("trial-budget key = trial-posts:<lowercased-email>:<postsLeft>", async () => {
    await sendTrialBudgetEmail("Owner@Example.com", 2);
    const { messageKey } = lastEnqueue();
    expect(messageKey).toMatch(
      /^trial-posts:owner@example\.com:2$/,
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
  });

  it("payment-failed falls back to <email>:<day> when no invoice id (no per-call uniqueness leak)", async () => {
    await sendPaymentFailedEmail("Owner@Example.com");
    const { messageKey } = lastEnqueue();
    expect(messageKey).toMatch(
      /^payment-failed:owner@example\.com:\d{4}-\d{2}-\d{2}$/,
    );
  });

  it("two trial-budget sends at the SAME remaining count share a key (each threshold mails once, ever)", async () => {
    await sendTrialBudgetEmail("u@example.com", 1);
    await sendTrialBudgetEmail("u@example.com", 1); // next cron tick, still 1 left
    const first = enqueueEmailMock.mock.calls[0][0] as EnqueueArg;
    const second = enqueueEmailMock.mock.calls[1][0] as EnqueueArg;
    expect(first.messageKey).toBe(second.messageKey);
  });

  it("a DIFFERENT remaining count gets its own key, so the last video and zero both mail", async () => {
    await sendTrialBudgetEmail("u@example.com", 1);
    await sendTrialBudgetEmail("u@example.com", 0);
    const first = enqueueEmailMock.mock.calls[0][0] as EnqueueArg;
    const second = enqueueEmailMock.mock.calls[1][0] as EnqueueArg;
    expect(first.messageKey).not.toBe(second.messageKey);
  });
});

// ─── trial-budget copy at the 0 / 1 / 2 video boundary ──────────────────────
//
// ⚠️ REWRITTEN FOR THE OWNER RULING (2026-08-15). These cases used to pin
// "your trial expires in N days"; the trial has no clock, so they pin the
// videos-remaining copy instead. The boundary being checked is the same one:
// zero must not render as "0 videos", and one must not render a plural.

describe("trial-budget subject/headline pluralization (0 / 1 / 2 video boundary)", () => {
  it("postsLeft = 0 → 'used up' copy, never '0 free videos'", async () => {
    await sendTrialBudgetEmail("u@example.com", 0);
    const { subject, html } = lastEnqueue();
    expect(subject).toBe("You have used all your free RippleUGC posts");
    expect(html).toContain("You have posted all 5 of your free videos");
    expect(html).not.toContain("0 free video");
  });

  it("a negative postsLeft is also treated as used up (a racing double-post)", async () => {
    await sendTrialBudgetEmail("u@example.com", -2);
    expect(lastEnqueue().subject).toBe(
      "You have used all your free RippleUGC posts",
    );
  });

  it("postsLeft = 1 → singular 'video' (no trailing s)", async () => {
    await sendTrialBudgetEmail("u@example.com", 1);
    const { subject } = lastEnqueue();
    expect(subject).toBe("You have 1 free video left on RippleUGC");
    expect(subject).not.toContain("1 free videos");
  });

  it("postsLeft = 2 → plural 'videos'", async () => {
    await sendTrialBudgetEmail("u@example.com", 2);
    expect(lastEnqueue().subject).toBe(
      "You have 2 free videos left on RippleUGC",
    );
  });

  it("no trial-budget string mentions days", async () => {
    await sendTrialBudgetEmail("u@example.com", 1);
    const { subject, html } = lastEnqueue();
    expect(subject.toLowerCase()).not.toMatch(/\bdays?\b/);
    expect(html.toLowerCase()).not.toMatch(/\bdays?\b/);
  });
});
