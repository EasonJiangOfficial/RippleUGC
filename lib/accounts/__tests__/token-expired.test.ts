/**
 * `isAccountTokenExpired` — the ONE "is this stored credential dead?" answer.
 *
 * It was lifted, character for character, out of app/api/accounts/route.ts and
 * app/api/campaigns/[id]/route.ts when a THIRD surface (the campaigns LIST
 * route, which feeds the composer's publishing targets) needed it. Three
 * routes now answer "can this publish?" from this one expression, and until
 * now nothing tested the expression itself — only two of its callers, and
 * neither of them at a boundary.
 *
 * The boundaries that matter and are easy to lose in a refactor:
 *   - POST_FOR_ME rows carry a NULL `tokenExpiresAt` (PFM refreshes its own
 *     token), so expiry is meaningless there and `needsReauthAt` is the honest
 *     signal. A PFM row must stay healthy even with an ANCIENT expiry set.
 *   - TikTok access tokens expire every 24h, so a direct TikTok row gets a 24h
 *     grace window — one refresh cycle — before it is called dead.
 *   - That window keys off `platform.toUpperCase()`; the column is upper-case
 *     today, and a lower-case producer must not silently lose the grace.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { addHours, subHours, subMinutes } from "date-fns";
import { isAccountTokenExpired } from "@/lib/accounts/token-expired";

const NOW = new Date("2026-08-20T12:00:00.000Z");

type Account = Parameters<typeof isAccountTokenExpired>[0];

function account(overrides: Partial<Account> = {}): Account {
  return {
    provider: "POST_FOR_ME",
    platform: "INSTAGRAM",
    tokenExpiresAt: null,
    needsReauthAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("POST_FOR_ME — needsReauthAt is the only signal", () => {
  it("is healthy with no reauth stamp, however old the expiry column is", () => {
    expect(
      isAccountTokenExpired(
        account({ tokenExpiresAt: new Date("2020-01-01T00:00:00.000Z") }),
      ),
    ).toBe(false);
  });

  it("is dead once the publish path stamps needsReauthAt", () => {
    expect(
      isAccountTokenExpired(account({ needsReauthAt: subMinutes(NOW, 1) })),
    ).toBe(true);
  });

  it("is dead on a reauth stamp even with a FUTURE expiry", () => {
    expect(
      isAccountTokenExpired(
        account({
          needsReauthAt: subMinutes(NOW, 1),
          tokenExpiresAt: addHours(NOW, 72),
        }),
      ),
    ).toBe(true);
  });
});

describe("direct providers — a real expiry", () => {
  it("is healthy with no expiry recorded at all", () => {
    expect(isAccountTokenExpired(account({ provider: "META_DIRECT" }))).toBe(
      false,
    );
  });

  it("is dead one minute past expiry", () => {
    expect(
      isAccountTokenExpired(
        account({
          provider: "META_DIRECT",
          tokenExpiresAt: subMinutes(NOW, 1),
        }),
      ),
    ).toBe(true);
  });

  it("is healthy AT the expiry instant — the boundary is strictly before", () => {
    expect(
      isAccountTokenExpired(
        account({ provider: "META_DIRECT", tokenExpiresAt: NOW }),
      ),
    ).toBe(false);
  });

  it("ignores a needsReauthAt stamp it does not own", () => {
    expect(
      isAccountTokenExpired(
        account({
          provider: "YOUTUBE_DIRECT",
          platform: "YOUTUBE",
          needsReauthAt: subHours(NOW, 5),
        }),
      ),
    ).toBe(false);
  });
});

describe("direct TikTok — a 24h grace window, one refresh cycle", () => {
  const tiktok = (tokenExpiresAt: Date, platform = "TIKTOK") =>
    isAccountTokenExpired(
      account({ provider: "TIKTOK_DIRECT", platform, tokenExpiresAt }),
    );

  it("holds a token that expired 23h ago — inside the window", () => {
    expect(tiktok(subHours(NOW, 23))).toBe(false);
  });

  it("still holds it at exactly 24h — the window closes strictly after", () => {
    expect(tiktok(subHours(NOW, 24))).toBe(false);
  });

  it("calls it dead at 25h", () => {
    expect(tiktok(subHours(NOW, 25))).toBe(true);
  });

  it("applies the window case-insensitively", () => {
    expect(tiktok(subHours(NOW, 23), "tiktok")).toBe(false);
    expect(tiktok(subHours(NOW, 25), "tiktok")).toBe(true);
  });

  it("does NOT extend the window to a non-TikTok platform", () => {
    expect(
      isAccountTokenExpired(
        account({
          provider: "META_DIRECT",
          platform: "INSTAGRAM",
          tokenExpiresAt: subHours(NOW, 23),
        }),
      ),
    ).toBe(true);
  });

  it("gives a TikTok row on POST_FOR_ME no expiry opinion at all", () => {
    expect(
      isAccountTokenExpired(
        account({ platform: "TIKTOK", tokenExpiresAt: subHours(NOW, 500) }),
      ),
    ).toBe(false);
  });
});

/**
 * THE BLIND SPOT (2026-08-20). OUTSTAND stores a placeholder token exactly
 * like POST_FOR_ME does, so `tokenExpiresAt` is null for it too. While line 29
 * read `provider === "POST_FOR_ME"` an Outstand row fell through to the
 * expiry branch, found nothing, and reported HEALTHY — green badge, still
 * selectable in the composer, failing only at publish time. Nine live accounts
 * were in that state. The Outstand reconciler genuinely stamped
 * `needsReauthAt` from the `account.token_expired` webhook and nothing read
 * it. That whole provider — client, OAuth routes, webhook, cron — was deleted
 * in PR #1509; only its ConnectedAccount rows survive, and this file locks
 * down the rule that keeps them reading as dead.
 */
