// @vitest-environment jsdom
/**
 * The error panel must not promise that reconnecting fixes it.
 *
 * Every Outstand TikTok account hit this panel with "The access token is
 * invalid or not found in the request." and the copy told the creator to
 * "Reconnect this TikTok account to continue" — advice that rewrites the same
 * placeholder token and can never work. The copy now says the failure may be
 * ours.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import {
  TikTokPostSettings,
  DEFAULT_TIKTOK_SETTINGS,
} from "@/components/posts/TikTokPostSettings";

vi.mock("@/components/ui/Toggle", () => ({
  Toggle: ({ checked }: { checked: boolean }) => (
    <input type="checkbox" checked={checked} readOnly />
  ),
}));

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe("TikTokPostSettings — unavailable copy", () => {
  it("does not tell the creator that reconnecting will fix it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        json: async () => ({
          error:
            "TikTok API failed: The access token is invalid or not found in the request.",
        }),
      }),
    );

    render(
      <TikTokPostSettings
        accountId="acc1"
        username="writingwitheason"
        settings={{ ...DEFAULT_TIKTOK_SETTINGS }}
        onChange={vi.fn()}
      />,
    );

    await waitFor(() =>
      expect(
        screen.getByText(/TikTok settings unavailable/i),
      ).toBeInTheDocument(),
    );

    const panel = screen.getByText(/TikTok settings unavailable/i).parentElement!
      .parentElement!;
    expect(panel.textContent).not.toMatch(
      /Reconnect this TikTok account to continue/i,
    );
    expect(panel.textContent).toMatch(/reconnecting will not fix it/i);
  });
});
