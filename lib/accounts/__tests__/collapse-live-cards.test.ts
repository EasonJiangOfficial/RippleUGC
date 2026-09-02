/**
 * collapseLiveAccountCards — two live ConnectedAccount rows for the same
 * platform + handle must paint as ONE card, and the survivor must be the
 * usable credential (`isAccountTokenExpired` would call it live).
 */
import { describe, it, expect } from "vitest";
import {
  collapseLiveAccountCards,
  groupLiveAccountCards,
} from "@/lib/accounts/collapse-live-cards";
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

  /**
   * `userId` was optional, and `groupKey` fell back to `""` when it was
   * absent. No caller omitted it, but nothing STOPPED one: a multi-user
   * caller that forgot `userId: true` in its Prisma select would have merged
   * two creators' identically-handled accounts into a single card, silently.
   * The guard is the TYPE, not a runtime throw — this must fail to compile,
   * so `npx tsc --noEmit` is what actually enforces it.
   */
  it("requires userId at the type level, so the hazard cannot be written", () => {
    const withoutOwner = {
      id: "acc-1",
      platform: "INSTAGRAM",
      username: "quadtradewayz",
      provider: "POST_FOR_ME",
      tokenExpiresAt: null,
      needsReauthAt: null,
    };
    // @ts-expect-error userId is REQUIRED — a caller that forgets to select it
    // must be rejected by tsc rather than merging two creators at runtime.
    const bad: LiveAccountCard = withoutOwner;
    expect(bad.id).toBe("acc-1");
  });

  it("picks the same survivor whichever order the DB returned the rows in", () => {
    // Fully tied: same usability, same non-retired provider. Callers order by
    // `platform` alone, which is not a total order, so "first wins" left the
    // survivor arbitrary between two equal rows.
    const a = row({ id: "acc-a", provider: "POST_FOR_ME" });
    const b = row({ id: "acc-b", provider: "POST_FOR_ME" });
    expect(collapseLiveAccountCards([a, b])[0].id).toBe(
      collapseLiveAccountCards([b, a])[0].id,
    );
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

/**
 * A collapsed card HIDES rows, it does not retire them. Every hidden row
 * still owns PlatformPosts, so per-account roll-ups and refresh loops need
 * the whole group — see ticket 384bf947, where the pay-cycle roster read
 * only the survivor and reported views as fresher than their basis.
 */
describe("groupLiveAccountCards", () => {
  it("returns the winner first, then every row it hides", () => {
    const groups = groupLiveAccountCards([
      row({ id: "outstand", provider: "OUTSTAND" }),
      row({ id: "pfm", provider: "POST_FOR_ME" }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].card.id).toBe("pfm");
    expect(groups[0].memberIds).toEqual(["pfm", "outstand"]);
  });

  it("a lone row is its own single-member group", () => {
    const groups = groupLiveAccountCards([row({ id: "pfm" })]);
    expect(groups[0].memberIds).toEqual(["pfm"]);
  });

  it("never merges rows across creators, platforms, or handles", () => {
    const groups = groupLiveAccountCards([
      row({ id: "a" }),
      row({ id: "b", userId: "creator-2" }),
      row({ id: "c", platform: "TIKTOK" }),
      row({ id: "d", username: "someone_else" }),
    ]);
    expect(groups.map((g) => g.memberIds)).toEqual([["a"], ["b"], ["c"], ["d"]]);
  });

  it("collapseLiveAccountCards is exactly the winners of these groups", () => {
    const rows = [
      row({ id: "outstand", provider: "OUTSTAND" }),
      row({ id: "pfm", provider: "POST_FOR_ME" }),
      row({ id: "tt", platform: "TIKTOK" }),
    ];
    expect(collapseLiveAccountCards(rows).map((c) => c.id)).toEqual(
      groupLiveAccountCards(rows).map((g) => g.card.id),
    );
  });
});