describe("OUTSTAND — retired, so every row is dead", () => {
  const outstand = (overrides: Partial<Account> = {}) =>
    isAccountTokenExpired(account({ provider: "OUTSTAND", ...overrides }));

  it("is dead once the Outstand webhook stamps needsReauthAt", () => {
    expect(outstand({ needsReauthAt: subMinutes(NOW, 1) })).toBe(true);
  });

  it("is dead on a reauth stamp even with a FUTURE expiry column", () => {
    expect(
      outstand({
        needsReauthAt: subMinutes(NOW, 1),
        tokenExpiresAt: addHours(NOW, 72),
      }),
    ).toBe(true);
  });

  /**
   * RETIRED, NOT MERELY UNOBSERVED (2026-08-20). These three used to expect
   * `false` — the row waited for an OBSERVED failure like any other
   * placeholder-token provider. Outstand is no longer a publishing provider
   * and its code is being removed, so an unflagged OUTSTAND row is not
   * "healthy so far", it is dead and its owner has to reconnect before the
   * removal lands. Flipping these is the whole point of the change; do not
   * flip them back without un-retiring the provider.
   */
  it("is dead with NO reauth stamp at all — the provider is retired", () => {
    expect(outstand()).toBe(true);
  });

  it("is dead however old or absent the expiry column is", () => {
    expect(
      outstand({ tokenExpiresAt: new Date("2020-01-01T00:00:00.000Z") }),
    ).toBe(true);
    expect(outstand({ tokenExpiresAt: addHours(NOW, 72) })).toBe(true);
  });

  it("gets no TikTok grace window — retirement outranks the column", () => {
    expect(
      outstand({ platform: "TIKTOK", tokenExpiresAt: subHours(NOW, 500) }),
    ).toBe(true);
    expect(
      outstand({
        platform: "TIKTOK",
        tokenExpiresAt: subHours(NOW, 500),
        needsReauthAt: subMinutes(NOW, 1),
      }),
    ).toBe(true);
  });

  /**
   * The 503-account regression guard. Retiring OUTSTAND must not leak into
   * the LIVE aggregator: a healthy POST_FOR_ME row still reports healthy, or
   * every creator on the current provider gets a banner they cannot act on.
   */
  it("does NOT drag the live aggregator down with it", () => {
    expect(
      isAccountTokenExpired(account({ provider: "POST_FOR_ME" })),
    ).toBe(false);
    expect(
      isAccountTokenExpired(
        account({ provider: "POST_FOR_ME", tokenExpiresAt: subHours(NOW, 500) }),
      ),
    ).toBe(false);
  });
});
