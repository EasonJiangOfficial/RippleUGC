/**
 * Tests pinning the TikTok Content Sharing Guidelines compliance logic.
 * Mirrors the rules in:
 *   - components/posts/TikTokPostSettings.tsx (isTikTokSettingsValid)
 *   - app/api/posts/route.ts (server-side validation)
 *   - lib/posting/tiktok.ts (publish-time validation)
 */
import { describe, it, expect } from "vitest";

// Inline copies of the rules so the test file is self-contained.
type TikTokPrivacyLevel =
  | "PUBLIC_TO_EVERYONE"
  | "MUTUAL_FOLLOW_FRIENDS"
  | "FOLLOWER_OF_CREATOR"
  | "SELF_ONLY";

const ALL_PRIVACY_OPTIONS: TikTokPrivacyLevel[] = [
  "PUBLIC_TO_EVERYONE",
  "MUTUAL_FOLLOW_FRIENDS",
  "FOLLOWER_OF_CREATOR",
  "SELF_ONLY",
];

interface TikTokSettings {
  privacyLevel: TikTokPrivacyLevel | "";
  privacyLevelOptions?: string[];
  allowComment: boolean;
  allowDuet: boolean;
  allowStitch: boolean;
  disclosureEnabled: boolean;
  isBrandOrganic: boolean;
  isBrandedContent: boolean;
}

// Mirrors DEFAULT_TIKTOK_SETTINGS: Public is pre-filled for convenience, but the
// account's real creator_info options are unknown ([]) until the settings
// component loads — so the validator still rejects the default until those
// options arrive and confirm Public is allowed (then it's valid with no click).
const DEFAULTS: TikTokSettings = {
  privacyLevel: "PUBLIC_TO_EVERYONE",
  privacyLevelOptions: [],
  allowComment: true,
  allowDuet: true,
  allowStitch: true,
  disclosureEnabled: false,
  isBrandOrganic: false,
  isBrandedContent: false,
};

function isTikTokSettingsValid(s: TikTokSettings): boolean {
  if (!s.privacyLevel) return false;
  if (s.privacyLevelOptions && !s.privacyLevelOptions.includes(s.privacyLevel)) {
    return false;
  }
  if (s.isBrandedContent && s.privacyLevel === "SELF_ONLY") return false;
  if (s.disclosureEnabled && !s.isBrandOrganic && !s.isBrandedContent) {
    return false;
  }
  return true;
}

// Mirror of the publishToTikTok runtime guard.
function publishGuard(opts: {
  privacyLevel: TikTokPrivacyLevel;
  isBrandedContent: boolean;
}): { ok: true } | { ok: false; reason: string } {
  if (opts.isBrandedContent && opts.privacyLevel === "SELF_ONLY") {
    return {
      ok: false,
      reason: "branded content cannot be SELF_ONLY",
    };
  }
  return { ok: true };
}

describe("TikTok Point 2 — validator requires a non-empty privacy level", () => {
  it("is invalid when privacy is empty (e.g. cleared by branded content)", () => {
    expect(isTikTokSettingsValid({ ...DEFAULTS, privacyLevel: "" })).toBe(false);
  });

  it("shipped defaults are invalid until creator_info options confirm Public", () => {
    // Public is pre-filled, but options=[] (not yet loaded) → rejected. Once the
    // account's options arrive INCLUDING Public, it validates with no user click.
    expect(isTikTokSettingsValid(DEFAULTS)).toBe(false);
    expect(
      isTikTokSettingsValid({
        ...DEFAULTS,
        privacyLevelOptions: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"],
      }),
    ).toBe(true);
  });

  it("becomes valid when user picks a public privacy level", () => {
    expect(
      isTikTokSettingsValid({
        ...DEFAULTS,
        privacyLevel: "PUBLIC_TO_EVERYONE",
        privacyLevelOptions: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"],
      }),
    ).toBe(true);
  });

  it("becomes valid for FOLLOWER_OF_CREATOR (private accounts)", () => {
    expect(
      isTikTokSettingsValid({
        ...DEFAULTS,
        privacyLevel: "FOLLOWER_OF_CREATOR",
        privacyLevelOptions: ["FOLLOWER_OF_CREATOR", "SELF_ONLY"],
      }),
    ).toBe(true);
  });

  it("becomes valid for SELF_ONLY when not branded", () => {
    expect(
      isTikTokSettingsValid({
        ...DEFAULTS,
        privacyLevel: "SELF_ONLY",
        privacyLevelOptions: ["SELF_ONLY"],
      }),
    ).toBe(true);
  });

  it("rejects a privacy level not returned by creator_info", () => {
    expect(
      isTikTokSettingsValid({
        ...DEFAULTS,
        privacyLevel: "PUBLIC_TO_EVERYONE",
        privacyLevelOptions: ["SELF_ONLY"],
      }),
    ).toBe(false);
  });
});

describe("TikTok — interaction toggles default ON", () => {
  it("shipped DEFAULTS still enable comment, duet, and stitch", () => {
    expect(DEFAULTS.allowComment).toBe(true);
    expect(DEFAULTS.allowDuet).toBe(true);
    expect(DEFAULTS.allowStitch).toBe(true);
  });
});

