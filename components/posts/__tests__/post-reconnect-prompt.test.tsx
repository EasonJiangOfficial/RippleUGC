// @vitest-environment jsdom
/**
 * Owner, 2026-11-03: *"then in the ui if they want to post tell them to
 * connect their accounts again to post"*.
 *
 * A tracking-only account (provider PUBLIC_HANDLE, added by username) is
 * hidden from every posting picker. The picker now says why, names the
 * account, and links to the Accounts surface; with nothing else postable the
 * notice REPLACES the empty state. Covered: the shared notice, the shared
 * platforms step (composer single + batch rows + BatchPostPanel), and the
 * Auto Poster page's no-account prompt. Slideout and Drive are in their own
 * tracking-only-*.test.tsx files.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

vi.mock("framer-motion", () => {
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
vi.mock("next/navigation", () => ({
  usePathname: () => "/posts/create",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams("tab=planner"),
}));
vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { id: "creator-fixture", role: "CREATOR", teamMemberships: [] } },
    status: "authenticated",
    update: vi.fn(),
  }),
}));
vi.mock("@/lib/oauth-popup", () => ({
  openOAuthPopup: vi.fn(),
  launchOAuthWithPopupFallback: vi.fn(() => ({ mode: "popup", window: null })),
}));
vi.mock("@/components/posts/PostPlannerTable", () => ({
  PostPlannerTable: () => <div data-testid="planner-table" />,
}));
vi.mock("@/components/posts/PostCalendar", () => ({
  PostCalendar: () => <div data-testid="planner-calendar" />,
}));
vi.mock("@/components/creator/CreatorWorkspaceHub", () => ({
  CreatorWorkspaceHub: () => <div data-testid="workspace-hub" />,
}));

import { TrackingOnlyNotice } from "@/components/posts/AccountReconnectBanner";
import { PlatformsStep } from "@/components/posts/composer/ComposerPlatformsStep";
import type { ComposerAccount } from "@/components/posts/composer/NewVideoComposer";
import { ToastProvider } from "@/lib/toast-context";
import AutoPosterPageBare from "@/app/posts/create/page";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import { PUBLIC_HANDLE_PROVIDER } from "@/lib/connected-account/rails";

const LOGIN: ComposerAccount = {
  id: "acc-login", platform: "INSTAGRAM", username: "livecam",
  tokenExpiresAt: null, tokenExpired: false, provider: "POST_FOR_ME",
};
const TRACK_A: ComposerAccount = {
  id: "acc-a", platform: "TIKTOK", username: "maya.tracks",
  tokenExpiresAt: null, tokenExpired: false, provider: PUBLIC_HANDLE_PROVIDER,
};
const TRACK_B: ComposerAccount = {
  id: "acc-b", platform: "YOUTUBE", username: "mayatube",
  tokenExpiresAt: null, tokenExpired: false, provider: PUBLIC_HANDLE_PROVIDER,
};

const notice = () => screen.queryByTestId("tracking-only-notice");
const connectLink = () => screen.getByRole("link", { name: /Connect accounts/ });

describe("TrackingOnlyNotice", () => {
  it("names one tracking-only account", () => {
    render(<TrackingOnlyNotice accounts={[TRACK_A]} />);
    expect(notice()).toHaveTextContent("@maya.tracks on TikTok is tracking only.");
    expect(notice()).toHaveTextContent("Connect it again to post from Ripple.");
  });

  it("names several, so the student knows which to log in to", () => {
    render(<TrackingOnlyNotice accounts={[TRACK_A, TRACK_B]} />);
    expect(notice()).toHaveTextContent("@maya.tracks on TikTok and @mayatube on YouTube are tracking only.");
    expect(notice()).toHaveTextContent("Connect them again to post from Ripple.");
  });

  it("names three, then counts the rest", () => {
    const more = ["c1", "c2", "c3", "c4", "c5"].map((u) => ({ ...TRACK_A, id: u, username: u }));
    render(<TrackingOnlyNotice accounts={more} />);
    expect(notice()).toHaveTextContent("@c1 on TikTok, @c2 on TikTok, @c3 on TikTok and 2 more are tracking only.");
  });

  it("links to the Accounts surface", () => {
    render(<TrackingOnlyNotice accounts={[TRACK_A]} />);
    expect(connectLink()).toHaveAttribute("href", ACCOUNTS_SURFACE_PATH);
  });

  it("opens the Accounts surface in place when the host can", () => {
    const onConnect = vi.fn();
    render(<TrackingOnlyNotice accounts={[TRACK_A]} onConnect={onConnect} />);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    connectLink().dispatchEvent(click);
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(click.defaultPrevented).toBe(true);
  });

  it("renders nothing with no tracking-only accounts", () => {
    const { container } = render(<TrackingOnlyNotice accounts={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

function renderStep(props: Partial<React.ComponentProps<typeof PlatformsStep>>) {
  const onConnectAccounts = vi.fn();
  render(
    <PlatformsStep
      hasCampaigns
      accounts={[]}
      accountIds={[]}
      onToggleAccount={vi.fn()}
      onConnectAccounts={onConnectAccounts}
      advancedOpen={false}
      onToggleAdvanced={vi.fn()}
      tiktokSelected={[]}
      youtubeSelected={[]}
      instagramSelected={[]}
      tiktokByAccount={{}}
      resolveYouTube={() => ({}) as never}
      instagramByAccount={{}}
      setTiktokByAccount={vi.fn()}
      setYoutubeByAccount={vi.fn()}
      setInstagramByAccount={vi.fn()}
      {...props}
    />,
  );
  return { onConnectAccounts };
}

describe("the platforms step (composer, batch rows, BatchPostPanel)", () => {
  it("shows the notice under the picker when one account is tracking only", () => {
    renderStep({ accounts: [LOGIN], trackingAccounts: [TRACK_A] });
    expect(screen.getByRole("button", { name: /livecam/ })).toBeInTheDocument();
    expect(notice()).toHaveTextContent("@maya.tracks on TikTok is tracking only.");
  });

  it("names several tracking-only accounts", () => {
    renderStep({ accounts: [LOGIN], trackingAccounts: [TRACK_A, TRACK_B] });
    expect(notice()).toHaveTextContent("@maya.tracks on TikTok and @mayatube on YouTube are tracking only.");
  });

  it("replaces the empty state when nothing can post", () => {
    renderStep({ accounts: [], trackingAccounts: [TRACK_A] });
    expect(notice()).toBeInTheDocument();
    expect(screen.queryByText(/No live accounts on this UGC deal yet/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Connect an account" })).not.toBeInTheDocument();
  });

  it("links to the Accounts surface and opens it in place", () => {
    const { onConnectAccounts } = renderStep({ accounts: [], trackingAccounts: [TRACK_A] });
    expect(connectLink()).toHaveAttribute("href", ACCOUNTS_SURFACE_PATH);
    fireEvent.click(connectLink());
    expect(onConnectAccounts).toHaveBeenCalledTimes(1);
  });

  it("keeps a stale account's reconnect row beside the notice", () => {
    const stale = { ...LOGIN, id: "acc-stale", username: "deadcam", tokenExpired: true };
    renderStep({ accounts: [], trackingAccounts: [TRACK_A], staleAccounts: [stale] });
    expect(notice()).toBeInTheDocument();
    expect(screen.getByTestId("composer-stale-account")).toHaveTextContent("@deadcam");
  });

  it("does not appear with no tracking-only accounts", () => {
    renderStep({ accounts: [] });
    expect(notice()).not.toBeInTheDocument();
    expect(screen.getByText("No live accounts on this UGC deal yet.")).toBeInTheDocument();
  });
});

describe("the Auto Poster page's no-account prompt", () => {
  let accountsBody: unknown[] = [];
  const TRACKED_DEAL = {
    id: "c1", name: "Acme", color: "#111", defaultHashtags: null, brand: null,
    connectedAccounts: [{ id: "acc-a", platform: "TIKTOK", username: "maya.tracks", tokenExpiresAt: null, provider: PUBLIC_HANDLE_PROVIDER }],
    _count: { scheduledPosts: 0 },
  };

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => {
      const u = String(url);
      const res = (body: unknown) => Promise.resolve({
        ok: true, status: 200, headers: { get: () => null },
        json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)),
      });
      if (u.includes("/api/creator/finances-access")) return res({ open: false });
      if (u.includes("/api/creator/onboarding-roadmap"))
        return res({ steps: [], trail: [], done: 4, total: 4, pct: 100, nextStep: null, focusMode: false });
      if (u.includes("/api/campaigns")) return res([TRACKED_DEAL]);
      if (u.includes("/api/accounts")) return res(accountsBody);
      // A creator with posts: not a first run, so the prompt is a banner.
      if (u.includes("/api/posts")) return res([{ id: "p1" }]);
      return res({});
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  async function renderPage() {
    render(<ToastProvider><AutoPosterPageBare /></ToastProvider>);
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
  }

  it("names the tracking-only account instead of saying there is none", async () => {
    accountsBody = [{ id: "acc-a", platform: "TIKTOK", username: "maya.tracks", trackingOnly: true }];
    await renderPage();
    expect(await screen.findByTestId("tracking-only-notice")).toHaveTextContent("@maya.tracks on TikTok is tracking only.");
    expect(screen.queryByText(/No connected account\./)).not.toBeInTheDocument();
  });

  it("keeps the no-account prompt when no account is tracking only", async () => {
    accountsBody = [];
    await renderPage();
    expect(await screen.findByText(/No connected account\./)).toBeInTheDocument();
    expect(notice()).not.toBeInTheDocument();
  });
});
