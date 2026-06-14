// @vitest-environment jsdom
/**
 * Pins the TikTok default-interaction clamp fix.
 *
 * The bug: the stored settings can carry allowComment/Duet/Stitch = true, but
 * TikTok rejects a post that enables an interaction the account disables.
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
    // Duet/stitch (not disabled) are left alone; Public is allowed so the
    // pre-filled default is KEPT (convenience), not cleared.
    const patch = onChange.mock.calls.at(-1)![0];
    expect(patch.allowDuet).toBe(true);
    expect(patch.allowStitch).toBe(true);
    expect(patch.privacyLevel).toBe("PUBLIC_TO_EVERYONE");
    expect(patch.privacyLevelOptions).toEqual(["PUBLIC_TO_EVERYONE", "SELF_ONLY"]);
  });

  it("keeps the pre-filled Public default when the account allows it (zero click)", async () => {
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
    // Options sync in, and Public (allowed) stays selected — no user click.
    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith(
        expect.objectContaining({
          privacyLevel: "PUBLIC_TO_EVERYONE",
          privacyLevelOptions: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"],
        }),
      );
    });
  });

  it("a restricted account (no PUBLIC option) does not auto-select privacy", async () => {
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
      // Privacy stays empty so the user must actively pick from the returned
      // options; comment-disabled still clamps the stored allowComment value.
      expect(patch?.privacyLevel).toBe("");
      expect(patch?.privacyLevelOptions).toEqual(["SELF_ONLY"]);
      expect(patch?.allowComment).toBe(false);
      expect(patch?.allowDuet).toBe(true);
      expect(patch?.allowStitch).toBe(true);
    });
  });

  it("clears a stale privacy level that is not in creator_info options", async () => {
    stubInfo(creatorInfo({ privacyLevelOptions: ["SELF_ONLY"] }));
    const onChange = vi.fn<(s: TikTokSettings) => void>();
    render(
      <TikTokPostSettings
        accountId="acc4"
        username="creator"
        settings={{
          ...DEFAULT_TIKTOK_SETTINGS,
          privacyLevel: "PUBLIC_TO_EVERYONE",
        }}
        onChange={onChange}
      />,
    );
    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith(
        expect.objectContaining({
          privacyLevel: "",
          privacyLevelOptions: ["SELF_ONLY"],
        }),
      );
    });
  });

  it("does NOT auto-refill an ALREADY-empty privacy even when Public is allowed (branded-clear flow)", async () => {
    // Branded content clears privacy to "" and prompts the user to re-pick a
    // public level. The clamp must NOT immediately re-select Public — only
    // already-SET-but-invalid values are re-pointed; empty stays empty.
    stubInfo(creatorInfo()); // PUBLIC allowed
    const onChange = vi.fn<(s: TikTokSettings) => void>();
    render(
      <TikTokPostSettings
        accountId="acc5"
        username="creator"
        settings={{ ...DEFAULT_TIKTOK_SETTINGS, privacyLevel: "" }}
        onChange={onChange}
      />,
    );
    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith(
        expect.objectContaining({
          privacyLevelOptions: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"],
        }),
      );
    });
    // Every onChange this load kept privacy empty — never auto-filled Public.
    for (const call of onChange.mock.calls) {
      expect(call[0].privacyLevel).toBe("");
    }
  });
});
