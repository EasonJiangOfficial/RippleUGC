// @vitest-environment jsdom
/**
 * A tracking-only account (provider PUBLIC_HANDLE — a coach added it by
 * username) is NEVER a posting target. Proven here for the composer's
 * platforms step and deal counts, the batch row settings, the unmounted
 * BatchPostPanel roster, and the create page's account wiring.
 *
 * Composer harness lifted from new-video-composer-stale-accounts.test.tsx.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const hoisted = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn() },
}));

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, whileHover, variants, layout, layoutId, ...rest } = props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    LayoutGroup: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});
vi.mock("@/lib/toast-context", () => ({ useToast: () => hoisted.toast }));
vi.mock("@/components/posts/InspirationPickerPanel", () => ({ InspirationPickerPanel: () => null }));
vi.mock("@/components/posts/InstagramPostSettings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/posts/InstagramPostSettings")>();
  return { ...actual, InstagramPostSettings: () => <div /> };
});

import {
  NewVideoComposer,
  composerAccountCanPost,
  type ComposerAccount,
  type ComposerCampaign,
} from "@/components/posts/composer/NewVideoComposer";
import {
  resolveBatchPostSettings,
  seedBatchPostSettings,
} from "@/components/posts/composer/batch-post-settings";
import { PUBLIC_HANDLE_PROVIDER } from "@/lib/connected-account/rails";
import { textOutsideTrackingNotice } from "./helpers/tracking-only-notice";

const LOGIN: ComposerAccount = {
  id: "acc-login",
  platform: "INSTAGRAM",
  username: "livecam",
  tokenExpiresAt: null,
  tokenExpired: false,
  provider: "POST_FOR_ME",
};

/** Healthy by every token signal — only the provider marks it. */
const TRACKING: ComposerAccount = {
  id: "acc-handle",
  platform: "TIKTOK",
  username: "trackcam",
  tokenExpiresAt: null,
  tokenExpired: false,
  provider: PUBLIC_HANDLE_PROVIDER,
};

const MIXED: ComposerCampaign = {
  id: "camp-1",
  name: "Glow Skincare",
  defaultHashtags: null,
  connectedAccounts: [LOGIN, TRACKING],
};

const TRACKING_ONLY: ComposerCampaign = {
  id: "camp-2",
  name: "Tracked Co",
  defaultHashtags: null,
  connectedAccounts: [TRACKING],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ id: "draft-1" }),
      text: async () => JSON.stringify({ id: "draft-1" }),
    })),
  );
});

const advance = () => screen.getByRole("button", { name: /Continue|Schedule it/ });

async function toPlatforms(campaign: ComposerCampaign) {
  const user = userEvent.setup();
  render(<NewVideoComposer campaigns={[campaign]} onCreated={vi.fn()} onConnectAccounts={vi.fn()} />);
  await user.click(screen.getByRole("button", { name: /^Plan/ }));
  await user.click(screen.getByRole("button", { name: /^Just one/ }));
  await user.click(advance()); // reference -> caption
  await user.click(advance()); // caption -> platforms
  expect(screen.getByRole("heading", { level: 2 }).textContent?.trim()).toBe("Where should it post?");
}

describe("the composer's platforms step", () => {
  it("offers the login account and never the tracking-only one", async () => {
    await toPlatforms(MIXED);
    expect(screen.getByRole("button", { name: /livecam/ })).toHaveAttribute("aria-pressed");
    expect(screen.queryByRole("button", { name: /trackcam/ })).not.toBeInTheDocument();
    // Named once, in the reconnect notice (owner 2026-11-03), and nowhere else.
    expect(screen.getByTestId("tracking-only-notice")).toHaveTextContent("@trackcam on TikTok is tracking only.");
    expect(textOutsideTrackingNotice()).not.toContain("trackcam");
  });

  it("a deal with only a tracking-only account offers nothing to post to, and says why", async () => {
    await toPlatforms(TRACKING_ONLY);
    expect(screen.queryByRole("button", { name: /trackcam/ })).not.toBeInTheDocument();
    // The notice REPLACES the generic empty state (owner 2026-11-03).
    expect(screen.getByTestId("tracking-only-notice")).toHaveTextContent("@trackcam on TikTok is tracking only.");
    expect(screen.queryByText(/No live accounts on this UGC deal yet/)).not.toBeInTheDocument();
  });
});

describe("the composer's deal account count", () => {
  it("does not count a tracking-only account", async () => {
    const user = userEvent.setup();
    render(
      <NewVideoComposer campaigns={[MIXED, TRACKING_ONLY]} onCreated={vi.fn()} onConnectAccounts={vi.fn()} />,
    );
    await user.click(screen.getByRole("button", { name: /^Plan/ }));
    await user.click(screen.getByRole("button", { name: /^Just one/ }));
    expect(screen.getByText(/^1 account$/)).toBeInTheDocument();
    expect(screen.getByText(/^0 accounts$/)).toBeInTheDocument();
  });

  it("composerAccountCanPost: live login yes, tracking-only no", () => {
    expect(composerAccountCanPost(LOGIN)).toBe(true);
    expect(composerAccountCanPost(TRACKING)).toBe(false);
  });
});

describe("batch row settings", () => {
  it("never seed a tracking-only account, on either rail", () => {
    expect(seedBatchPostSettings("NORMAL", [LOGIN, TRACKING]).selectedAccountIds).toEqual(["acc-login"]);
    expect(seedBatchPostSettings("BOOSTED", [LOGIN, TRACKING]).selectedAccountIds).toEqual([]);
  });

  it("drop a tracking-only id even if a stored row names it", () => {
    const row = resolveBatchPostSettings({
      ref: "r1",
      settingsByRef: {
        r1: {
          rail: "NORMAL",
          selectedAccountIds: ["acc-login", "acc-handle"],
          tiktokByAccount: {},
          youtubeByAccount: {},
          instagramByAccount: {},
          facebookByAccount: {},
        },
      },
      campaignAccounts: [LOGIN, TRACKING],
    });
    expect(row.selectedAccountIds).toEqual(["acc-login"]);
  });
});

describe("source wiring", () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

  it("the create page forwards `provider` on every account it hands a picker", () => {
    const src = read("app/posts/create/page.tsx");
    // Each account map handed to the composer / slideout (3 today).
    const maps = src.split(/(?:connectedAccounts|campaignAccounts)[=:]\s*\{?\(\s*(?:c|campaign)\??\.connectedAccounts \?\? \[\]\)\.map\(/).slice(1);
    expect(maps.length).toBeGreaterThanOrEqual(3);
    for (const body of maps) {
      expect(body.slice(0, body.indexOf("}))") + 3)).toContain("provider: a.provider ?? null");
    }
  });

  it("the create page's setup gate does not count tracking-only accounts", () => {
    expect(read("app/posts/create/page.tsx")).toMatch(
      /hasLinkedAccountCampaign = campaigns\.some\(\(c\) =>\s*\(c\.connectedAccounts \?\? \[\]\)\.some\(\(a\) => !isTrackingOnlyAccount\(a\)\)/,
    );
  });

  it("the unmounted BatchPostPanel roster excludes tracking-only accounts too", () => {
    const src = read("components/posts/composer/BatchPostPanel.tsx");
    expect(src).toContain("!isTrackingOnlyAccount(a)");
    expect(src).toContain("return eligibleAccounts(campaign ? campaign.connectedAccounts : []);");
  });
});
