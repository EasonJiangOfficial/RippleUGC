/**
 * `GET /api/credits/balance` never reports `unlimited` inside a "View as".
 *
 * A full-admin community leader viewing a creator would otherwise see their
 * OWN "Unlimited / Included for admins" on the creator's render (sidebar, cost
 * notes, BoostCampaignPanel). Same rule as `impersonationViewPlanStatus`
 * (`creditUnlimited: false`). The route still serves only the session user.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.fn();
const exempt = vi.fn(async (_userId: string) => true);
const acting = vi.fn(async (_userId: string) => ({ impersonating: false }));

vi.mock("@/lib/editor/creator-session", () => ({ requireCreatorWithPlan: () => session() }));
vi.mock("@/lib/credits/debit", () => ({ isCreditExempt: (id: string) => exempt(id) }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: (id: string) => acting(id) }));
vi.mock("@/lib/credits/account", () => ({ getCreditBalance: async () => { throw new Error("an unmetered user must never read a balance"); } }));

import { GET } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  session.mockResolvedValue({ userId: "admin", plan: "MAX", creditMetered: false, trialFunded: false, error: null });
});

describe("balance · unlimited is the session admin's own, never a viewed creator's", () => {
  it("a plain full-admin session still reads unlimited", async () => {
    expect(await (await GET()).json()).toEqual({ metered: false, unlimited: true, plan: "MAX" });
    expect(acting).toHaveBeenCalledWith("admin");
  });

  it("a full-admin leader viewing a creator gets NO unlimited flag", async () => {
    acting.mockResolvedValueOnce({ impersonating: true });
    const body = await (await GET()).json();
    expect(body).toEqual({ metered: false, plan: "MAX" });
    expect(body).not.toHaveProperty("unlimited");
  });

  it("a non-exempt unmetered user never consults the view-as cookie", async () => {
    exempt.mockResolvedValueOnce(false);
    session.mockResolvedValueOnce({ userId: "lite", plan: "LITE", creditMetered: false, trialFunded: false, error: null });
    expect(await (await GET()).json()).toEqual({ metered: false, plan: "LITE" });
    expect(acting).not.toHaveBeenCalled();
  });
});
