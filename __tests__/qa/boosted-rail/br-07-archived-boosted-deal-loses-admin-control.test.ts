/**
 * boosted-rail-07 — archiveCampaign leaves fulfilment=BOOSTED with archivedAt set, and campaignConnectMode
 * returns CREATOR_CONNECTED for that shape, so the creator can detach/re-point the partner's handles the moment
 * the deal is archived. Black-box repro: POST /api/campaigns/<boosted>/archive as the creator → DELETE
 * /api/campaigns/<id>/accounts/<partnerHandle> → 200 (was 403 ADMIN_CONTROLLED a second earlier).
 */
import { describe, it, expect } from "vitest";
import { campaignConnectMode } from "@/lib/connected-account/admin-connect-policy";

describe("boosted-rail-07: an archived boosted deal is still admin-controlled", () => {
  it("keeps ADMIN_CONTROLLED while fulfilment is BOOSTED, archived or not", () => {
    const live = campaignConnectMode({ fulfilment: "BOOSTED", archivedAt: null } as any);
    const archived = campaignConnectMode({ fulfilment: "BOOSTED", archivedAt: new Date("2026-09-05T00:00:00Z") } as any);
    expect(live).toBe("ADMIN_CONTROLLED");
    expect(archived).toBe("ADMIN_CONTROLLED");
  });
});
