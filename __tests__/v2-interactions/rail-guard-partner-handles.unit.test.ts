/**
 * Rail guard: token-less / partner handles cannot take the API rail.
 *
 * A boosted handle is a ConnectedAccount with `accessToken: ""` and
 * `provider: "PARTNER"`. `lib/providers/post-for-me.ts` never reads the
 * token, so the predicate — not the provider name — is the only thing that
 * keeps that row off a live platform.
 */
import { describe, expect, it } from "vitest";

import {
  assertApiRail,
  assertApiRailForProviderAccountIds,
  hasApiRail,
  NoApiRailError,
  type RailEvidenceAccount,
} from "@/lib/connected-account/rails";

function partnerHandle(over: Partial<RailEvidenceAccount> = {}): RailEvidenceAccount {
  return {
    id: "acct-partner",
    platform: "INSTAGRAM",
    provider: "PARTNER",
    accessToken: "",
    providerAccountId: "partner:coffee.brand",
    ...over,
  };
}

function oauthAccount(over: Partial<RailEvidenceAccount> = {}): RailEvidenceAccount {
  return {
    id: "acct-oauth",
    platform: "TIKTOK",
    provider: "POST_FOR_ME",
    accessToken: "v1.aes-gcm.ciphertext",
    providerAccountId: "pfm_99",
    ...over,
  };
}

describe("hasApiRail is the token, not the provider marker", () => {
  it("an empty token has no API rail, even with a PARTNER provider and a handle", () => {
    expect(hasApiRail(partnerHandle())).toBe(false);
  });

  it("whitespace-only is also no rail", () => {
    expect(hasApiRail(partnerHandle({ accessToken: "   " }))).toBe(false);
    expect(hasApiRail(partnerHandle({ accessToken: "\n\t" }))).toBe(false);
  });

  it("null token has no API rail", () => {
    expect(hasApiRail(partnerHandle({ accessToken: null }))).toBe(false);
  });

  it("a real ciphertext has an API rail even if someone labelled the provider PARTNER", () => {
    expect(hasApiRail(oauthAccount({ provider: "PARTNER" }))).toBe(true);
  });

  it("a POST_FOR_ME row with an empty token still has no rail — provider is not the predicate", () => {
    expect(hasApiRail(oauthAccount({ accessToken: "" }))).toBe(false);
  });
});

describe("assertApiRail refuses before any platform is touched", () => {
  it("throws NoApiRailError with code NO_API_RAIL for a token-less handle", () => {
    expect(() => assertApiRail(partnerHandle(), "publishForAccount")).toThrow(NoApiRailError);
    try {
      assertApiRail(partnerHandle(), "publishForAccount");
    } catch (err) {
      expect(err).toBeInstanceOf(NoApiRailError);
      expect((err as NoApiRailError).code).toBe("NO_API_RAIL");
      expect((err as Error).message).toMatch(/no API rail/);
      expect((err as Error).message).toMatch(/publishForAccount/);
      expect((err as Error).message).toMatch(/acct-partner/);
    }
  });

  it("does not throw for an OAuth account", () => {
    expect(() => assertApiRail(oauthAccount(), "publishForAccount")).not.toThrow();
  });
});

describe("batch evidence: missing proof refuses, mixed rails refuse the token-less id", () => {
  it("a partner handle id in a batch is refused even when an OAuth sibling is present", () => {
    expect(() =>
      assertApiRailForProviderAccountIds(
        ["partner:coffee.brand", "pfm_99"],
        [partnerHandle(), oauthAccount()],
        "publishBatchPostForMe",
      ),
    ).toThrow(NoApiRailError);
  });

  it("missing evidence for a requested id refuses — forgetting the row is not 'fine'", () => {
    expect(() =>
      assertApiRailForProviderAccountIds(
        ["partner:coffee.brand"],
        [oauthAccount()],
        "publishBatchPostForMe",
      ),
    ).toThrow(/no connected account was supplied/);
  });

  it("an OAuth-only batch passes", () => {
    expect(() =>
      assertApiRailForProviderAccountIds(
        ["pfm_99"],
        [oauthAccount()],
        "publishBatchPostForMe",
      ),
    ).not.toThrow();
  });

  it("two rows sharing a providerAccountId both need a token", () => {
    expect(() =>
      assertApiRailForProviderAccountIds(
        ["shared"],
        [
          oauthAccount({ providerAccountId: "shared" }),
          partnerHandle({ providerAccountId: "shared" }),
        ],
        "publishBatchPostForMe",
      ),
    ).toThrow(NoApiRailError);
  });
});
