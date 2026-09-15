import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  payload: vi.fn(),
}));

vi.mock("@/lib/admin-auth", () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock("@/lib/admin/credit-plan-economics", () => ({
  creditCalculatorEconomicsPayload: mocks.payload,
}));

import { GET } from "../route";

describe("GET /api/admin/credit-calculator", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns the full-admin guard response without exposing economics", async () => {
    const denied = new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
    mocks.requireAdmin.mockResolvedValue({ userId: null, error: denied });

    expect(await GET()).toBe(denied);
    expect(mocks.payload).not.toHaveBeenCalled();
    expect(mocks.requireAdmin).toHaveBeenCalledWith();
  });

  it("returns protected economics without cache for a full admin", async () => {
    const payload = { directCosts: { premiumPostDestinationCents: 20 } };
    mocks.requireAdmin.mockResolvedValue({ userId: "admin", error: null });
    mocks.payload.mockReturnValue(payload);

    const response = await GET();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual(payload);
  });
});
