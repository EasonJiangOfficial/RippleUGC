/**
 * collapseLiveAccountCards — two live ConnectedAccount rows for the same
 * platform + handle must paint as ONE card, and the survivor must be the
 * usable credential (`isAccountTokenExpired` would call it live).
 */
import { describe, it, expect } from "vitest";
import { collapseLiveAccountCards } from "@/lib/accounts/collapse-live-cards";
import type { LiveAccountCard } from "@/lib/accounts/collapse-live-cards";

function row(overrides: Partial<LiveAccountCard> = {}): LiveAccountCard {
  return {
    id: "acc-1",
    platform: "INSTAGRAM",
    username: "quadtradewayz",
    provider: "POST_FOR_ME",
    tokenExpiresAt: null,
    needsReauthAt: null,
    userId: "creator-1",
    ...overrides,
  };
}

describe("collapseLiveAccountCards", () => {
  it("collapses two live rows with the same platform + handle into one card", () => {
    const cards = collapseLiveAccountCards([
      row({ id: "outstand", provider: "OUTSTAND" }),
      row({ id: "pfm", provider: "POST_FOR_ME" }),
    ]);
    expect(cards).toHaveLength(1);
  });

  it("keeps the usable credential, not the retired Outstand row", () => {
    const cards = collapseLiveAccountCards([
      row({ id: "outstand", provider: "OUTSTAND" }),
      row({ id: "pfm", provider: "POST_FOR_ME" }),
    ]);
    expect(cards[0].id).toBe("pfm");
    expect(cards[0].provider).toBe("POST_FOR_ME");
  });

  it("still keeps the usable credential when the retired row is listed second", () => {
    const cards = collapseLiveAccountCards([
      row({ id: "pfm", provider: "POST_FOR_ME" }),
      row({ id: "outstand", provider: "OUTSTAND" }),
    ]);
    expect(cards).toHaveLength(1);
    expect(cards[0].id).toBe("pfm");
  });

  it("treats case-variant and @-prefixed handles as the same account", () => {
    const cards = collapseLiveAccountCards([
      row({ id: "outstand", provider: "OUTSTAND", username: "@QuadTradeWayz" }),
      row({ id: "pfm", provider: "POST_FOR_ME", username: "quadtradewayz" }),
    ]);
    expect(cards).toHaveLength(1);
    expect(cards[0].id).toBe("pfm");
  });

  it("does not collapse different handles on the same platform", () => {
    const cards = collapseLiveAccountCards([
      row({ id: "a", username: "alice" }),
      row({ id: "b", username: "bob" }),
    ]);
    expect(cards.map((c) => c.id)).toEqual(["a", "b"]);
  });

  it("does not collapse the same handle across platforms", () => {
    const cards = collapseLiveAccountCards([
      row({ id: "ig", platform: "INSTAGRAM" }),
      row({ id: "tt", platform: "TIKTOK" }),
    ]);
    expect(cards.map((c) => c.id)).toEqual(["ig", "tt"]);
  });

  it("does not collapse the same handle belonging to two creators", () => {
    const cards = collapseLiveAccountCards([
      row({ id: "a", userId: "creator-a" }),
      row({ id: "b", userId: "creator-b" }),
    ]);
    expect(cards.map((c) => c.id)).toEqual(["a", "b"]);
  });

  it("when both credentials are dead, still prefers the non-retired provider", () => {
    const cards = collapseLiveAccountCards([
      row({ id: "outstand", provider: "OUTSTAND" }),
      row({
        id: "pfm-dead",
        provider: "POST_FOR_ME",
        needsReauthAt: new Date("2026-08-01T00:00:00Z"),
      }),
    ]);
    expect(cards).toHaveLength(1);
    expect(cards[0].id).toBe("pfm-dead");
  });

  it("between two live aggregator rows, keeps the one that is not expired", () => {
    const cards = collapseLiveAccountCards([
      row({
        id: "dead",
        provider: "POST_FOR_ME",
        needsReauthAt: new Date("2026-08-01T00:00:00Z"),
      }),
      row({ id: "live", provider: "POST_FOR_ME", needsReauthAt: null }),
    ]);
    expect(cards).toHaveLength(1);
    expect(cards[0].id).toBe("live");
  });
});
