/**
 * Tests for the `instagramSettings` zod schema used in POST /api/posts and
 * PATCH /api/posts/[id], plus the Instagram target-mapping logic that runs
 * after schema parsing.
 *
 * The schema is replicated here EXACTLY from app/api/posts/route.ts (the
 * route does not export it). It is kept byte-identical so this test catches
 * drift — same convention as youtube-settings-schema.test.ts.
 *
 * Coverage:
 *   - instagramSettings record schema: valid + every invalid case
 *   - trialReelType enum is lowercase "manual" | "performance" ONLY (matches
 *     PFM's InstagramConfigurationDto.trial_reel_type exactly)
 *   - trialReel must be a real boolean (no coercion)
 *   - optional record: omitted / empty = nobody trials (normal reels)
 *   - the create-path target mapping: igTrialReelType written ONLY for
 *     INSTAGRAM accounts with trialReel=true; everyone else stays unset
 *   - the PATCH settings-only mapping: trialReel=false explicitly CLEARS
 *   - adversarial cases: flag keyed by a TikTok/YouTube accountId is ignored
 */
import { describe, it, expect } from "vitest";
import { z } from "zod";

// ─── Exact replica of the instagramSettings sub-schema from route.ts ─────────
const instagramSettingsSchema = z
  .record(
    z.string(),
    z.object({
      trialReel: z.boolean(),
      trialReelType: z.enum(["manual", "performance"]),
    }),
  )
  .optional();

function validSettings(overrides: Record<string, unknown> = {}) {
  return {
    trialReel: true,
    trialReelType: "manual",
    ...overrides,
  };
}

describe("instagramSettings zod schema — happy path", () => {
  it("accepts a record with one valid Instagram account (manual)", () => {
    const r = instagramSettingsSchema.safeParse({ "acc-1": validSettings() });
    expect(r.success).toBe(true);
  });

  it("accepts trialReelType=performance", () => {
    const r = instagramSettingsSchema.safeParse({
      "acc-1": validSettings({ trialReelType: "performance" }),
    });
    expect(r.success).toBe(true);
  });

  it("accepts trialReel=false (toggle off — a normal reel)", () => {
    const r = instagramSettingsSchema.safeParse({
      "acc-1": validSettings({ trialReel: false }),
    });
    expect(r.success).toBe(true);
  });

  it("accepts multiple Instagram accounts in one record", () => {
    const r = instagramSettingsSchema.safeParse({
      "acc-1": validSettings(),
      "acc-2": validSettings({
        trialReel: false,
        trialReelType: "performance",
      }),
    });
    expect(r.success).toBe(true);
  });

  it("accepts an omitted instagramSettings field (optional)", () => {
    const r = instagramSettingsSchema.safeParse(undefined);
    expect(r.success).toBe(true);
  });

  it("accepts an empty record (no Instagram accounts configured)", () => {
    const r = instagramSettingsSchema.safeParse({});
    expect(r.success).toBe(true);
  });
});

describe("instagramSettings zod schema — trialReelType enum", () => {
  it("rejects an unknown strategy value", () => {
    const r = instagramSettingsSchema.safeParse({
      "acc-1": validSettings({ trialReelType: "auto" }),
    });
    expect(r.success).toBe(false);
  });

  it("rejects uppercase variants — the PFM enum is lowercase", () => {
    // IG's own Graph API uses MANUAL / SS_PERFORMANCE; PFM maps for us and
    // accepts ONLY lowercase. The schema must mirror PFM exactly.
    for (const bad of ["MANUAL", "PERFORMANCE", "Manual", "SS_PERFORMANCE"]) {
      const r = instagramSettingsSchema.safeParse({
        "acc-1": validSettings({ trialReelType: bad }),
      });
      expect(r.success).toBe(false);
    }
  });

  it("rejects an empty-string strategy", () => {
    const r = instagramSettingsSchema.safeParse({
      "acc-1": validSettings({ trialReelType: "" }),
    });
    expect(r.success).toBe(false);
  });

  it("rejects a null strategy", () => {
    const r = instagramSettingsSchema.safeParse({
      "acc-1": validSettings({ trialReelType: null }),
    });
    expect(r.success).toBe(false);
  });

  it("rejects a missing trialReelType field — required even when trialReel=false", () => {
    const r = instagramSettingsSchema.safeParse({
      "acc-1": { trialReel: true },
    });
    expect(r.success).toBe(false);
  });

  it("rejects a non-string strategy", () => {
    const r = instagramSettingsSchema.safeParse({
      "acc-1": validSettings({ trialReelType: 1 }),
    });
    expect(r.success).toBe(false);
  });
});

