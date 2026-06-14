// @vitest-environment jsdom
/**
 * Pins the TikTok default-interaction clamp fix.
 *
 * The bug: DEFAULT_TIKTOK_SETTINGS pre-fills allowComment/Duet/Stitch = true,
 * but TikTok rejects a post that enables an interaction the account disables.
 * The toggles only reflected that in their DISPLAYED checked state, not the
 * STORED value — so the wire payload sent allowComment=true for a comment-
 * disabled account and the post failed; the only workaround was toggling
 * privacy to SELF_ONLY (which force-clears all three) and back. The clamp now
 * syncs the stored allow* to the account's real allowances on load.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor } from "@testing-library/react";
import {
  TikTokPostSettings,
  DEFAULT_TIKTOK_SETTINGS,
  type TikTokSettings,
} from "@/components/posts/TikTokPostSettings";

// Toggle is a styled switch — render it as a plain checkbox for the test.
vi.mock("@/components/ui/Toggle", () => ({
  Toggle: ({
    checked,
    onChange,
  }: {
    checked: boolean;
    onChange: (v: boolean) => void;
  }) => (
    <input
      type="checkbox"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
    />
  ),
}));

function creatorInfo(over: Record<string, unknown> = {}) {
  return {
    creatorAvatarUrl: null,
    creatorUsername: "creator",
    creatorNickname: "Creator",
    privacyLevelOptions: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"],
    commentDisabled: false,
    duetDisabled: false,
    stitchDisabled: false,
    maxVideoPostDurationSec: 600,
    ...over,
  };
}

function stubInfo(info: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: true, json: async () => info }),
  );
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe("TikTokPostSettings — interaction clamp", () => {
  it("clamps a default-true interaction the account disables (the post-blocker fix)", async () => {
    stubInfo(creatorInfo({ commentDisabled: true }));
    const onChange = vi.fn<(s: TikTokSettings) => void>();
    render(
      <TikTokPostSettings
        accountId="acc1"
        username="creator"
        settings={{ ...DEFAULT_TIKTOK_SETTINGS }} // allowComment: true
        onChange={onChange}
      />,
    );
    // Once creator-info loads, the stored allowComment is forced false so the
    // wire payload is valid — no user toggling required.
    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith(
        expect.objectContaining({ allowComment: false }),
      );
    });
    // Duet/stitch (not disabled) are left alone.
    const patch = onChange.mock.calls.at(-1)![0];
    expect(patch.allowDuet).toBe(true);
    expect(patch.allowStitch).toBe(true);
    expect(patch.privacyLevel).toBe("PUBLIC_TO_EVERYONE");
  });

  it("does NOT fire a spurious clamp when defaults are already valid for the account", async () => {
    stubInfo(creatorInfo()); // nothing disabled, PUBLIC allowed
    const onChange = vi.fn();
    render(
      <TikTokPostSettings
        accountId="acc2"
        username="creator"
        settings={{ ...DEFAULT_TIKTOK_SETTINGS }}
        onChange={onChange}
      />,
    );
    // Give the load + effect time to run, then assert no clamp was needed.
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("a restricted account (no PUBLIC option) clamps privacy to an allowed option", async () => {
    stubInfo(
      creatorInfo({ privacyLevelOptions: ["SELF_ONLY"], commentDisabled: true }),
    );
    const onChange = vi.fn<(s: TikTokSettings) => void>();
    render(
      <TikTokPostSettings
        accountId="acc3"
        username="creator"
        settings={{ ...DEFAULT_TIKTOK_SETTINGS }} // privacy PUBLIC (not allowed)
        onChange={onChange}
      />,
    );
    await waitFor(() => {
      const patch = onChange.mock.calls.at(-1)?.[0];
      // Privacy → SELF_ONLY (only option) AND interactions cleared (SELF_ONLY
      // + comment-disabled both force false) in ONE atomic patch.
      expect(patch?.privacyLevel).toBe("SELF_ONLY");
      expect(patch?.allowComment).toBe(false);
      expect(patch?.allowDuet).toBe(false);
      expect(patch?.allowStitch).toBe(false);
    });
  });
});
