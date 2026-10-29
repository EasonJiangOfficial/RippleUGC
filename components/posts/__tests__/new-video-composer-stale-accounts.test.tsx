// @vitest-environment jsdom
/**
 * The composer must not offer an account that cannot publish.
 *
 * It filtered on `!a.tokenExpiresAt || new Date(a.tokenExpiresAt) > new Date()`
 * — and `tokenExpiresAt` is NULL on every stored row (Post for Me refreshes
 * its own tokens, so we never wrote one). The filter therefore excluded
 * NOTHING, ever. With the Post for Me subscription lapsed, that meant the
 * accounts modal showed a red "Needs Reconnect" badge while the composer, two
 * clicks away, listed the same account as a live target and said "3 accounts".
 * Every post scheduled against it failed.
 *
 * Harness lifted from new-video-composer-platform-gate.test.tsx.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const hoisted = vi.hoisted(() => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  },
}));

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const {
            initial,
            animate,
            exit,
            transition,
            whileTap,
            whileHover,
            variants,
            layout,
            layoutId,
            ...rest
          } = props;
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
vi.mock("@/components/posts/InspirationPickerPanel", () => ({
  InspirationPickerPanel: () => null,
}));
vi.mock("@/components/posts/InstagramPostSettings", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/posts/InstagramPostSettings")>();
  return { ...actual, InstagramPostSettings: () => <div /> };
});

import {
  NewVideoComposer,
  composerAccountIsStale,
  type ComposerAccount,
  type ComposerCampaign,
} from "@/components/posts/composer/NewVideoComposer";

const HEALTHY: ComposerAccount = {
  id: "acc-live",
  platform: "INSTAGRAM",
  username: "livecam",
  tokenExpiresAt: null,
  tokenExpired: false,
};

/** The production shape: null expiry, credential observed dead. */
const CUTOVER_STALE: ComposerAccount = {
  id: "acc-dead",
  platform: "INSTAGRAM",
  username: "ghostcam",
  tokenExpiresAt: null,
  tokenExpired: true,
};

const MIXED: ComposerCampaign = {
  id: "camp-1",
  name: "Glow Skincare",
  defaultHashtags: null,
  connectedAccounts: [HEALTHY, CUTOVER_STALE],
};

const ALL_STALE: ComposerCampaign = {
  ...MIXED,
  connectedAccounts: [CUTOVER_STALE],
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

const advanceButton = () =>
  screen.getByRole("button", { name: /Continue|Schedule it/ });

/**
 * Plan path, single campaign, no editor: reference -> caption -> platforms.
 *
 * ⚠️ TWO PRESSES, NOT THREE. It used to be three because the third was a
 * NO-OP: the platforms step blocked with nothing selected, so the extra click
 * landed on a disabled button. Platform selection is opt-OUT now (owner,
 * 2026-08-10) — every eligible account arrives ticked, so Continue is live on
 * the platforms step and a third press would walk straight past the step this
 * whole file is about. The heading assertion below is the real guard either
 * way.
 */
async function toPlatforms(
  user: ReturnType<typeof userEvent.setup>,
  campaign: ComposerCampaign,
  onConnectAccounts = vi.fn(),
) {
  render(
    <NewVideoComposer
      campaigns={[campaign]}
      onCreated={vi.fn()}
      onConnectAccounts={onConnectAccounts}
    />,
  );
  await user.click(screen.getByRole("button", { name: /^Plan/ }));
  // The count screen: these walks are the SINGLE flow.
  await user.click(screen.getByRole("button", { name: /^Just one/ }));
  await user.click(advanceButton()); // reference -> caption
  await user.click(advanceButton()); // caption -> platforms
  expect(
    screen.getByRole("heading", { level: 2 }).textContent?.trim(),
  ).toBe("Where should it post?");
  return onConnectAccounts;
}

describe("composerAccountIsStale", () => {
  it("is true for a retired-provider account with a NULL expiry (the 503-row case)", () => {
    expect(composerAccountIsStale(CUTOVER_STALE)).toBe(true);
  });

  it("is true for a dead credential", () => {
    expect(
      composerAccountIsStale({ ...HEALTHY, tokenExpired: true }),
    ).toBe(true);
  });

  it("keeps a refreshable direct YouTube account selectable when server health is false", () => {
    expect(composerAccountIsStale({ ...HEALTHY, platform: "YOUTUBE", provider: "YOUTUBE_DIRECT", tokenExpired: false, tokenExpiresAt: "2020-01-01T00:00:00.000Z" })).toBe(false);
  });

  it("is true for a genuinely expired direct-provider token", () => {
    expect(
      composerAccountIsStale({
        ...HEALTHY,
        tokenExpired: undefined,
        tokenExpiresAt: "2020-01-01T00:00:00.000Z",
      }),
    ).toBe(true);
  });

  it("is false for a healthy account, and for one with no flags at all", () => {
    expect(composerAccountIsStale(HEALTHY)).toBe(false);
    expect(
      composerAccountIsStale({
        id: "x",
        platform: "TIKTOK",
        username: "y",
        tokenExpiresAt: null,
      }),
    ).toBe(false);
  });
});

describe("the platforms step", () => {
  it("does not offer a stale account as a selectable target", async () => {
    const user = userEvent.setup();
    await toPlatforms(user, MIXED);
    // The healthy one is a real, pressable target.
    expect(
      screen.getByRole("button", { name: /livecam/ }),
    ).toHaveAttribute("aria-pressed");
    // The stale one is named but cannot be picked.
    expect(
      screen.queryByRole("button", { name: /ghostcam/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("@ghostcam")).toBeInTheDocument();
    expect(screen.getByTestId("composer-stale-account")).toBeInTheDocument();
  });

  it("gives the creator a way to reconnect it", async () => {
    const user = userEvent.setup();
    const onConnect = await toPlatforms(user, MIXED);
    await user.click(screen.getByRole("button", { name: /^Reconnect$/ }));
    expect(onConnect).toHaveBeenCalled();
  });

  it("explains the empty state when the ONLY account is stale", async () => {
    const user = userEvent.setup();
    const onConnect = await toPlatforms(user, ALL_STALE);
    expect(
      screen.getByText(/needs to be reconnected before Ripple can publish/i),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Reconnect$/ }));
    expect(onConnect).toHaveBeenCalled();
  });
});

describe("the campaign picker's account count", () => {
  it("counts only what the next step will offer", async () => {
    const user = userEvent.setup();
    render(
      <NewVideoComposer
        campaigns={[MIXED, { ...ALL_STALE, id: "camp-2", name: "Dead Co" }]}
        onCreated={vi.fn()}
        onConnectAccounts={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: /^Plan/ }));
    // The count screen: these walks are the SINGLE flow.
    await user.click(screen.getByRole("button", { name: /^Just one/ }));
    // MIXED has two rows, one of which cannot publish.
    expect(screen.getByText(/^1 account$/)).toBeInTheDocument();
    // Dead Co's single row cannot publish either.
    expect(screen.getByText(/^0 accounts$/)).toBeInTheDocument();
  });
});