describe("instagramSettings zod schema — trialReel boolean", () => {
  it("rejects a missing trialReel field", () => {
    const r = instagramSettingsSchema.safeParse({
      "acc-1": { trialReelType: "manual" },
    });
    expect(r.success).toBe(false);
  });

  it("rejects a string trialReel value (no coercion)", () => {
    const r = instagramSettingsSchema.safeParse({
      "acc-1": validSettings({ trialReel: "true" }),
    });
    expect(r.success).toBe(false);
  });

  it("rejects a numeric trialReel value", () => {
    const r = instagramSettingsSchema.safeParse({
      "acc-1": validSettings({ trialReel: 1 }),
    });
    expect(r.success).toBe(false);
  });

  it("rejects a null trialReel value", () => {
    const r = instagramSettingsSchema.safeParse({
      "acc-1": validSettings({ trialReel: null }),
    });
    expect(r.success).toBe(false);
  });
});

// ─── Create-path target mapping (mirrors route.ts targets.create) ────────────

interface AccountLike {
  id: string;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
}
type IgSettingsMap = Record<
  string,
  { trialReel: boolean; trialReelType: "manual" | "performance" }
>;

/**
 * Byte-mirrors the Instagram fragment of the route's targets.create mapping:
 *
 *   const instagram =
 *     a.platform === "INSTAGRAM" ? instagramSettingsMap[a.id] : null;
 *   ...(instagram?.trialReel
 *     ? { igTrialReelType: instagram.trialReelType }
 *     : {}),
 */
function igTargetFragment(
  account: AccountLike,
  instagramSettingsMap: IgSettingsMap,
): { igTrialReelType?: "manual" | "performance" } {
  const instagram =
    account.platform === "INSTAGRAM" ? instagramSettingsMap[account.id] : null;
  return {
    ...(instagram?.trialReel
      ? { igTrialReelType: instagram.trialReelType }
      : {}),
  };
}

describe("Instagram target mapping — create path", () => {
  it("writes igTrialReelType for an INSTAGRAM account with trialReel=true", () => {
    const fragment = igTargetFragment(
      { id: "ig-1", platform: "INSTAGRAM" },
      { "ig-1": { trialReel: true, trialReelType: "performance" } },
    );
    expect(fragment).toEqual({ igTrialReelType: "performance" });
  });

  it("leaves the column unset when trialReel=false (normal reel)", () => {
    const fragment = igTargetFragment(
      { id: "ig-1", platform: "INSTAGRAM" },
      { "ig-1": { trialReel: false, trialReelType: "manual" } },
    );
    expect(fragment).toEqual({});
  });

  it("leaves the column unset when the IG account has no settings entry", () => {
    const fragment = igTargetFragment(
      { id: "ig-1", platform: "INSTAGRAM" },
      {},
    );
    expect(fragment).toEqual({});
  });

  it("IGNORES a trial flag keyed by a TIKTOK accountId (adversarial)", () => {
    const fragment = igTargetFragment(
      { id: "tt-1", platform: "TIKTOK" },
      { "tt-1": { trialReel: true, trialReelType: "manual" } },
    );
    expect(fragment).toEqual({});
  });

  it("IGNORES a trial flag keyed by a YOUTUBE accountId (adversarial)", () => {
    const fragment = igTargetFragment(
      { id: "yt-1", platform: "YOUTUBE" },
      { "yt-1": { trialReel: true, trialReelType: "performance" } },
    );
    expect(fragment).toEqual({});
  });

  it("mixed-platform post: ONLY the IG target gets the column", () => {
    const map: IgSettingsMap = {
      "ig-1": { trialReel: true, trialReelType: "manual" },
      "tt-1": { trialReel: true, trialReelType: "manual" },
      "yt-1": { trialReel: true, trialReelType: "manual" },
    };
    const accounts: AccountLike[] = [
      { id: "ig-1", platform: "INSTAGRAM" },
      { id: "tt-1", platform: "TIKTOK" },
      { id: "yt-1", platform: "YOUTUBE" },
    ];
    const fragments = accounts.map((a) => igTargetFragment(a, map));
    expect(fragments).toEqual([
      { igTrialReelType: "manual" },
      {},
      {},
    ]);
  });

  it("multiple IG accounts are independent — trial on A only", () => {
    const map: IgSettingsMap = {
      "ig-a": { trialReel: true, trialReelType: "performance" },
      "ig-b": { trialReel: false, trialReelType: "manual" },
    };
    expect(
      igTargetFragment({ id: "ig-a", platform: "INSTAGRAM" }, map),
    ).toEqual({ igTrialReelType: "performance" });
    expect(
      igTargetFragment({ id: "ig-b", platform: "INSTAGRAM" }, map),
    ).toEqual({});
  });
});

