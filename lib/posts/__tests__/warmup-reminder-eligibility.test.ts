import { describe, expect, it } from "vitest";
import { warmupReminderAccounts } from "../warmup-reminder-eligibility";

const account = { platform: "INSTAGRAM", username: "native", provider: "POST_FOR_ME", userId: "u", campaignId: "c", disconnectedAt: null };
const post = { userId: "u", campaignId: "c", status: "SCHEDULED", premiumRail: false, publishTransport: null, publishHandoff: null, targets: [{ connectedAccount: account }] };
describe("warmup reminder eligibility", () => {
  it("keeps native posts even when their campaign is Boosted", () => {
    expect(warmupReminderAccounts({ ...post, campaign: { fulfilment: "BOOSTED" } })).toEqual([account]);
  });
  it("keeps the owner's unattached native account targeted by a campaign post", () => {
    const unattached = { ...account, campaignId: null };
    expect(warmupReminderAccounts({ ...post, targets: [{ connectedAccount: unattached }] })).toEqual([unattached]);
  });
  it.each([{ premiumRail: true }, { publishTransport: "SWELLO" }, { publishHandoff: "SHEET_WRITTEN" }, { status: "PUBLISHED" }])("rejects provider-owned or stale posts %j", change => {
    expect(warmupReminderAccounts({ ...post, ...change })).toEqual([]);
  });
  it("filters mixed partner, Facebook, disconnected and foreign targets, and dedupes native accounts", () => {
    const targets = [account, account, { ...account, provider: "PARTNER" }, { ...account, platform: "FACEBOOK" }, { ...account, userId: "other" }, { ...account, disconnectedAt: new Date() }].map(connectedAccount => ({ connectedAccount }));
    expect(warmupReminderAccounts({ ...post, targets })).toEqual([account]);
  });
  it("fails closed for missing post", () => expect(warmupReminderAccounts(null)).toEqual([]));
});
