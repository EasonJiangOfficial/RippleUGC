/**
 * Admin handle bind vs creator read-only.
 *
 * Admins bind token-less partner handles on BOOSTED campaigns. Creators
 * cannot attach, move, or detach those handles. A NORMAL campaign stays
 * the creator's to connect.
 */
import { describe, expect, it } from "vitest";

import {
  ADMIN_CONTROLLED_CONNECT_CONDITIONS,
  ADMIN_CONTROLLED_CONNECT_MESSAGE,
  CAMPAIGN_CONNECT_MODE,
  campaignConnectMode,
  isAdminControlledConnect,
  NOT_ADMIN_CONTROLLED_MESSAGE,
} from "@/lib/connected-account/admin-connect-policy";
import { refuseAdminControlledCampaignWrite } from "@/lib/connected-account/campaign-bind-guard";
import { BOOSTED_CAMPAIGN_WHERE } from "@/lib/plan/boosted-campaigns";
import { hasApiRail } from "@/lib/connected-account/rails";

type CampaignRow = {
  id: string;
  fulfilment?: string | null;
  archivedAt?: Date | null;
  masterCampaignId?: string | null;
};

/**
 * `accounts` maps a ConnectedAccount id to its `accessToken`. The DEFAULT for an
 * unknown id is `""` — a token-less PARTNER handle — so every assertion written
 * before the 2026-08-29 narrowing keeps meaning exactly what it meant: those
 * cases are about the partner's accounts, which are still admin-only.
 */
function reader(rows: CampaignRow[], accounts: Record<string, string> = {}) {
  return {
    campaign: {
      findMany: async () => rows,
    },
    connectedAccount: {
      findUnique: async (args: unknown) => {
        const id = (args as { where?: { id?: string } } | undefined)?.where?.id;
        return { accessToken: id && id in accounts ? accounts[id] : "" };
      },
    },
  };
}

/** A token-less partner handle — the set an admin owns. */
const PARTNER_ACCOUNT = "acct-partner";
/** The creator's own OAuth account — the normal-posting set. */
const OAUTH_ACCOUNT = "acct-oauth";
const OAUTH: Record<string, string> = { [OAUTH_ACCOUNT]: "encrypted-token" };

describe("policy polarity", () => {
  it("BOOSTED ⇒ admin-controlled; NORMAL ⇒ creator-connected", () => {
    expect(campaignConnectMode({ fulfilment: "BOOSTED" })).toBe(
      CAMPAIGN_CONNECT_MODE.ADMIN_CONTROLLED,
    );
    expect(campaignConnectMode({ fulfilment: "NORMAL" })).toBe(
      CAMPAIGN_CONNECT_MODE.CREATOR_CONNECTED,
    );
  });

  it("the connect policy and the billing WHERE agree key-for-key", () => {
    expect([...ADMIN_CONTROLLED_CONNECT_CONDITIONS].sort()).toEqual(
      Object.keys(BOOSTED_CAMPAIGN_WHERE).sort(),
    );
  });

  it("creator copy and admin copy are different sentences", () => {
    expect(ADMIN_CONTROLLED_CONNECT_MESSAGE).toMatch(/boosted campaign/i);
    expect(NOT_ADMIN_CONTROLLED_MESSAGE).toMatch(/not boosted/i);
    expect(ADMIN_CONTROLLED_CONNECT_MESSAGE).not.toBe(NOT_ADMIN_CONTROLLED_MESSAGE);
  });
});