describe("the boundary between live and stale", () => {
  it("treats an expiry of RIGHT NOW as stale, not live", () => {
    // The old filter was `new Date(a.tokenExpiresAt) > new Date()`, so an
    // account expiring this instant read as live. A token that expires now is
    // a token that cannot publish now.
    expect(
      composerAccountIsStale({
        ...HEALTHY,
        tokenExpired: undefined,
        tokenExpiresAt: new Date().toISOString(),
      }),
    ).toBe(true);
  });

  it("leaves a future expiry alone", () => {
    expect(
      composerAccountIsStale({
        ...HEALTHY,
        tokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      }),
    ).toBe(false);
  });

  it("reads an explicit false as healthy", () => {
    expect(
      composerAccountIsStale({ ...HEALTHY, tokenExpired: false }),
    ).toBe(false);
  });

  /**
   * The #1396 regression, pinned. `provider` is not a field the composer's
   * staleness rule may ever read: a healthy OUTSTAND row publishes fine while
   * POST_FOR_ME is the default, and must stay SELECTABLE.
   */
  it("keeps a healthy account selectable whatever provider it is on", () => {
    for (const provider of ["OUTSTAND", "POST_FOR_ME", "META_DIRECT"]) {
      expect(
        composerAccountIsStale({
          ...HEALTHY,
          ...({ provider } as Record<string, unknown>),
        }),
      ).toBe(false);
    }
  });
});

describe("the empty state says WHICH kind of empty", () => {
  const stale = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      ...CUTOVER_STALE,
      id: `dead-${i}`,
      username: `ghost${i}`,
    }));

  it("counts the accounts when every one of several is stale", async () => {
    const user = userEvent.setup();
    await toPlatforms(user, { ...MIXED, connectedAccounts: stale(3) });
    expect(
      screen.getByText(
        /All 3 accounts on this UGC deal need to be reconnected/i,
      ),
    ).toBeInTheDocument();
  });

  it("offers Reconnect — not 'Connect an account' — when the fix is a reconnect", async () => {
    const user = userEvent.setup();
    await toPlatforms(user, ALL_STALE);
    expect(
      screen.getByRole("button", { name: /^Reconnect$/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Connect an account/ }),
    ).not.toBeInTheDocument();
  });

  it("keeps the plain 'no accounts yet' copy for a campaign with none", async () => {
    // The staleness branch must not swallow the ORIGINAL empty state: a
    // campaign nobody ever connected an account to has nothing to reconnect.
    const user = userEvent.setup();
    await toPlatforms(user, { ...MIXED, connectedAccounts: [] });
    expect(
      screen.getByText(/No live accounts on this UGC deal yet/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Connect an account/ }),
    ).toBeInTheDocument();
  });
});
