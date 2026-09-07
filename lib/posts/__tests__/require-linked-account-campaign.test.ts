/**
 * Tests for lib/posts/require-linked-account-campaign.ts — THE ACCOUNTS GATE.
 *
 * Owner, 2026-08-14: "if theres no connected accounts obviously dont allow
 * posting or planning, there need to be at least 1 camapign with linked
 * accounts."
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const countMock = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: { connectedAccount: { count: (...a: unknown[]) => countMock(...a) } },
}));

import {
  hasLinkedAccountCampaign,
  requireLinkedAccountCampaign,
  LINKED_ACCOUNT_CAMPAIGN_REFUSAL,
} from "@/lib/posts/require-linked-account-campaign";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("hasLinkedAccountCampaign", () => {
  it("is false when the user has NO campaign with a linked account", async () => {
    countMock.mockResolvedValue(0);
    await expect(hasLinkedAccountCampaign("u1")).resolves.toBe(false);
  });

  it("is true when at least one campaign has a live linked account", async () => {
    countMock.mockResolvedValue(1);
    await expect(hasLinkedAccountCampaign("u1")).resolves.toBe(true);
  });

  /**
   * THE PRECONDITION IS THE JOIN — the query itself, not two separate
   * counts. Assert the WHERE clause actually requires all three: live
   * (disconnectedAt: null), LINKED (campaignId not null), and the campaign
   * itself not archived. A regression that "simplifies" this to counting
   * campaigns OR accounts independently would still pass a looser query
   * shape check, so this pins the exact predicate.
   */
  it("queries the JOIN — live account, linked to a non-archived campaign", async () => {
    countMock.mockResolvedValue(0);
    await hasLinkedAccountCampaign("u1");
    expect(countMock).toHaveBeenCalledWith({
      where: {
        userId: "u1",
        disconnectedAt: null,
        campaignId: { not: null },
        campaign: { archivedAt: null },
      },
    });
  });
});

describe("requireLinkedAccountCampaign", () => {
  it("returns null (passes) when the gate is satisfied", async () => {
    countMock.mockResolvedValue(1);
    const result = await requireLinkedAccountCampaign("u1");
    expect(result).toBeNull();
  });

  it("returns a 403 with an actionable message and a next-step link when refused", async () => {
    countMock.mockResolvedValue(0);
    const result = await requireLinkedAccountCampaign("u1");
    expect(result).not.toBeNull();
    expect(result!.status).toBe(403);
    const body = await result!.json();
    expect(body).toEqual(LINKED_ACCOUNT_CAMPAIGN_REFUSAL);
    // The refusal must say what to do next, not dead-end.
    expect(body.error).toMatch(/campaign with a connected account/i);
    expect(body.nextHref).toBe("/campaigns");
  });
});
