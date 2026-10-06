import { describe, expect, it } from "vitest";
import { swelloCreatorsSchema } from "../types";

// Production, 2026-10-06: Swello started returning a `snapchat` account for one
// creator. The strict platform enum rejected the WHOLE /v1/creators response,
// so every account-sync tick failed ("invalid_response (read_failed)") and
// auto-link, receipt and stuck-schedule reconciliation stopped for every
// boosted deal. A platform Ripple does not post to must be skipped, not fatal.
const acct = (id: number, platform: string, extra: Record<string, unknown> = {}) => ({
  id, username: `u${id}`, platform, schedulable: true, unschedulable_reason: null, facebook_linked: false, ...extra,
});
const envelope = (accounts: unknown[], unassigned: unknown[] = []) => ({
  data: { creators: [{ id: 33, name: "c", status: "active", accounts }], unassigned_accounts: unassigned },
});

describe("swelloCreatorsSchema: unsupported platforms", () => {
  it("skips an account on a platform Ripple does not post to, and keeps the rest", () => {
    const parsed = swelloCreatorsSchema.parse(envelope([acct(717, "tiktok"), acct(900, "snapchat"), acct(718, "instagram")], [acct(901, "snapchat")]));
    expect(parsed.data.creators[0].accounts.map(a => a.id)).toEqual([717, 718]);
    expect(parsed.data.unassigned_accounts).toEqual([]);
  });

  it("still rejects a malformed account on a SUPPORTED platform", () => {
    const r = swelloCreatorsSchema.safeParse(envelope([acct(717, "tiktok", { schedulable: "yes" })]));
    expect(r.success).toBe(false);
  });

  it("is idempotent: re-parsing an already filtered snapshot changes nothing", () => {
    const once = swelloCreatorsSchema.parse(envelope([acct(717, "tiktok"), acct(900, "snapchat")]));
    expect(swelloCreatorsSchema.parse(once)).toEqual(once);
  });
});