describe("creator cannot write a boosted campaign's account bind", () => {
  it("detach (null target) still refuses when the CURRENT campaign is boosted", async () => {
    const refusal = await refuseAdminControlledCampaignWrite(
      ["camp-boosted", null],
      PARTNER_ACCOUNT,
      reader([{ id: "camp-boosted", fulfilment: "BOOSTED" }]),
    );
    expect(refusal).toEqual({
      campaignId: "camp-boosted",
      message: ADMIN_CONTROLLED_CONNECT_MESSAGE,
    });
  });

  it("moving a handle FROM boosted TO normal refuses — both ends are checked", async () => {
    const refusal = await refuseAdminControlledCampaignWrite(
      ["camp-boosted", "camp-normal"],
      PARTNER_ACCOUNT,
      reader([
        { id: "camp-boosted", fulfilment: "BOOSTED" },
        { id: "camp-normal", fulfilment: "NORMAL" },
      ]),
    );
    expect(refusal?.campaignId).toBe("camp-boosted");
  });

  it("moving a handle FROM normal TO boosted also refuses", async () => {
    const refusal = await refuseAdminControlledCampaignWrite(
      ["camp-normal", "camp-boosted"],
      PARTNER_ACCOUNT,
      reader([
        { id: "camp-normal", fulfilment: "NORMAL" },
        { id: "camp-boosted", fulfilment: "BOOSTED" },
      ]),
    );
    expect(refusal?.campaignId).toBe("camp-boosted");
  });

  it("a creator may still bind on a NORMAL campaign", async () => {
    const refusal = await refuseAdminControlledCampaignWrite(
      ["camp-normal", "camp-other-normal"],
      PARTNER_ACCOUNT,
      reader([
        { id: "camp-normal", fulfilment: "NORMAL" },
        { id: "camp-other-normal", fulfilment: "NORMAL" },
      ]),
    );
    expect(refusal).toBeNull();
  });

  // ═══ THE SECOND ACCOUNT SET (owner 2026-08-29) ═════════════════════════
  // A boosted deal now carries TWO sets: the partner's admin-set handles AND
  // the creator's own OAuth accounts for the normal rail. The refusal narrowed
  // from "this campaign is boosted" to "this ACCOUNT is the partner's".

  it("a creator MAY bind their OWN OAuth account to a boosted deal", async () => {
    const refusal = await refuseAdminControlledCampaignWrite(
      ["camp-boosted"],
      OAUTH_ACCOUNT,
      reader([{ id: "camp-boosted", fulfilment: "BOOSTED" }], OAUTH),
    );
    expect(refusal).toBeNull();
  });

  it("a creator may NOT touch a PARTNER handle on the same boosted deal", async () => {
    const refusal = await refuseAdminControlledCampaignWrite(
      ["camp-boosted"],
      PARTNER_ACCOUNT,
      reader([{ id: "camp-boosted", fulfilment: "BOOSTED" }], OAUTH),
    );
    expect(refusal?.campaignId).toBe("camp-boosted");
  });

  it("an UNPROVEN account (null) still refuses — missing evidence is not consent", async () => {
    const refusal = await refuseAdminControlledCampaignWrite(
      ["camp-boosted"],
      null,
      reader([{ id: "camp-boosted", fulfilment: "BOOSTED" }], OAUTH),
    );
    expect(refusal?.campaignId).toBe("camp-boosted");
  });

  it("an unreadable account refuses — it does NOT fail open like the campaign read", async () => {
    const refusal = await refuseAdminControlledCampaignWrite(
      ["camp-boosted"],
      OAUTH_ACCOUNT,
      {
        campaign: { findMany: async () => [{ id: "camp-boosted", fulfilment: "BOOSTED" }] },
        connectedAccount: {
          findUnique: async () => {
            throw new Error("P2022");
          },
        },
      },
    );
    expect(refusal?.campaignId).toBe("camp-boosted");
  });

  it("the account is read ONLY on the admin-controlled branch — never on a normal deal", async () => {
    let accountReads = 0;
    const refusal = await refuseAdminControlledCampaignWrite(
      ["camp-normal"],
      OAUTH_ACCOUNT,
      {
        campaign: { findMany: async () => [{ id: "camp-normal", fulfilment: "NORMAL" }] },
        connectedAccount: {
          findUnique: async () => {
            accountReads += 1;
            return { accessToken: "tok" };
          },
        },
      },
    );
    expect(refusal).toBeNull();
    // 195 production campaigns are NORMAL. This must cost them nothing.
    expect(accountReads).toBe(0);
  });

  it("an empty id list is allowed (nothing to check)", async () => {
    expect(
      await refuseAdminControlledCampaignWrite([null, undefined, ""], PARTNER_ACCOUNT),
    ).toBeNull();
  });

  it("a DB throw fails closed to NORMAL — the new power is denied, the old path stays open", async () => {
    const refusal = await refuseAdminControlledCampaignWrite(["camp-x"], PARTNER_ACCOUNT, {
      connectedAccount: { findUnique: async () => ({ accessToken: "" }) },
      campaign: {
        findMany: async () => {
          throw new Error("P2022 fulfilment column missing");
        },
      },
    });
    expect(refusal).toBeNull();
  });
});

describe("the handle an admin binds has no API rail", () => {
  it("a token-less partner handle is not an API account", () => {
    expect(
      hasApiRail({
        accessToken: "",
        provider: "PARTNER",
        platform: "INSTAGRAM",
      }),
    ).toBe(false);
  });

  it("archived boosted campaigns are not admin-controlled — bind power dies with the boost", () => {
    expect(
      isAdminControlledConnect({
        fulfilment: "BOOSTED",
        archivedAt: new Date("2026-08-01"),
      }),
    ).toBe(false);
  });
});
