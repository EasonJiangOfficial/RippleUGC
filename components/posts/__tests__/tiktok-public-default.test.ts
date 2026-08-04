/**
 * Regression tests for the TikTok privacy default.
 *
 * THE REAL BUG: `DEFAULT_TIKTOK_SETTINGS` seeded `privacyLevelOptions: []`.
 * That is a default ASSERTING a fact it never observed — "this account offers
 * no privacy level". So when the creator_info fetch failed (unauthenticated or
 * legacy account), the seeded [] invalidated a perfectly good Public default
 * and the creator was told "pick who can view this post under Advanced
 * settings" over an EMPTY dropdown. A dead end, not a prompt.
 *
 * WHAT THIS IS *NOT*: it is not "Post-for-Me never resolves options".
 * `app/api/accounts/[id]/tiktok-creator-info/route.ts:67` answers PFM accounts
 * with a synthetic ["PUBLIC_TO_EVERYONE","SELF_ONLY"], so a PFM account has
 * real options and validates normally with the Public default. An earlier
 * version of this fix assumed otherwise and made `undefined` bypass validation
 * — which let an in-flight or FAILED fetch through as publishable. `undefined`
 * means loading-or-broken, and it must block.
 */
import { describe, it, expect } from "vitest";
import {
  DEFAULT_TIKTOK_SETTINGS,
  isTikTokSettingsValid,
  type TikTokSettings,
} from "@/components/posts/TikTokPostSettings";

const base = (over: Partial<TikTokSettings> = {}): TikTokSettings => ({
  ...DEFAULT_TIKTOK_SETTINGS,
  ...over,
});

describe("the default is Public, and asserts nothing it has not observed", () => {
  it("ships PUBLIC_TO_EVERYONE", () => {
    expect(DEFAULT_TIKTOK_SETTINGS.privacyLevel).toBe("PUBLIC_TO_EVERYONE");
  });

  it("does NOT seed privacyLevelOptions — that was the bug", () => {
    // Seeding [] made a default claim the account offers nothing, which
    // invalidated Public the moment the fetch failed.
    expect(DEFAULT_TIKTOK_SETTINGS.privacyLevelOptions).toBeUndefined();
  });

  it("passes once creator_info answers — including the PFM synthetic payload", () => {
    // Exactly what tiktok-creator-info/route.ts:67 returns for a PFM account.
    expect(
      isTikTokSettingsValid(
        base({ privacyLevelOptions: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"] }),
      ),
    ).toBe(true);
  });
});

describe("unknown capability BLOCKS — we cannot validate what we never learned", () => {
  it("blocks while creator_info is in flight or has failed (undefined)", () => {
    const s = base();
    delete (s as { privacyLevelOptions?: string[] }).privacyLevelOptions;
    expect(isTikTokSettingsValid(s)).toBe(false);
  });

  it("blocks when creator_info answered with no levels at all ([])", () => {
    expect(isTikTokSettingsValid(base({ privacyLevelOptions: [] }))).toBe(false);
  });

  it("blocks a level the account does not offer", () => {
    expect(
      isTikTokSettingsValid(
        base({
          privacyLevel: "PUBLIC_TO_EVERYONE",
          privacyLevelOptions: ["SELF_ONLY"],
        }),
      ),
    ).toBe(false);
  });
});

describe("the other compliance rules are untouched", () => {
  it("still rejects an empty privacy level", () => {
    expect(
      isTikTokSettingsValid(
        base({ privacyLevel: "", privacyLevelOptions: ["PUBLIC_TO_EVERYONE"] }),
      ),
    ).toBe(false);
  });

  it("still rejects branded content on SELF_ONLY", () => {
    expect(
      isTikTokSettingsValid(
        base({
          privacyLevel: "SELF_ONLY",
          isBrandedContent: true,
          privacyLevelOptions: ["SELF_ONLY"],
        }),
      ),
    ).toBe(false);
  });

  it("still rejects disclosure with neither sub-option chosen", () => {
    expect(
      isTikTokSettingsValid(
        base({
          disclosureEnabled: true,
          isBrandOrganic: false,
          isBrandedContent: false,
          privacyLevelOptions: ["PUBLIC_TO_EVERYONE"],
        }),
      ),
    ).toBe(false);
  });
});
