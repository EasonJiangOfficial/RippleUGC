/**
 * Regression tests for the TikTok privacy default surviving an UNKNOWN account.
 *
 * THE BUG: a creator on the Post-for-Me path was told "pick who can view this
 * post under Advanced settings" — with an EMPTY dropdown to pick from. A dead
 * end, not a prompt.
 *
 * Two clauses conspired, and both keyed on `privacyLevelOptions` being empty:
 *
 *   1. the load-time clamp read `[].includes("PUBLIC_TO_EVERYONE") === false`
 *      and wiped the Public default to ""
 *   2. `isTikTokSettingsValid` read `[] && ![].includes(x)` — and `[]` is
 *      TRUTHY in JS — so it rejected every setting outright
 *
 * `opts` is empty for every real user: `lib/providers/registry.ts` routes every
 * non-reviewer to POST_FOR_ME, so Ripple never calls TikTok's `creator_info`.
 * Empty means UNKNOWN, not "Public is disallowed" — the two must not be
 * conflated.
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

describe("the TikTok default is Public", () => {
  it("ships PUBLIC_TO_EVERYONE", () => {
    expect(DEFAULT_TIKTOK_SETTINGS.privacyLevel).toBe("PUBLIC_TO_EVERYONE");
  });

  it("is VALID with no options known — the reported dead end", () => {
    // The exact shape a Post-for-Me account produces.
    expect(isTikTokSettingsValid(base({ privacyLevelOptions: [] }))).toBe(true);
  });

  it("is valid when privacyLevelOptions is absent entirely", () => {
    const s = base();
    delete (s as { privacyLevelOptions?: string[] }).privacyLevelOptions;
    expect(isTikTokSettingsValid(s)).toBe(true);
  });
});

describe("membership is still enforced when options ARE known", () => {
  it("accepts a level the account offers", () => {
    expect(
      isTikTokSettingsValid(
        base({ privacyLevelOptions: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"] }),
      ),
    ).toBe(true);
  });

  it("REJECTS a level the account does not offer", () => {
    // The guard the fix must not weaken: a restricted account can never post
    // at a level TikTok didn't return.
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
    expect(isTikTokSettingsValid(base({ privacyLevel: "" }))).toBe(false);
  });

  it("still rejects branded content on SELF_ONLY", () => {
    expect(
      isTikTokSettingsValid(
        base({
          privacyLevel: "SELF_ONLY",
          isBrandedContent: true,
          privacyLevelOptions: [],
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
          privacyLevelOptions: [],
        }),
      ),
    ).toBe(false);
  });
});
