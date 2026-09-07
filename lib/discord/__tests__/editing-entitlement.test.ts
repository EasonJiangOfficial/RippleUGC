import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ user: { findMany: vi.fn() }, brandMembership: { count: vi.fn() } }));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
import { loadEditingEligibleDiscordIds, loadConfirmedLiteDiscordIds } from "../editing-entitlement";

const now = new Date("2026-09-07T05:00:00Z");
const user = (plan: string, extra = {}) => ({
  id: "user-1", role: "CREATOR", isCreatorEnabled: false, discordUserId: "discord-1", plan,
  trialEndsAt: null, stripeSubscriptionId: "sub_new", stripePriceId: plan === "PRO" ? "price_1U4ZLzFDeEerKtlLd6oFkqIb" : "price_1U4ZMqFDeEerKtlLg05luAUT", trialDecisionMade: true,
  creatorTrialGrantedAt: null, scheduledPosts: [], planExpiresAt: null,
  isCoachingAccount: false, ...extra,
});
beforeEach(() => { vi.clearAllMocks(); db.brandMembership.count.mockResolvedValue(0); });

describe("client editing room eligibility", () => {
  it.each([ ["PRO", true], ["MAX", true], ["LITE", false], ["FREE", false], ["ADMIN", false] ])(
    "%s creator eligibility is %s", async (plan, allowed) => {
      db.user.findMany.mockResolvedValue([user(plan as string)]);
      expect((await loadEditingEligibleDiscordIds(["discord-1"], now)).has("discord-1")).toBe(allowed);
    },
  );
  it.each([["BRAND", false, false], ["BRAND", true, true], ["VA", true, false], ["ADMIN", true, false]])(
    "requires creator capability for %s with enabled=%s", async (role, isCreatorEnabled, expected) => {
      db.user.findMany.mockResolvedValue([user("MAX", { role, isCreatorEnabled })]);
      expect((await loadEditingEligibleDiscordIds(["discord-1"], now)).has("discord-1")).toBe(expected);
    },
  );
  it("keeps active MAX trial access but refuses an expired trial's stored MAX", async () => {
    db.user.findMany.mockResolvedValue([user("MAX", {
      trialDecisionMade: false, stripeSubscriptionId: null, creatorTrialAcceptedAt: new Date("2026-09-07T00:00:00Z"), trialEndsAt: new Date("2026-09-08T00:00:00Z"),
    })]);
    expect((await loadEditingEligibleDiscordIds(["discord-1"], now)).has("discord-1")).toBe(true);
    db.user.findMany.mockResolvedValue([user("MAX", {
      trialDecisionMade: false, stripeSubscriptionId: null, trialEndsAt: new Date("2026-09-01T00:00:00Z"),
    })]);
    expect((await loadEditingEligibleDiscordIds(["discord-1"], now)).size).toBe(0);
  });
  it("grants active rollout trials even for a legacy Catalyst membership and subscription", async () => {
    db.user.findMany.mockResolvedValue([user("LITE", {
      creatorTrialAcceptedAt: new Date(now.getTime()-1000), creatorTrialCompletedAt: null,
      stripeSubscriptionId: "legacy-sub", planExpiresAt: new Date("2026-09-15T00:00:00Z"),
    })]);
    db.brandMembership.count.mockResolvedValue(1);
    expect((await loadEditingEligibleDiscordIds(["discord-1"], now)).has("discord-1")).toBe(true);
    expect(db.brandMembership.count).not.toHaveBeenCalled();
  });
  it("does not regrant Catalyst accounts effectively wound down to Lite", async () => {
    db.user.findMany.mockResolvedValue([user("MAX", { stripePriceId: "price_legacy", planExpiresAt: new Date("2026-09-15T00:00:00Z") })]);
    db.brandMembership.count.mockResolvedValue(1);
    expect((await loadEditingEligibleDiscordIds(["discord-1"], now)).size).toBe(0);
  });
  it("fails closed for unlinked Discord users and database errors", async () => {
    db.user.findMany.mockResolvedValue([]);
    expect((await loadEditingEligibleDiscordIds(["discord-1"], now)).size).toBe(0);
    db.user.findMany.mockRejectedValue(new Error("unavailable"));
    expect((await loadEditingEligibleDiscordIds(["discord-1"], now)).size).toBe(0);
  });
});


describe("editing room removal candidates", () => {
  it("excludes unlinked members while retaining linked legacy candidates", async () => {
    db.user.findMany.mockResolvedValue([user("LITE"), user("PRO", { discordUserId: "paid" })]);
    expect(await loadConfirmedLiteDiscordIds(["discord-1", "unlinked", "paid"]))
      .toEqual(new Set(["discord-1"]));
  });
  it("does not select unlinked members when no accounts match", async () => {
    db.user.findMany.mockResolvedValue([]);
    expect(await loadConfirmedLiteDiscordIds(["unlinked"])).toEqual(new Set());
  });
});

vi.mock("@/lib/discord/identity-lock", () => ({ withDiscordIdentityLock: async (_id: string, fn: () => Promise<unknown>) => fn(), withDiscordRequestDeadline: async (_ms:number, fn:()=>Promise<unknown>)=>fn(), discordIdentitySignal: () => undefined }));
