/**
 * S4 — the converted-deal marker (owner, 2026-10-21: boosted deals are
 * "Convert + in-app prompt"). `boostEnded` is true for a NORMAL deal that was
 * boosted (boostedAt kept by the data migration), not archived, until the deal
 * has an account of its own that can post on the normal rail.
 */
import { beforeEach, expect, it, vi } from "vitest";
const findMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { connectedAccount: { findMany } } }));
import { loadBoostEndedIds, wasBoosted } from "../boost-ended";

const at = new Date("2026-09-01T00:00:00Z");
const deal = (id: string, over: Partial<{ fulfilment: string; boostedAt: Date | null; archivedAt: Date | null }> = {}) => ({
  id, fulfilment: "NORMAL", boostedAt: at, archivedAt: null, ...over,
});

beforeEach(() => findMany.mockReset().mockResolvedValue([]));

it("only a NORMAL, once-boosted, live deal is a candidate", () => {
  expect(wasBoosted(deal("a"))).toBe(true);
  expect(wasBoosted(deal("b", { boostedAt: null }))).toBe(false);
  expect(wasBoosted(deal("c", { fulfilment: "BOOSTED" }))).toBe(false);
  expect(wasBoosted(deal("d", { archivedAt: at }))).toBe(false);
});

it("flags candidates with no own account, asking Postgres for a live non-PARTNER account with a token", async () => {
  findMany.mockResolvedValue([{ campaignId: "connected" }]);
  const ids = await loadBoostEndedIds([deal("open"), deal("connected"), deal("never", { boostedAt: null })]);
  expect([...ids]).toEqual(["open"]);
  expect(findMany).toHaveBeenCalledWith({
    where: {
      campaignId: { in: ["open", "connected"] },
      disconnectedAt: null,
      provider: { not: "PARTNER" },
      accessToken: { not: "" },
    },
    select: { campaignId: true },
  });
});

it("makes no query when no deal was ever boosted", async () => {
  expect((await loadBoostEndedIds([deal("x", { boostedAt: null })])).size).toBe(0);
  expect(findMany).not.toHaveBeenCalled();
});
