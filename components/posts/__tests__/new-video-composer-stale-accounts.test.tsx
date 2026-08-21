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
  needsProviderReconnect: false,
};

/** The production shape: null expiry, healthy credential, retired provider. */
const CUTOVER_STALE: ComposerAccount = {
  id: "acc-dead",
  platform: "INSTAGRAM",
  username: "ghostcam",
  tokenExpiresAt: null,
  tokenExpired: false,
  needsProviderReconnect: true,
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

/** Plan path, single campaign: reference -> caption -> platforms. */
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
  await user.click(advanceButton());
  await user.click(advanceButton());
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

  it("is true for a genuinely expired direct-provider token", () => {
    expect(
      composerAccountIsStale({
        ...HEALTHY,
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

  it("reads an explicit false on either flag as healthy", () => {
    expect(
      composerAccountIsStale({
        ...HEALTHY,
        tokenExpired: false,
        needsProviderReconnect: false,
      }),
    ).toBe(false);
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
        /All 3 accounts on this campaign need to be reconnected/i,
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
      screen.getByText(/No live accounts on this campaign yet/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Connect an account/ }),
    ).toBeInTheDocument();
  });
});

describe("the submit body, after the roster moves underneath the selection", () => {
  /** Walk Plan -> reference -> caption -> platforms, pick @livecam, go on. */
  async function pickLiveThenSchedule(
    user: ReturnType<typeof userEvent.setup>,
  ) {
    const view = render(
      <NewVideoComposer
        campaigns={[MIXED]}
        onCreated={vi.fn()}
        onConnectAccounts={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: /^Plan/ }));
    await user.click(advanceButton());
    await user.click(advanceButton());
    await user.click(screen.getByRole("button", { name: /livecam/ }));
    await user.click(advanceButton());
    return view;
  }

  /** Every PATCH body this render sent to /api/posts/<id>. */
  function patchedBodies(): Array<Record<string, unknown>> {
    const calls = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls;
    return calls
      .filter(
        ([url, init]) =>
          String(url).startsWith("/api/posts/") &&
          (init as RequestInit | undefined)?.method === "PATCH",
      )
      .map(([, init]) =>
        JSON.parse(String((init as RequestInit).body)),
      );
  }

  it("sends the picked account while it is still live", async () => {
    const user = userEvent.setup();
    await pickLiveThenSchedule(user);
    await user.click(screen.getByRole("button", { name: /Schedule it/ }));
    const bodies = patchedBodies();
    expect(bodies).toHaveLength(1);
    expect(bodies[0].postToAccountIds).toEqual(["acc-live"]);
  });

  it("does NOT schedule against an account that went stale after it was picked", async () => {
    // The composer stays mounted while `campaigns` is refetched — the
    // Reconnect button on the platforms step opens the accounts modal, and
    // closing it refetches. So the very row the creator picked can come back
    // flagged. Scheduling it would queue a post that can never publish.
    const user = userEvent.setup();
    const { rerender } = await pickLiveThenSchedule(user);

    rerender(
      <NewVideoComposer
        campaigns={[
          {
            ...MIXED,
            connectedAccounts: [
              { ...HEALTHY, needsProviderReconnect: true },
              CUTOVER_STALE,
            ],
          },
        ]}
        onCreated={vi.fn()}
        onConnectAccounts={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Schedule it/ }));

    expect(patchedBodies()).toHaveLength(0);
    expect(hoisted.toast.error).toHaveBeenCalledWith(
      "Pick at least one account.",
    );
    // And it sends the creator back to the step that can fix it.
    expect(
      screen.getByRole("heading", { level: 2 }).textContent?.trim(),
    ).toBe("Where should it post?");
  });
});
