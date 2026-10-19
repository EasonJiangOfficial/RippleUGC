import { describe, expect, it } from "vitest";
import { swelloCreatorsSchema } from "../types";
import live from "./fixtures/swello-live-2026-10-19.json";

// Production, 2026-10-06: Swello started returning an account on a platform
// Ripple did not support (then `snapchat`). The strict platform enum rejected
// the WHOLE /v1/creators response, so every account-sync tick failed
// ("invalid_response (read_failed)") and auto-link, receipt and stuck-schedule
// reconciliation stopped for every boosted deal. A platform Ripple does not
// post to must be skipped, not fatal. Snapchat is supported since 2026-10-18,
// so the unknown fixture is an invented platform.
const acct = (id: number, platform: string, extra: Record<string, unknown> = {}) => ({
  id, username: `u${id}`, platform, schedulable: true, unschedulable_reason: null, facebook_linked: false, ...extra,
});
const envelope = (accounts: unknown[], unassigned: unknown[] = []) => ({
  data: { creators: [{ id: 33, name: "c", status: "active", accounts }], unassigned_accounts: unassigned },
});

describe("swelloCreatorsSchema: unsupported platforms", () => {
  it("skips an account on a platform Ripple does not post to, and keeps the rest", () => {
    const parsed = swelloCreatorsSchema.parse(envelope([acct(717, "tiktok"), acct(900, "threads"), acct(718, "instagram")], [acct(901, "threads")]));
    expect(parsed.data.creators[0].accounts.map(a => a.id)).toEqual([717, 718]);
    expect(parsed.data.unassigned_accounts).toEqual([]);
  });

  it("still rejects a malformed account on a SUPPORTED platform", () => {
    const r = swelloCreatorsSchema.safeParse(envelope([acct(717, "tiktok", { schedulable: "yes" })]));
    expect(r.success).toBe(false);
  });

  it("is idempotent: re-parsing an already filtered snapshot changes nothing", () => {
    const once = swelloCreatorsSchema.parse(envelope([acct(717, "tiktok"), acct(900, "threads")]));
    expect(swelloCreatorsSchema.parse(once)).toEqual(once);
  });
});

describe("swelloCreatorsSchema: the live 2026-10-19 rows", () => {
  it("keeps the snapchat account and trial_reel_eligible on Instagram rows", () => {
    const parsed = swelloCreatorsSchema.parse(envelope(live.creatorAccounts, [live.creatorAccounts[0]]));
    const accounts = parsed.data.creators[0].accounts;
    expect(accounts.map(a => [a.id, a.platform, a.trial_reel_eligible])).toEqual([
      [747, "snapchat", undefined],
      [749, "instagram", true],
      [831, "instagram", true],
      [833, "instagram", true],
      [682, "instagram", false],
      [590, "tiktok", undefined],
    ]);
    expect(accounts[0]).toMatchObject({ username: "kenthustles", facebook_linked: false, schedulable: true });
    expect(parsed.data.unassigned_accounts.map(a => a.id)).toEqual([747]);
  });

  it("accepts an Instagram row with trial_reel_eligible absent or null", () => {
    expect(swelloCreatorsSchema.safeParse(envelope([acct(1, "instagram"), acct(2, "instagram", { trial_reel_eligible: null })])).success).toBe(true);
  });

  it.each(["yes", "true", 1])("a malformed trial_reel_eligible (%j) reads as not eligible and never sinks the whole sync", value => {
    const parsed = swelloCreatorsSchema.safeParse(envelope([acct(1, "instagram", { trial_reel_eligible: value }), acct(2, "instagram", { trial_reel_eligible: true })]));
    expect(parsed.success).toBe(true);
    expect(parsed.data!.data.creators[0].accounts.map(a => a.trial_reel_eligible)).toEqual([null, true]);
  });
});
