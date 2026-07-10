/**
 * Tests for the Stripe per-event retry policy (post-mortem #11).
 *
 * The policy table is the contract that decides whether a failing
 * handler triggers a Stripe retry (500) or is acked (200). Regressions
 * here directly translate to either a retry storm or a silently dropped
 * billing event, so the test enforces every billing-critical event is
 * `retry-on-failure` and every informational event is `ack-on-failure`.
 */
import { describe, it, expect } from "vitest";
import {
  getStripeEventPolicy,
  STRIPE_EVENT_POLICY,
} from "../event-policy";

describe("getStripeEventPolicy", () => {
  it("returns retry-on-failure for billing-critical events", () => {
    const retryEvents = [
      "invoice.paid",
      "invoice.payment_failed",
      "checkout.session.completed",
      "customer.subscription.created",
      "customer.subscription.updated",
      "customer.subscription.deleted",
      "payout.paid",
      "payout.failed",
      // B2: charge.refunded gained a real handler (platform refund/dispute
      // visibility alert) — a transient failure must be retried, not dropped.
      "charge.refunded",
    ];
    for (const t of retryEvents) {
      expect(getStripeEventPolicy(t)).toBe("retry-on-failure");
    }
  });

  it("returns ack-on-failure for informational events", () => {
    expect(getStripeEventPolicy("customer.created")).toBe("ack-on-failure");
    expect(getStripeEventPolicy("customer.updated")).toBe("ack-on-failure");
    // trial_will_end mutates NO local state (the MAX trial has no Stripe sub;
    // expiry runs off the daily trial-end cron), so by this file's own rule
    // — informational events are ack-on-failure — it must NOT be retryable.
    expect(getStripeEventPolicy("customer.subscription.trial_will_end")).toBe(
      "ack-on-failure",
    );
  });

  it("defaults unknown events to ack-on-failure (safer default)", () => {
    expect(getStripeEventPolicy("some.future.event")).toBe("ack-on-failure");
    expect(getStripeEventPolicy("")).toBe("ack-on-failure");
  });

  it("STRIPE_EVENT_POLICY table only contains valid policy values", () => {
    for (const [event, policy] of Object.entries(STRIPE_EVENT_POLICY)) {
      expect(["retry-on-failure", "ack-on-failure"]).toContain(policy);
      expect(typeof event).toBe("string");
      expect(event.length).toBeGreaterThan(0);
    }
  });
});
