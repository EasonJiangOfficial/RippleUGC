// @vitest-environment jsdom
/**
 * The Finances earnings calendar is OFF the Auto Poster page (owner,
 * 2026-11-14).
 *
 * MOVED TO THE NEW RULING. This file was `earnings-calendar-above-tabs.test.tsx`
 * and pinned the 2026-10-19 ruling ("this should be above, and present on all
 * tabs on the auto poster page"). The owner reversed it on 2026-11-14: *"the
 * big calendar component is kind of out of place on the planner ... Maybe
 * combine that into the calendar view Like right now, it's just sitting on top
 * of everything, which is kind of like bad UI"*. Its daily earnings move INTO
 * the Planner's Calendar view instead.
 *
 * Pins: the page mounts `EarningsCalendar` on NO tab — not even for a user the
 * Finances guard admits — and the page itself never reads /api/finances; the
 * guard is still asked once (it decides the Calendar view's earnings); and
 * `/finances` still mounts the component.
 */
import React from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act } from "@testing-library/react";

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

let search = "tab=planner";
vi.mock("next/navigation", () => ({
  usePathname: () => "/posts/create",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(search),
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
// The planner's own heavy surfaces are not under test here.
vi.mock("@/components/posts/PostPlannerTable", () => ({
  PostPlannerTable: () => <div data-testid="planner-table" />,
}));
vi.mock("@/components/posts/PostCalendar", () => ({
  PostCalendar: ({ showEarnings }: { showEarnings?: boolean }) => (
    <div data-testid="planner-calendar" data-show-earnings={String(Boolean(showEarnings))} />
  ),
}));
vi.mock("@/components/posts/PlannerBoard", () => ({
  PlannerBoard: () => <div data-testid="planner-board" />,
}));
vi.mock("@/components/creator/CreatorWorkspaceHub", () => ({
  CreatorWorkspaceHub: () => <div data-testid="workspace-hub" />,
}));

import { ToastProvider } from "@/lib/toast-context";
import AutoPosterPageBare from "@/app/posts/create/page";

const AutoPosterPage = () => (
  <ToastProvider>
    <AutoPosterPageBare />
  </ToastProvider>
);

const CAMPAIGN = {
  id: "c1",
  name: "Acme",
  color: "#111",
  defaultHashtags: null,
  brand: null,
  connectedAccounts: [
    { id: "yt1", platform: "YOUTUBE", username: "acmetube", tokenExpiresAt: null, provider: null },
  ],
  _count: { scheduledPosts: 0 },
};

let access: { status: number; body: unknown } = { status: 200, body: { open: true } };

const fetchMock = vi.fn((url: RequestInfo | URL) => {
  const u = String(url);
  const res = (body: unknown, status = 200) =>
    Promise.resolve({
      ok: status < 400,
      status,
      headers: { get: () => null },
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(JSON.stringify(body)),
    });
  if (u.includes("/api/creator/finances-access")) return res(access.body, access.status);
  if (u.includes("/api/finances"))
    return res({ earnings: [], campaignEarnings: [], summary: { totalEarned: 0, avgPerVideo: 0 } });
  if (u.includes("/api/user/plan")) return res({ uploads: { today: 1, limit: 10 } });
  if (u.includes("/api/creator/onboarding-roadmap"))
    return res({ steps: [], trail: [], done: 4, total: 4, pct: 100, nextStep: null, focusMode: false });
  if (u.includes("/api/campaigns")) return res([CAMPAIGN]);
  if (u.includes("/api/accounts"))
    return res([{ id: "yt1", platform: "YOUTUBE", username: "acmetube", campaignId: "c1" }]);
  if (u.includes("/api/posts")) return res([{ id: "p1" }]);
  return res({});
});

const calledUrls = () => fetchMock.mock.calls.map(([u]) => String(u));
const financesReads = () =>
  calledUrls().filter((u) => u.includes("/api/finances"));

async function flush(times = 10) {
  await act(async () => {
    for (let i = 0; i < times; i++) await Promise.resolve();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  search = "tab=planner";
  access = { status: 200, body: { open: true } };
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const TABS = ["new", "planner", "campaigns"] as const;
const accessAsks = () =>
  calledUrls().filter((u) => u.includes("/api/creator/finances-access"));

describe("Auto Poster — no earnings calendar on the page", () => {
  it.each(TABS)("does not render it on the %s tab, even for an admitted user", async (tab) => {
    search = `tab=${tab}`;
    render(<AutoPosterPage />);
    await flush();

    expect(screen.getByRole("tablist", { name: "Auto Poster" })).toBeTruthy();
    expect(screen.queryByText("Earnings calendar")).toBeNull();
    expect(financesReads()).toEqual([]);
  });

  it.each(["list", "board", "calendar"])("does not render it in the Planner's %s view", async (view) => {
    search = `tab=planner&view=${view}`;
    render(<AutoPosterPage />);
    await flush();

    expect(screen.queryByText("Earnings calendar")).toBeNull();
    expect(financesReads()).toEqual([]);
  });

  it("still asks the Finances guard once: it decides the Calendar view's earnings", async () => {
    render(<AutoPosterPage />);
    await flush();
    expect(accessAsks()).toHaveLength(1);
  });

  it("the Calendar view gets the earnings when the Finances guard admits the user", async () => {
    search = "tab=planner&view=calendar";
    render(<AutoPosterPage />);
    await flush();
    expect(screen.getByTestId("planner-calendar")).toHaveAttribute("data-show-earnings", "true");
  });

  it.each([
    ["refuses", { status: 200, body: { open: false } }],
    ["cannot be asked", { status: 401, body: { error: "Unauthorized" } }],
  ])("the Calendar view gets NO earnings when the guard %s", async (_label, refusal) => {
    search = "tab=planner&view=calendar";
    access = refusal;
    render(<AutoPosterPage />);
    await flush();
    expect(screen.getByTestId("planner-calendar")).toHaveAttribute("data-show-earnings", "false");
  });

  it("the page source no longer imports EarningsCalendar", () => {
    const src = readFileSync(join(process.cwd(), "app/posts/create/page.tsx"), "utf8");
    expect(src).not.toMatch(/from "@\/components\/finances\/EarningsCalendar"/);
    expect(src).not.toMatch(/<EarningsCalendar\b/);
  });

  it("/finances still mounts the same component", () => {
    const src = readFileSync(join(process.cwd(), "app/finances/page.tsx"), "utf8");
    expect(src).toMatch(/from "@\/components\/finances\/EarningsCalendar"/);
    expect(src).toMatch(/<EarningsCalendar\b/);
  });
});
