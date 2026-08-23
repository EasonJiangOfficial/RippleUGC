// @vitest-environment jsdom
/**
 * The campaign MARK on the creator campaign detail page — a custom uploaded
 * image, or the campaign colour when there is none.
 *
 * Owner request 2026-08-20: "also allow the creator to uplaod custom images
 * for the image of a campaign". `Campaign.logo` already existed as a text
 * column; the upload path did not.
 *
 * The colour is NOT replaced by the image. It is DATA — it draws the campaign
 * card's 3px top edge, the planner row dot and the composer picker swatch — so
 * it stays stored, stays editable in the same popover, and is what the mark
 * falls back to.
 *
 * Fallback matters structurally: a bare <img> on a dead signed URL paints its
 * ALT TEXT, and alt text obeys neither border-radius nor object-fit. That
 * defect was fixed in eight places on 2026-08-20; this pins that the campaign
 * mark is not the ninth.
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

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    toasts: [],
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));
vi.mock("@/lib/oauth-popup", () => ({ startOAuthFlow: vi.fn() }));

import CampaignDetailPage from "@/app/campaigns/[id]/page";

const COLOR = "#84cc16";

function campaignFixture(over: Record<string, unknown> = {}) {
  return {
    id: "camp-1",
    name: "Personal Brand",
    color: COLOR,
    description: null,
    brandId: null,
    brand: null,
    campaignLogoUrl: null,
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

function mockFetch(campaign: Record<string, unknown>, extra?: (url: string, init?: RequestInit) => unknown) {
  const res = (ok: boolean, body: unknown, status = ok ? 200 : 404) =>
    Promise.resolve({
      ok,
      status,
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(""),
    } as Response);

  const f = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const hit = extra?.(url, init);
    if (hit) return hit as Promise<Response>;
    if (url === "/api/campaigns/camp-1") return res(true, campaign);
    if (url.includes("/refresh-views"))
      return res(true, { refreshesRemaining: 1, maxRefreshes: 1, isAdmin: false });
    if (url.includes("/videos")) return res(true, { videos: [] });
    if (url.includes("/api/posts/graph-data")) return res(true, []);
    if (url.includes("/api/accounts/sync-from-pfm")) return res(false, {}, 503);
    return res(false, {});
  });
  vi.stubGlobal("fetch", f);
  return f;
}

async function renderPage(campaign: Record<string, unknown>, extra?: Parameters<typeof mockFetch>[1]) {
  const f = mockFetch(campaign, extra);
  render(<CampaignDetailPage />);
  await waitFor(() => expect(screen.getByText("Personal Brand")).toBeTruthy());
  return f;
}

function mark() {
  return screen.getByRole("button", { name: /change campaign image or color/i });
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("campaign mark — image with a colour fallback", () => {
  it("renders the uploaded image when the campaign has one", async () => {
    await renderPage(campaignFixture({ campaignLogoUrl: "/api/campaigns/camp-1/logo?v=1" }));

    const img = mark().querySelector("img")!;
    expect(img).toBeTruthy();
    expect(img.getAttribute("src")).toBe("/api/campaigns/camp-1/logo?v=1");
  });

  it("keeps the coloured mark when the campaign has no image", async () => {
    await renderPage(campaignFixture());

    expect(mark().querySelector("img")).toBeNull();
    const swatch = mark().querySelector("span")!;
    expect(swatch.getAttribute("style")).toContain("background-color");
    // The stored colour, verbatim — this is the value the card edge, planner
    // dot and composer picker all read.
    expect(swatch.getAttribute("style")!.replace(/\s/g, "")).toContain("rgb(132,204,22)");
  });

  it("falls back to the colour — not to spilled alt text — when the URL is dead", async () => {
    await renderPage(campaignFixture({ campaignLogoUrl: "/api/campaigns/camp-1/logo?v=dead" }));

    const img = mark().querySelector("img")!;
    fireEvent.error(img);

    expect(mark().querySelector("img")).toBeNull();
    expect(mark().textContent).toBe("");
    expect(mark().querySelector("span")!.getAttribute("style")).toContain("background-color");
  });

  it("uploads the picked file to the campaign logo route", async () => {
    const posted: RequestInit[] = [];
    const f = await renderPage(campaignFixture(), (url, init) => {
      if (url === "/api/campaigns/camp-1/logo" && init?.method === "POST") {
        posted.push(init);
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ logoUrl: "/api/campaigns/camp-1/logo?v=2" }),
          text: () => Promise.resolve(""),
        } as Response);
      }
      return undefined;
    });

    fireEvent.click(mark());
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input).toBeTruthy();
    const file = new File([new Uint8Array(8)], "mark.png", { type: "image/png" });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => expect(posted.length).toBe(1));
    expect(posted[0].body).toBeInstanceOf(FormData);
    expect((posted[0].body as FormData).get("file")).toBe(file);
    // And the mark switches to the returned image without a page reload.
    await waitFor(() => expect(mark().querySelector("img")!.getAttribute("src")).toBe("/api/campaigns/camp-1/logo?v=2"));
    expect(f).toHaveBeenCalled();
  });

  it("refuses a non-image locally, without calling the route", async () => {
    let hits = 0;
    await renderPage(campaignFixture(), (url, init) => {
      if (url === "/api/campaigns/camp-1/logo" && init?.method === "POST") hits += 1;
      return undefined;
    });

    fireEvent.click(mark());
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File(["x"], "a.pdf", { type: "application/pdf" })] },
    });

    await waitFor(() => expect(input.value).toBe(""));
    expect(hits).toBe(0);
  });

  it("offers Remove only when an image is set, and clears it back to the colour", async () => {
    await renderPage(campaignFixture());
    fireEvent.click(mark());
    expect(screen.queryByText(/remove image/i)).toBeNull();
    fireEvent.click(mark());

    vi.unstubAllGlobals();
    await renderPage(campaignFixture({ campaignLogoUrl: "/api/campaigns/camp-1/logo?v=1" }), (url, init) => {
      if (url === "/api/campaigns/camp-1/logo" && init?.method === "DELETE") {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ ok: true }),
          text: () => Promise.resolve(""),
        } as Response);
      }
      return undefined;
    });

    const marks = screen.getAllByRole("button", { name: /change campaign image or color/i });
    const target = marks[marks.length - 1];
    fireEvent.click(target);
    fireEvent.click(screen.getByText(/remove image/i));

    await waitFor(() => expect(target.querySelector("img")).toBeNull());
    expect(target.querySelector("span")!.getAttribute("style")).toContain("background-color");
  });
});
