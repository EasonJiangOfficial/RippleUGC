/**
 * A PARTNER (boosted / partner-managed) account must never be reported as
 * having an expired token.
 *
 * ═══ THE BUG THIS PINS ══════════════════════════════════════════════════════
 *
 * Found 2026-08-26. A creator who owned a boosted account saw
 * "Reconnect your Instagram account" on EVERY page, permanently, with no way to
 * act on it — there is nothing to reconnect.
 *
 * The chain: `ReconnectAccountsBanner` filters purely on `tokenExpired`, with
 * no exemption of its own. `tokenExpired` comes from `isAccountTokenExpired`,
 * whose support-matrix branch asks `providerSupportsPlatform("PARTNER", …)`.
 * PARTNER is deliberately ABSENT from `ProviderName` — it is not an API
 * provider at all — so the matrix answered `false`, the branch read that
 * absence as "forbidden pair", and every boosted row was called dead.
 *
 * The distinction that fixes it: a row with no API rail has no CREDENTIAL, so
 * it has nothing that can expire. "We cannot publish to this through an API" is
 * true of a boosted account by design, and is not a fault to report.
 *
 * ═══ WHY THE ORDER OF THE BRANCHES MATTERS ══════════════════════════════════
 *
 * A RETIRED provider is the opposite case and must keep returning `true`: it
 * DID hold a real credential on a rail we have since stopped using, so the
 * creator genuinely has to reconnect somewhere else. The exemption therefore
 * sits below the retired check and above the matrix check, and the last test
 * here fails if anyone reorders them.
 */
import { describe, expect, it } from "vitest";
import { isAccountTokenExpired } from "@/lib/accounts/token-expired";

/** A boosted handle: no credential, because a partner posts on the creator's behalf. */
const partnerAccount = (over: Partial<Parameters<typeof isAccountTokenExpired>[0]> = {}) => ({
  provider: "PARTNER",
  platform: "INSTAGRAM",
  tokenExpiresAt: null,
  needsReauthAt: null,
  ...over,
});

describe("a partner-managed account is not an expired account", () => {
  it("is not expired, even though no support matrix lists it", () => {
    expect(isAccountTokenExpired(partnerAccount())).toBe(false);
  });

  it("stays unexpired on every platform a boosted handle can be", () => {
    for (const platform of ["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"]) {
      expect(
        isAccountTokenExpired(partnerAccount({ platform })),
        `PARTNER/${platform} was reported expired — this is the false ` +
          `"Reconnect your account" banner returning.`,
      ).toBe(false);
    }
  });

  it("is not expired even with a stale tokenExpiresAt on the row", () => {
    // Nothing should ever write one, but a stray value must not resurrect the
    // banner: the row has no credential regardless of what the column says.
    expect(
      isAccountTokenExpired(
        partnerAccount({ tokenExpiresAt: new Date("2020-01-01T00:00:00.000Z") }),
      ),
    ).toBe(false);
  });

  it("still reports a RETIRED provider as expired — that one is a real reconnect", () => {
    // OUTSTAND was retired 2026-08-24 (subscription cancelled; every route 402s).
    // It held a genuine credential, so the creator must reconnect elsewhere.
    // If the no-API-rail exemption is ever moved above the retired check, this
    // flips to false and a real dead account starts painting healthy.
    expect(
      isAccountTokenExpired({
        provider: "OUTSTAND",
        platform: "INSTAGRAM",
        tokenExpiresAt: null,
        needsReauthAt: null,
      }),
    ).toBe(true);
  });

  it("still reports a genuinely forbidden provider/platform pair as expired", () => {
    // META_DIRECT serves INSTAGRAM only. A live META_DIRECT/TIKTOK row throws
    // PROVIDER_PLATFORM_MISMATCH on every publish forever, so the card must
    // keep saying so — the exemption must not have widened to swallow this.
    expect(
      isAccountTokenExpired({
        provider: "META_DIRECT",
        platform: "TIKTOK",
        tokenExpiresAt: null,
        needsReauthAt: null,
      }),
    ).toBe(true);
  });
});
