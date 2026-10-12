// @vitest-environment jsdom
/**
 * The deal page's Facebook cross-post switch (Boosted deal, partner cards).
 * PATCH /api/campaigns/[id] with { boostedFacebookCrosspost }. The switch is
 * not optimistic: a refusal (a 403 in admin view-as included) is toasted and the
 * saved value stays, so there is never a silent revert.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

const toastError = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "camp-1" }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));
vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(tag, React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
        const { initial, animate, exit, transition, whileTap, whileHover, layout, ...rest } = props;
        return React.createElement(tag, { ...rest, ref });
      }));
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
  return { AreaChart: Null, Area: Null, XAxis: Null, YAxis: Null, CartesianGrid: Null, Tooltip: Null,
    ResponsiveContainer: ({ children }: { children?: React.ReactNode }) => children ?? null };
});
vi.mock("@/components/posts/PostCard", () => ({ PostCard: () => null }));
vi.mock("@/components/campaigns/InspirationSection", () => ({ InspirationSection: () => null }));
vi.mock("@/components/campaigns/CampaignStatsCard", () => ({ CampaignStatsCard: () => null }));
vi.mock("@/components/campaigns/ManualMatchPanel", () => ({ ManualMatchPanel: () => null, creatorMatchPanelEndpoints: () => ({}) }));
vi.mock("@/components/brand/DocumentList", () => ({ DocumentList: () => null }));
vi.mock("@/components/creator/PayoutInfoCard", () => ({ PayoutInfoCard: () => null }));
vi.mock("@/components/campaigns/CampaignLeaderboard", () => ({ CampaignLeaderboard: () => null }));
vi.mock("@/components/campaigns/CampaignCreatorLeaderboard", () => ({ CampaignCreatorLeaderboard: () => null }));
vi.mock("@/components/campaigns/analytics/CampaignAnalyticsSection", () => ({ CampaignAnalyticsSection: () => null }));
vi.mock("@/components/accounts/ConnectWarmupWarningModal", () => ({ ConnectWarmupWarningModal: () => null }));
vi.mock("@/components/ui/DateTimePicker", () => ({ DateTimePicker: () => null }));
vi.mock("@/components/ui/VideoLinks", () => ({ VideoLinks: () => null }));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ toasts: [], success: vi.fn(), error: toastError, warning: vi.fn(), info: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("@/lib/oauth-popup", () => ({ startOAuthFlow: vi.fn() }));

import CampaignDetailPage from "@/app/campaigns/[id]/page";

const IG = {
  id: "acct_ig", platform: "INSTAGRAM", username: "partner_handle", platformUserId: "partner:swello:470",
  provider: "PARTNER", partnerManaged: true, tokenExpiresAt: null, cookieLinked: false, cookieExpired: false,
  cookieExpiresInDays: null, autoWarmup: false, createdAt: "2026-08-01T00:00:00.000Z",
  boostedFacebookCrosspost: false, swelloFacebookLinked: true,
};
const DEAL = {
  id: "camp-1", name: "Spring Push", color: "#2563eb", description: null, brandId: null, brand: null,
  createdAt: "2026-05-01T00:00:00.000Z", paymentPerVideo: null, basePayMinViews: 0, viewBonuses: null,
  viewBonusMode: "REPLACE", cpmRate: null, cpmViewUnit: 1000, cpmCapViews: null, cpmTiers: null,
  defaultHashtags: null, notes: null, dailyVideos: 1, fulfilment: "BOOSTED", boostedFacebookCrosspost: false,
  connectedAccounts: [IG], scheduledPosts: [], _count: { scheduledPosts: 0, connectedAccounts: 1 },
};

function stubFetch(patch: (init: RequestInit) => { ok: boolean; status: number; body: unknown } | Promise<{ ok: boolean; status: number; body: unknown }>) {
  const res = (ok: boolean, body: unknown, status = ok ? 200 : 404) =>
    Promise.resolve({ ok, status, json: () => Promise.resolve(body), text: () => Promise.resolve("") } as Response);
  const f = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/campaigns/camp-1" && init?.method === "PATCH") {
      const r = await patch(init);
      return res(r.ok, r.body, r.status);
    }
    if (url === "/api/campaigns/camp-1") return res(true, DEAL);
    if (/\/api\/campaigns\/camp-1\/boost$/.test(url)) return res(true, {
      available: true, eligible: true, campaignId: "camp-1", boosted: true, boostedAt: null, activeCount: 0,
      entitledCount: 1, remainingIncluded: 1, ceilingCount: 3, chargeCredits: 0, recurringCredits: 0,
      cycleKey: "2026-09", nextChargeAt: null, balanceCredits: 100, shortfallCredits: 0, blockedReason: null,
      partnerCallRequired: false, partnerCallBookingUrl: null });
    if (url.includes("/refresh-views")) return res(true, { refreshesRemaining: 1, maxRefreshes: 1, isAdmin: false });
    if (url.includes("/videos")) return res(true, { videos: [] });
    if (url.includes("/api/posts/graph-data")) return res(true, []);
    return res(false, {});
  });
  vi.stubGlobal("fetch", f);
  return f;
}
const patches = (f: ReturnType<typeof stubFetch>) => f.mock.calls.filter(([, init]) => init?.method === "PATCH");
async function open() {
  render(<CampaignDetailPage />);
  return screen.findByRole("switch", { name: "Cross-post to Facebook" });
}

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("deal page Facebook cross-post switch", () => {
  it("PATCHes the deal and shows the saved value", async () => {
    const f = stubFetch(() => ({ ok: true, status: 200, body: { ...DEAL, boostedFacebookCrosspost: true } }));
    const toggle = await open();
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    expect(patches(f)).toHaveLength(1);
    expect(JSON.parse(String(patches(f)[0][1]!.body))).toEqual({ boostedFacebookCrosspost: true });
    expect(screen.getByTestId("boosted-facebook-status").textContent).toBe("Cross-posting to Facebook");
  });

  it("surfaces a 403 and keeps the saved value (no silent revert)", async () => {
    stubFetch(() => ({ ok: false, status: 403, body: { error: "Read-only while viewing as a user." } }));
    const toggle = await open();
    fireEvent.click(toggle);
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Read-only while viewing as a user."));
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(toggle).not.toBeDisabled();
  });

  it("falls back to a plain message when the failure has no error text", async () => {
    stubFetch(() => ({ ok: false, status: 500, body: {} }));
    const toggle = await open();
    fireEvent.click(toggle);
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Could not save Facebook cross-posting. Try again."));
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  it("holds the old value and locks the switch until the server answers", async () => {
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    const f = stubFetch(async () => { await gate; return { ok: true, status: 200, body: { ...DEAL, boostedFacebookCrosspost: true } }; });
    const toggle = await open();
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).toBeDisabled());
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    expect(patches(f)).toHaveLength(1);
    finish();
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
  });
});
