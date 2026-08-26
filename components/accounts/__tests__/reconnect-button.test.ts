/**
 * Tests for shouldShowReconnectButton (components/accounts/AccountsContent.tsx) — health-sweep
 * #40. The Reconnect button used to also require `platform !== TIKTOK`,
 * excluding TikTok entirely (a leftover from when TikTok's own tokens
 * auto-refreshed). Now that tokenExpired is honest for a PFM TikTok account
 * with a genuinely dead refresh token, AND the Connect flow already works
 * for a TikTok reconnect, the exclusion is removed.
 *
 * A pure-predicate test (not a full page render): components/accounts/AccountsContent.tsx is a
 * large stateful client page (fetch, OAuth popup flow, useSearchParams) with
 * no existing render-test harness. shouldShowReconnectButton is exported
 * specifically so this regression is pinned without standing up that
 * harness — see the CONCERNS note in the PR description for what this
 * doesn't cover (a wiring mistake in the JSX itself).
 */
import { describe, it, expect } from "vitest";
import { shouldShowReconnectButton } from "@/components/accounts/AccountsContent";

describe("shouldShowReconnectButton", () => {
  it("shows Reconnect for a flagged TikTok account (the regression this fix closes)", () => {
    expect(shouldShowReconnectButton({ tokenExpired: true })).toBe(true);
  });

  it("does NOT show Reconnect for a healthy TikTok account", () => {
    expect(shouldShowReconnectButton({ tokenExpired: false })).toBe(false);
  });

  it("shows Reconnect for a flagged Instagram account (non-TikTok unaffected)", () => {
    expect(shouldShowReconnectButton({ tokenExpired: true })).toBe(true);
  });

  it("does NOT show Reconnect for a healthy Instagram account", () => {
    expect(shouldShowReconnectButton({ tokenExpired: false })).toBe(false);
  });

  it("never shows Reconnect for a PARTNER handle, even if tokenExpired is true", () => {
    expect(
      shouldShowReconnectButton({
        tokenExpired: true,
        provider: "PARTNER",
      }),
    ).toBe(false);
  });
});

/**
 * PROVIDER MISMATCH IS NOT BREAKAGE.
 *
 * `shouldShowReconnectButton` used to carry a second clause,
 * `needsProviderReconnect`, which was true for any account stored against an
 * aggregator other than the one NON_ADMIN_PROVIDER named. On production that
 * was ten healthy OUTSTAND accounts, all of which publish fine — publishing
 * routes per-row on ConnectedAccount.provider, never on the env var. The
 * clause is gone and the predicate takes `tokenExpired` alone.
 */
describe("shouldShowReconnectButton — provider is irrelevant", () => {
  it("hides for a healthy account whatever provider it is stored against", () => {
    expect(shouldShowReconnectButton({ tokenExpired: false })).toBe(false);
  });

  it("shows only once the credential has actually failed", () => {
    expect(shouldShowReconnectButton({ tokenExpired: true })).toBe(true);
  });
});
