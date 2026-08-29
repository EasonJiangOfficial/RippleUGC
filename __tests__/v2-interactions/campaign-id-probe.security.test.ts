/**
 * Authz: a creator cannot probe other people's campaign IDs, and cannot
 * strip admin partner handles by guessing a boosted id.
 *
 * `boostCampaign` answers PLAN_NOT_ELIGIBLE before any campaign read for
 * ineligible plans. `refuseAdminControlledCampaignWrite` looks up by id;
 * a missing row must not look different from "allowed then ownership fails".
 */
import { describe, expect, it } from "vitest";

import { ADMIN_CONTROLLED_CONNECT_MESSAGE } from "@/lib/connected-account/admin-connect-policy";
import { refuseAdminControlledCampaignWrite } from "@/lib/connected-account/campaign-bind-guard";
import { isExternalHandoffPlan } from "@/lib/plan/publish-routing";
import { quoteCampaignBoost } from "@/lib/plan/boosted-campaigns";

type CampaignRow = {
  id: string;
  fulfilment?: string | null;
  archivedAt?: Date | null;
  masterCampaignId?: string | null;
};

function reader(rows: CampaignRow[]) {
  return {
    campaign: {
      findMany: async (args: unknown) => {
        const ids =
          (args as { where?: { id?: { in?: string[] } } } | undefined)?.where?.id
            ?.in ?? [];
        return rows.filter((r) => ids.includes(r.id));
      },
    },
    connectedAccount: {
      // Token-less partner handle: the probe suite is about which campaign ids
      // leak, not about the two account sets, so it keeps the refusing arm.
      findUnique: async () => ({ accessToken: "" }),
    },
  };
}

describe("LITE cannot tell a real campaign id from a fake one via the boost quote", () => {
  it("LITE is ineligible for every campaign id — the quote does not take an id", () => {
    expect(isExternalHandoffPlan("LITE")).toBe(false);
    const missing = quoteCampaignBoost("LITE", 0);
    const someoneElses = quoteCampaignBoost("LITE", 99);
    expect(missing.eligible).toBe(false);
    expect(someoneElses.eligible).toBe(false);
    expect(missing.chargeCredits).toBe(someoneElses.chargeCredits);
  });
});

describe("creator bind probe via other people's campaign ids", () => {
  it("a missing campaign id is allowed at this layer (ownership fails later) — same as an empty read", async () => {
    const missing = await refuseAdminControlledCampaignWrite(
      ["camp-does-not-exist"],
      "acct-partner",
      reader([]),
    );
    expect(missing).toBeNull();
  });

  it("someone else's BOOSTED campaign refuses ADMIN_CONTROLLED — that is a bind refusal, not a found/not-found leak on the boost quote", async () => {
    const refusal = await refuseAdminControlledCampaignWrite(
      ["camp-other-boosted"],
      "acct-partner",
      reader([{ id: "camp-other-boosted", fulfilment: "BOOSTED" }]),
    );
    expect(refusal?.message).toBe(ADMIN_CONTROLLED_CONNECT_MESSAGE);
    expect(refusal?.campaignId).toBe("camp-other-boosted");
  });

  it("someone else's NORMAL campaign is not admin-controlled here — ownership is a later check", async () => {
    const refusal = await refuseAdminControlledCampaignWrite(
      ["camp-other-normal"],
      "acct-partner",
      reader([{ id: "camp-other-normal", fulfilment: "NORMAL" }]),
    );
    expect(refusal).toBeNull();
  });

  it("guessing a boosted id cannot be used to DETACH (null target still refuses)", async () => {
    const refusal = await refuseAdminControlledCampaignWrite(
      ["camp-other-boosted", null],
      "acct-partner",
      reader([{ id: "camp-other-boosted", fulfilment: "BOOSTED" }]),
    );
    expect(refusal?.campaignId).toBe("camp-other-boosted");
  });
});