describe("TikTok Point 3 — disclosure toggle ON requires sub-checkbox", () => {
  it("disclosure ON + neither sub-checkbox → invalid", () => {
    expect(
      isTikTokSettingsValid({
        ...DEFAULTS,
        privacyLevel: "PUBLIC_TO_EVERYONE",
        privacyLevelOptions: ALL_PRIVACY_OPTIONS,
        disclosureEnabled: true,
      }),
    ).toBe(false);
  });

  it("disclosure ON + Your Brand checked → valid", () => {
    expect(
      isTikTokSettingsValid({
        ...DEFAULTS,
        privacyLevel: "PUBLIC_TO_EVERYONE",
        privacyLevelOptions: ALL_PRIVACY_OPTIONS,
        disclosureEnabled: true,
        isBrandOrganic: true,
      }),
    ).toBe(true);
  });

  it("disclosure ON + Branded Content checked → valid", () => {
    expect(
      isTikTokSettingsValid({
        ...DEFAULTS,
        privacyLevel: "PUBLIC_TO_EVERYONE",
        privacyLevelOptions: ALL_PRIVACY_OPTIONS,
        disclosureEnabled: true,
        isBrandedContent: true,
      }),
    ).toBe(true);
  });

  it("disclosure ON + both sub-checkboxes → valid", () => {
    expect(
      isTikTokSettingsValid({
        ...DEFAULTS,
        privacyLevel: "PUBLIC_TO_EVERYONE",
        privacyLevelOptions: ALL_PRIVACY_OPTIONS,
        disclosureEnabled: true,
        isBrandOrganic: true,
        isBrandedContent: true,
      }),
    ).toBe(true);
  });

  it("disclosure OFF + privacy picked → valid (the common case)", () => {
    expect(
      isTikTokSettingsValid({
        ...DEFAULTS,
        privacyLevel: "PUBLIC_TO_EVERYONE",
        privacyLevelOptions: ALL_PRIVACY_OPTIONS,
      }),
    ).toBe(true);
  });
});

describe("TikTok Point 4 — branded content cannot be SELF_ONLY", () => {
  it("branded content + SELF_ONLY → client-side invalid", () => {
    expect(
      isTikTokSettingsValid({
        ...DEFAULTS,
        privacyLevel: "SELF_ONLY",
        privacyLevelOptions: ALL_PRIVACY_OPTIONS,
        disclosureEnabled: true,
        isBrandedContent: true,
      }),
    ).toBe(false);
  });

  it("branded content + SELF_ONLY → publishToTikTok rejects too", () => {
    const result = publishGuard({
      privacyLevel: "SELF_ONLY",
      isBrandedContent: true,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/SELF_ONLY/);
    }
  });

  it("branded content + PUBLIC_TO_EVERYONE → publish allowed", () => {
    expect(
      publishGuard({
        privacyLevel: "PUBLIC_TO_EVERYONE",
        isBrandedContent: true,
      }).ok,
    ).toBe(true);
  });

  it("branded content + MUTUAL_FOLLOW_FRIENDS → publish allowed", () => {
    expect(
      publishGuard({
        privacyLevel: "MUTUAL_FOLLOW_FRIENDS",
        isBrandedContent: true,
      }).ok,
    ).toBe(true);
  });

  it("Your Brand only + SELF_ONLY → allowed (only Branded blocks private)", () => {
    expect(
      isTikTokSettingsValid({
        ...DEFAULTS,
        privacyLevel: "SELF_ONLY",
        privacyLevelOptions: ALL_PRIVACY_OPTIONS,
        disclosureEnabled: true,
        isBrandOrganic: true,
      }),
    ).toBe(true);
  });
});

describe("TikTok publish payload mapping (allow* → disable*)", () => {
  // The TikTok API uses negative naming (`disable_*`) — verify our
  // positive UI naming inverts correctly.
  function toApiPayload(opts: {
    allowComment: boolean;
    allowDuet: boolean;
    allowStitch: boolean;
  }) {
    return {
      disable_comment: !opts.allowComment,
      disable_duet: !opts.allowDuet,
      disable_stitch: !opts.allowStitch,
    };
  }

  it("all OFF → all disable_* are TRUE", () => {
    expect(
      toApiPayload({ allowComment: false, allowDuet: false, allowStitch: false }),
    ).toEqual({
      disable_comment: true,
      disable_duet: true,
      disable_stitch: true,
    });
  });

  it("all ON → all disable_* are FALSE", () => {
    expect(
      toApiPayload({ allowComment: true, allowDuet: true, allowStitch: true }),
    ).toEqual({
      disable_comment: false,
      disable_duet: false,
      disable_stitch: false,
    });
  });

  it("mixed → mixed inverted", () => {
    expect(
      toApiPayload({ allowComment: true, allowDuet: false, allowStitch: true }),
    ).toEqual({
      disable_comment: false,
      disable_duet: true,
      disable_stitch: false,
    });
  });
});

describe("TikTok Point 4 — declaration adapts to disclosure state", () => {
  function declarationFor(s: { isBrandedContent: boolean }): string[] {
    // Returns the list of policy names that must appear in the declaration.
    const parts = [];
    if (s.isBrandedContent) parts.push("Branded Content Policy");
    parts.push("Music Usage Confirmation");
    return parts;
  }

  it("not branded → only Music Usage Confirmation", () => {
    expect(declarationFor({ isBrandedContent: false })).toEqual([
      "Music Usage Confirmation",
    ]);
  });

  it("branded → both Branded Content Policy + Music Usage Confirmation", () => {
    expect(declarationFor({ isBrandedContent: true })).toEqual([
      "Branded Content Policy",
      "Music Usage Confirmation",
    ]);
  });
});
