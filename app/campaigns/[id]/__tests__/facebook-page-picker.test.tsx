// @vitest-environment jsdom
/**
 * The deal page's Facebook card with the Page picker (owner 2026-10-22: "for
 * facebook when I approve it approves multiple accounts so there should be a
 * selector of which one for each ugc deal").
 *
 * Pinned on the REAL page: a connect that comes back with several Pages
 * (`facebookPagePick`) opens the "Which Page for this deal?" picker instead of
 * waiting for an account; picking a Page sends the switch (`replace: true`);
 * a Page on another deal reads "On {deal}"; pending posts on the current Page
 * show the lock chip.
 *
 * Same stubbing approach as account-status-badge.test.tsx.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "camp-1" }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, whileHover, layout, ...rest } = props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

vi.mock("recharts", () => {
  const Null = () => null;
  return {
    AreaChart: Null,
    Area: Null,
    XAxis: Null,
    YAxis: Null,
    CartesianGrid: Null,
    Tooltip: Null,
    ResponsiveContainer: ({ children }: { children?: React.ReactNode }) =>
      children ?? null,
  };
});

vi.mock("@/components/posts/PostCard", () => ({ PostCard: () => null }));
vi.mock("@/components/campaigns/InspirationSection", () => ({
  InspirationSection: () => null,
}));
vi.mock("@/components/campaigns/CampaignStatsCard", () => ({
  CampaignStatsCard: () => null,
}));
vi.mock("@/components/campaigns/ManualMatchPanel", () => ({
  ManualMatchPanel: () => null,
  creatorMatchPanelEndpoints: () => ({}),
}));
vi.mock("@/components/brand/DocumentList", () => ({
  DocumentList: () => null,
}));
vi.mock("@/components/creator/PayoutInfoCard", () => ({
  PayoutInfoCard: () => null,
}));
vi.mock("@/components/campaigns/CampaignLeaderboard", () => ({
  CampaignLeaderboard: () => null,
}));
vi.mock("@/components/campaigns/CampaignCreatorLeaderboard", () => ({
  CampaignCreatorLeaderboard: () => null,
}));
vi.mock("@/components/campaigns/analytics/CampaignAnalyticsSection", () => ({
  CampaignAnalyticsSection: () => null,
}));
vi.mock("@/components/accounts/ConnectWarmupWarningModal", () => ({
  ConnectWarmupWarningModal: () => null,
}));
vi.mock("@/components/ui/DateTimePicker", () => ({
  DateTimePicker: () => null,
}));
vi.mock("@/components/ui/VideoLinks", () => ({ VideoLinks: () => null }));

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    toasts: [],
    success: toast.success,
    error: toast.error,
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));
vi.mock("@/lib/oauth-popup", () => ({ startOAuthFlow: vi.fn() }));
// The post-connect feed poll ticks every 3s in production; a few ms here.
vi.mock("@/lib/oauth-connect-helpers", async () => ({
  ...(await vi.importActual<typeof import("@/lib/oauth-connect-helpers")>(
    "@/lib/oauth-connect-helpers",
  )),
  CONNECT_POLL_INTERVAL_MS: 5,
}));

import CampaignDetailPage from "@/app/campaigns/[id]/page";

function campaignFixture(over: Record<string, unknown> = {}) {
  return {
    id: "camp-1",
    name: "Spring Push",
    color: "#2563eb",
    description: null,
    brandId: null,
    brand: null,
    createdAt: "2026-05-01T00:00:00.000Z",
    paymentPerVideo: null,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: "REPLACE",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    defaultHashtags: null,
    notes: null,
    dailyVideos: 1,
    connectedAccounts: [],
    scheduledPosts: [],
    _count: { scheduledPosts: 0, connectedAccounts: 0 },
    ...over,
  };
}

const fbRow = (id: string, username: string) => ({
  id,
  platform: "FACEBOOK",
  username,
  platformUserId: `${id}-puid`,
  provider: "POST_FOR_ME",
  tokenExpiresAt: null,
  tokenExpired: false,
  cookieLinked: false,
  cookieExpired: false,
  cookieExpiresInDays: null,
  autoWarmup: false,
  createdAt: "2026-05-01T00:00:00.000Z",
});

const PAGES = [
  { id: "p1", platform: "FACEBOOK", username: "Silqé Brush", campaignId: null, campaign: null },
  { id: "p2", platform: "FACEBOOK", username: "Eason.business", campaignId: null, campaign: null },
  {
    id: "p3",
    platform: "FACEBOOK",
    username: "Studio Page",
    campaignId: "camp-other",
    campaign: { id: "camp-other", name: "Summer Drop" },
  },
];

let posts: Array<{ url: string; body: unknown }>;

function mockFetch(
  campaign: Record<string, unknown>,
  opts: {
    pick?: boolean | ((attachPoll: number) => boolean);
    pages?: unknown[];
    assign?: Array<{ status: number; body: unknown }>;
  } = {},
) {
  let attachPolls = 0;
  const res = (ok: boolean, body: unknown, status = ok ? 200 : 404) =>
    Promise.resolve({
      ok,
      status,
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(""),
    } as Response);
  const f = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST" && url === "/api/campaigns/camp-1/accounts") {
      posts.push({ url, body: JSON.parse(String(init.body)) });
      const next = opts.assign?.[posts.length - 1];
      if (next) return res(next.status < 400, next.body, next.status);
      return res(true, { id: "p2", campaignId: "camp-1" });
    }
    if (url === "/api/campaigns/camp-1") return res(true, campaign);
    if (url === "/api/accounts") return res(true, opts.pages ?? PAGES);
    if (url.includes("/refresh-views"))
      return res(true, { refreshesRemaining: 1, maxRefreshes: 1, isAdmin: false });
    if (url.includes("/videos")) return res(true, { videos: [] });
    if (url.includes("/api/posts/graph-data")) return res(true, []);
    if (url.includes("/api/accounts/sync-from-pfm")) {
      const attach = url.includes("attach=true");
      const n = attach ? attachPolls++ : -1;
      const pick = typeof opts.pick === "function" ? attach && opts.pick(n) : opts.pick === true && attach;
      return res(true, {
        requestedPlatformPresent: true,
        boundElsewhere: [],
        facebookPagePick: pick,
      });
    }
    return res(false, {});
  });
  vi.stubGlobal("fetch", f);
  return f;
}

beforeEach(() => {
  vi.clearAllMocks();
  posts = [];
  window.history.replaceState({}, "", "/campaigns/camp-1");
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CampaignDetailPage — Facebook Page picker", () => {
  it("a connect that returns several Pages opens the picker instead of waiting", async () => {
    // The mobile redirect return: the callback lands on ?success=facebook and
    // the page runs the same connect poll the popup path uses.
    window.history.replaceState({}, "", "/campaigns/camp-1?success=facebook");
    const f = mockFetch(campaignFixture(), { pick: true });
    render(<CampaignDetailPage />);

    await waitFor(() => expect(screen.getByRole("listbox")).toBeTruthy());
    expect(screen.getByTestId("facebook-page-picker").textContent).toContain(
      "Which Page for this deal?",
    );
    // The poll stopped at the pick; it did not keep hammering the reconcile.
    const attachPolls = f.mock.calls.filter(([u]) =>
      String(u).includes("sync-from-pfm?campaignId=camp-1&attach=true&platform=facebook"),
    );
    expect(attachPolls).toHaveLength(1);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    // The empty state is not shown under the prompt.
    expect(screen.queryByText("No Facebook pages linked")).toBeNull();
  });

  it("picking a Page sends the switch with replace: true", async () => {
    mockFetch(campaignFixture({ connectedAccounts: [fbRow("p1", "Silqé Brush")] }), {
      pages: [{ ...PAGES[0], campaignId: "camp-1" }, PAGES[1], PAGES[2]],
    });
    render(<CampaignDetailPage />);

    const trigger = await screen.findByTestId("facebook-page-picker");
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const option = await screen.findByRole("option", { name: /Eason\.business/ });
    expect(screen.getByRole("option", { name: /Studio Page/ }).textContent).toContain(
      "On Summer Drop",
    );
    fireEvent.click(option);

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].body).toEqual({ accountId: "p2", replace: true });
  });

  it("posts still waiting on the current Page show the lock chip", async () => {
    mockFetch(
      campaignFixture({
        connectedAccounts: [fbRow("p1", "Silqé Brush")],
        scheduledPosts: [
          {
            id: "sp-1",
            description: "x",
            status: "SCHEDULED",
            scheduledAt: "2099-01-01T00:00:00.000Z",
            createdAt: "2026-05-01T00:00:00.000Z",
            video: { filename: "v.mp4" },
            targets: [
              {
                id: "t1",
                connectedAccountId: "p1",
                status: "SCHEDULED",
                viewCount: null,
                connectedAccount: { platform: "FACEBOOK", username: "Silqé Brush" },
              },
            ],
          },
        ],
      }),
      { pages: [{ ...PAGES[0], campaignId: "camp-1" }, PAGES[1]] },
    );
    render(<CampaignDetailPage />);

    const chip = await screen.findByTestId("facebook-page-switch-blocked");
    expect(chip.textContent).toBe("1 scheduled post uses this Page");
    expect(screen.getByTestId("facebook-page-picker").hasAttribute("disabled")).toBe(true);
  });

  it("a Page PFM surfaces after the first one took the deal still opens the picker", async () => {
    // The first look finds one Page and it takes the deal; the next look sees
    // the approval's second Page (PFM lists a multi-Page approval one Page at
    // a time), so the connect is a pick after all.
    window.history.replaceState({}, "", "/campaigns/camp-1?success=facebook");
    const f = mockFetch(campaignFixture({ connectedAccounts: [fbRow("p1", "Silqé Brush")] }), {
      pick: (n) => n >= 1,
      pages: [{ ...PAGES[0], campaignId: "camp-1" }, PAGES[1]],
    });
    render(<CampaignDetailPage />);

    await waitFor(() => expect(screen.getByRole("listbox")).toBeTruthy(), { timeout: 4000 });
    expect(screen.getByRole("option", { name: /Eason\.business/ })).toBeTruthy();
    const attachPolls = f.mock.calls.filter(([u]) =>
      String(u).includes("sync-from-pfm?campaignId=camp-1&attach=true&platform=facebook"),
    );
    expect(attachPolls).toHaveLength(2);
  });

  it("a switch that loses a race is sent again once, with no error toast", async () => {
    mockFetch(campaignFixture({ connectedAccounts: [fbRow("p1", "Silqé Brush")] }), {
      pages: [{ ...PAGES[0], campaignId: "camp-1" }, PAGES[1]],
      assign: [{ status: 409, body: { error: "Try again", code: "conflict" } }],
    });
    render(<CampaignDetailPage />);

    const trigger = await screen.findByTestId("facebook-page-picker");
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: /Eason\.business/ }));

    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1].body).toEqual({ accountId: "p2", replace: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(toast.error).not.toHaveBeenCalled();
  });
});
