// @vitest-environment jsdom
/**
 * Snapchat was only ever reachable through boosted posting (Swello), which
 * ended 2026-10-21 (owner: "boosted posting no longer exists"). The composer's
 * platform step must never offer a Snapchat row as a target, whatever the
 * account list still carries, and must show no boosted settings or copy.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { PlatformsStep } from "@/components/posts/composer/ComposerPlatformsStep";
import type { ComposerAccount } from "@/components/posts/composer/NewVideoComposer";

const IG: ComposerAccount = {
  id: "ig-1",
  platform: "INSTAGRAM",
  username: "creator_ig",
  tokenExpiresAt: null,
  swelloInstagramAvailable: true,
  swelloFacebookCrosspostAvailable: true,
  boostedFacebookCrosspost: true,
};
const SNAP: ComposerAccount = {
  id: "sc-1",
  platform: "SNAPCHAT",
  username: "creator_snap",
  tokenExpiresAt: null,
};

function renderStep(accounts: ReadonlyArray<ComposerAccount>, accountIds: string[] = []) {
  return render(
    <PlatformsStep
      hasCampaigns
      accounts={accounts}
      accountIds={accountIds}
      onToggleAccount={vi.fn()}
      onConnectAccounts={vi.fn()}
      advancedOpen
      onToggleAdvanced={vi.fn()}
      tiktokSelected={[]}
      youtubeSelected={[]}
      instagramSelected={accounts.filter((a) => accountIds.includes(a.id) && a.platform === "INSTAGRAM")}
      tiktokByAccount={{}}
      resolveYouTube={() => ({ title: "", privacy: "public", categoryId: "22", madeForKids: false })}
      instagramByAccount={{}}
      setTiktokByAccount={vi.fn()}
      setYoutubeByAccount={vi.fn()}
      setInstagramByAccount={vi.fn()}
    />,
  );
}

describe("ComposerPlatformsStep — no Snapchat, no boosted settings", () => {
  it("offers no SNAPCHAT row, even when the account list carries one", () => {
    renderStep([IG, SNAP]);
    expect(screen.getByRole("button", { name: /creator_ig/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /creator_snap/ })).toBeNull();
    expect(screen.queryByText(/snapchat/i)).toBeNull();
  });

  it("treats a Snapchat-only list as empty and offers the connect fix", () => {
    renderStep([SNAP]);
    expect(screen.queryByRole("button", { name: /creator_snap/ })).toBeNull();
    expect(screen.getByRole("button", { name: /connect an account/i })).toBeTruthy();
  });

  it("shows the normal Instagram settings and no boosted or Facebook cross-post control", () => {
    renderStep([IG], ["ig-1"]);
    expect(document.body.textContent).not.toMatch(/boost|swello|cross-post/i);
    expect(screen.queryByRole("button", { name: /Facebook cross-post/i })).toBeNull();
  });
});
