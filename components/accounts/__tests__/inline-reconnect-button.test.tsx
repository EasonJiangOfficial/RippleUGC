// @vitest-environment jsdom
/**
 * The inline Reconnect control: it appears exactly where the app tells a
 * creator to reconnect, it carries the account's campaign, and it never
 * appears for a healthy account.
 *
 * Every one of these fails without the change — before it, the composer's
 * TikTok panel said "Reconnect this TikTok account to continue" and offered
 * nothing to click, and the only reconnect button in the app
 * (AccountsContent) launched `/api/oauth/tiktok` with no campaign at all.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import {
  reconnectStartUrl,
  toReconnectPlatform,
  InlineReconnectButton,
} from "@/components/accounts/InlineReconnectButton";
import { TikTokPostSettings, DEFAULT_TIKTOK_SETTINGS } from "@/components/posts/TikTokPostSettings";

const HEALTHY = {
  creatorAvatarUrl: null,
  creatorUsername: "writingwitheason",
  creatorNickname: "Eason",
  privacyLevelOptions: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"],
  commentDisabled: false,
  duetDisabled: false,
  stitchDisabled: false,
  maxVideoPostDurationSec: null,
};

/** The owner's reported production shape: a lapsed provider credential. */
const STALE_ERROR = {
  error:
    "TikTok API failed: The access token is invalid or not found in the request.",
  campaignId: "camp-42",
};

function stubFetch(ok: boolean, body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok, json: async () => body }) as unknown as Response),
  );
}

function renderPanel() {
  render(
    <TikTokPostSettings
      accountId="acc-1"
      username="writingwitheason"
      settings={DEFAULT_TIKTOK_SETTINGS}
      onChange={() => {}}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("reconnectStartUrl", () => {
  it("carries the account's campaign", () => {
    expect(reconnectStartUrl("tiktok", "camp-42")).toBe(
      "/api/oauth/tiktok?campaignId=camp-42",
    );
  });

  it("emits no campaignId param at all when the account has no campaign", () => {
    for (const none of [null, undefined, ""]) {
      const url = reconnectStartUrl("instagram", none);
      expect(url).toBe("/api/oauth/instagram");
      expect(url).not.toContain("campaignId");
      expect(url).not.toContain("undefined");
    }
  });

  it("encodes the campaign id", () => {
    expect(reconnectStartUrl("youtube", "a b&c")).toBe(
      "/api/oauth/youtube?campaignId=a%20b%26c",
    );
  });
});

describe("toReconnectPlatform", () => {
  it("accepts the four connectable platforms in any casing", () => {
    expect(toReconnectPlatform("TIKTOK")).toBe("tiktok");
    expect(toReconnectPlatform("instagram")).toBe("instagram");
    expect(toReconnectPlatform("YouTube")).toBe("youtube");
    expect(toReconnectPlatform("FACEBOOK")).toBe("facebook");
  });

  it("refuses anything we cannot start a connect for", () => {
    for (const bad of [null, undefined, "", "twitter", "drive"]) {
      expect(toReconnectPlatform(bad)).toBeNull();
    }
  });
});

describe("InlineReconnectButton", () => {
  it("renders nothing for a platform with no connect flow", () => {
    render(<InlineReconnectButton platform="twitter" campaignId="camp-42" />);
    expect(screen.queryByTestId("inline-reconnect-button")).toBeNull();
  });

  it("targets the platform's connect route with the campaign", () => {
    render(<InlineReconnectButton platform="TIKTOK" campaignId="camp-42" />);
    expect(
      screen.getByTestId("inline-reconnect-button").getAttribute(
        "data-reconnect-href",
      ),
    ).toBe("/api/oauth/tiktok?campaignId=camp-42");
  });
});

describe("the composer's TikTok panel", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", undefined);
  });

  it("offers a reconnect control on a stale account, carrying its campaign", async () => {
    stubFetch(false, STALE_ERROR);
    renderPanel();

    const button = await screen.findByTestId("inline-reconnect-button");
    expect(button.getAttribute("data-reconnect-href")).toBe(
      "/api/oauth/tiktok?campaignId=camp-42",
    );
  });

  it("still produces a valid connect URL when the account has no campaign", async () => {
    stubFetch(false, { error: "TikTok API failed: dead token", campaignId: null });
    renderPanel();

    const button = await screen.findByTestId("inline-reconnect-button");
    const href = button.getAttribute("data-reconnect-href");
    expect(href).toBe("/api/oauth/tiktok");
    expect(href).not.toContain("undefined");
  });

  it("offers NO reconnect control for a healthy account", async () => {
    stubFetch(true, HEALTHY);
    renderPanel();

    // Wait for the loaded state, then assert the control is absent.
    await waitFor(() =>
      expect(screen.getByTestId("tiktok-settings-acc-1")).toBeTruthy(),
    );
    expect(screen.queryByTestId("inline-reconnect-button")).toBeNull();
  });
});