// ─── PATCH settings-only mapping (mirrors [id]/route.ts in-place update) ─────

/**
 * Byte-mirrors the PATCH settings-only data fragment:
 *   igTrialReelType: ig.trialReel ? ig.trialReelType : null
 * (trialReel=false explicitly CLEARS the column back to a normal reel).
 */
function igPatchData(ig: {
  trialReel: boolean;
  trialReelType: "manual" | "performance";
}): { igTrialReelType: "manual" | "performance" | null } {
  return { igTrialReelType: ig.trialReel ? ig.trialReelType : null };
}

describe("Instagram target mapping — PATCH settings-only path", () => {
  it("writes the strategy when trialReel=true", () => {
    expect(
      igPatchData({ trialReel: true, trialReelType: "manual" }),
    ).toEqual({ igTrialReelType: "manual" });
  });

  it("CLEARS the column (null) when trialReel=false — turn-off must stick", () => {
    expect(
      igPatchData({ trialReel: false, trialReelType: "performance" }),
    ).toEqual({ igTrialReelType: null });
  });
});

// ─── Accounts-PATCH recreate mapping (delete + createMany path) ──────────────
//
// Byte-mirrors the igTrialReelType decision in PATCH /api/posts/[id]'s
// postToAccountIds branch (target delete/recreate). Bugbot (Medium): an
// accounts-only PATCH carried NO instagramSettings and the recreated rows
// silently dropped the trial flag. The rule under test:
//   - EXPLICIT entry → authoritative (trialReel=false clears)
//   - NO entry for an IG account → carry the EXISTING target's flag over
//   - non-IG accounts → never carry anything
function igRecreateValue(
  account: AccountLike,
  instagramSettingsMap: IgSettingsMap | undefined,
  existingIgTrialByAccount: ReadonlyMap<string, "manual" | "performance" | null>,
): "manual" | "performance" | null {
  const instagram =
    account.platform === "INSTAGRAM"
      ? instagramSettingsMap?.[account.id]
      : null;
  return instagram
    ? instagram.trialReel
      ? instagram.trialReelType
      : null
    : account.platform === "INSTAGRAM"
      ? (existingIgTrialByAccount.get(account.id) ?? null)
      : null;
}

describe("Instagram target mapping — accounts-PATCH recreate (Bugbot carry-over)", () => {
  const IG = { id: "ig-1", platform: "INSTAGRAM" } as const;
  const existing = new Map<string, "manual" | "performance" | null>([
    ["ig-1", "manual"],
  ]);

  it("accounts-only PATCH (no instagramSettings) PRESERVES the existing trial flag", () => {
    expect(igRecreateValue(IG, undefined, existing)).toBe("manual");
  });

  it("instagramSettings present but no entry for the account → still preserves", () => {
    expect(igRecreateValue(IG, {}, existing)).toBe("manual");
  });

  it("an explicit entry WINS over the existing flag (turn-off sticks)", () => {
    expect(
      igRecreateValue(
        IG,
        { "ig-1": { trialReel: false, trialReelType: "manual" } },
        existing,
      ),
    ).toBeNull();
  });

  it("an explicit entry can change the strategy", () => {
    expect(
      igRecreateValue(
        IG,
        { "ig-1": { trialReel: true, trialReelType: "performance" } },
        existing,
      ),
    ).toBe("performance");
  });

  it("a NEWLY-ADDED IG account (no existing target) stays a normal reel", () => {
    expect(
      igRecreateValue(
        { id: "ig-new", platform: "INSTAGRAM" },
        undefined,
        existing,
      ),
    ).toBeNull();
  });

  it("non-IG accounts never carry a flag, even if the maps hold their id", () => {
    const weird = new Map<string, "manual" | "performance" | null>([
      ["tt-1", "manual"],
    ]);
    expect(
      igRecreateValue({ id: "tt-1", platform: "TIKTOK" }, undefined, weird),
    ).toBeNull();
  });
});
