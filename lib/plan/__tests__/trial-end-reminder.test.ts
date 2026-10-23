import { describe, expect, it } from "vitest";
import { TRIAL_END_REMINDER_WHERE, trialEndReminderDaysLeft } from "../trial-end-reminder";
const start = new Date("2026-09-07T12:00:00Z");
const end = new Date("2026-09-14T12:00:00Z");
describe("trial end reminder", () => {
  it("selects accepted offers independently of stored tier while preserving billing and decision exclusions", () => {
    expect(TRIAL_END_REMINDER_WHERE).toEqual({ plan: { not: "ADMIN" }, stripeSubscriptionId: null, trialDecisionMade: false,
      creatorTrialCompletedAt: null, trialEndsAt: { not: null },
      OR: [{ plan: "MAX" }, { creatorTrialAcceptedAt: { not: null } }],
    });
  });
  it("never nudges an unaccepted FREE signup", () => {
    expect(trialEndReminderDaysLeft({ creatorTrialOfferAt: start, trialEndsAt: null }, end)).toBeNull();
  });
  it("uses seven days from acceptance even when the old deadline differs", () => {
    const user = { creatorTrialAcceptedAt: start, trialEndsAt: start };
    expect(trialEndReminderDaysLeft(user, new Date(end.getTime()-86_400_001))).toBeNull();
    expect(trialEndReminderDaysLeft(user, new Date(end.getTime()-86_400_000))).toBe(1);
    expect(trialEndReminderDaysLeft(user, new Date(end.getTime()-1))).toBe(1);
    expect(trialEndReminderDaysLeft(user, end)).toBe(0);
    expect(trialEndReminderDaysLeft(user, new Date(end.getTime()+1))).toBe(0);
  });
  it("keeps native deadline reminders and stops completed trial choices", () => {
    expect(trialEndReminderDaysLeft({ trialEndsAt: end }, end)).toBe(0);
    expect(trialEndReminderDaysLeft({ creatorTrialAcceptedAt: start, creatorTrialCompletedAt: end, trialEndsAt: end }, end)).toBeNull();
  });
});
