// @vitest-environment jsdom
/**
 * TikTok privacy on the app's standard dropdown (owner 2026-10-29: "the ui
 * need to match"). The move off the native <select> must keep every TikTok
 * CSG rule the old control carried:
 *   - no default: a placeholder shows until the creator picks;
 *   - SELF_ONLY is disabled for branded content, with the CSG tooltip text;
 *   - the whole control is disabled when TikTok returns no options;
 *   - picking SELF_ONLY forces comment/duet/stitch off on the wire.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import {
  TikTokPostSettings,
  DEFAULT_TIKTOK_SETTINGS,
  type TikTokSettings,
} from "@/components/posts/TikTokPostSettings";
import { openOptions, pickOption, selectedText } from "@/__tests__/helpers/select-field";

vi.mock("@/components/ui/Toggle", () => ({
  Toggle: ({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) => (
    <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
  ),
}));

function stubInfo(privacyLevelOptions: string[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        creatorAvatarUrl: null,
        creatorUsername: "creator",
        creatorNickname: "Creator",
        privacyLevelOptions,
        commentDisabled: false,
        duetDisabled: false,
        stitchDisabled: false,
        maxVideoPostDurationSec: 600,
      }),
    }),
  );
}

function mount(settings: Partial<TikTokSettings>, onChange = vi.fn<(s: TikTokSettings) => void>()) {
  render(
    <TikTokPostSettings
      accountId="acc1"
      username="creator"
      settings={{ ...DEFAULT_TIKTOK_SETTINGS, ...settings }}
      onChange={onChange}
    />,
  );
  return onChange;
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe("TikTok privacy dropdown — CSG rules survive the standard dropdown", () => {
  it("has no default, and picking SELF_ONLY forces comment/duet/stitch off", async () => {
    stubInfo(["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"]);
    const onChange = mount({ privacyLevel: "" as TikTokSettings["privacyLevel"] });
    const trigger = await screen.findByTestId("tiktok-privacy-acc1");
    expect(selectedText(trigger)).toBe("Select who can view…");

    await pickOption(trigger, "Only me");
    await waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          privacyLevel: "SELF_ONLY",
          allowComment: false,
          allowDuet: false,
          allowStitch: false,
        }),
      ),
    );
  });

  it("disables SELF_ONLY for branded content, with the CSG tooltip", async () => {
    stubInfo(["PUBLIC_TO_EVERYONE", "SELF_ONLY"]);
    mount({ disclosureEnabled: true, isBrandedContent: true });
    const trigger = await screen.findByTestId("tiktok-privacy-acc1");
    const selfOnly = openOptions(trigger).find((o) => /Only me/.test(o.textContent ?? ""));
    expect(selfOnly).toBeDefined();
    expect(selfOnly).toHaveAttribute("aria-disabled", "true");
    // The shadcn item sets data-[disabled]:pointer-events-none, so the
    // tooltip row takes pointer events back for the WHOLE row (padding
    // included), not only for a span around its text.
    expect(selfOnly).toHaveAttribute(
      "title",
      "Branded content visibility cannot be set to private.",
    );
    expect(selfOnly).toHaveClass("data-[disabled]:pointer-events-auto");
    expect(selfOnly).not.toHaveClass("data-[disabled]:pointer-events-none");
    expect(selfOnly).toHaveTextContent("Only me (branded content cannot be private)");
  });

  it("disables the whole control when TikTok returns no options", async () => {
    stubInfo([]);
    mount({});
    const trigger = await screen.findByTestId("tiktok-privacy-acc1");
    expect(trigger).toBeDisabled();
    expect(selectedText(trigger)).toBe("No privacy options available");
  });
});
