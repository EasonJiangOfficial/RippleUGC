// @vitest-environment jsdom
/**
 * The Finances earnings calendar on the Auto Poster (owner, 2026-10-19:
 * "this should be on the autoposter page aswell", then "all tabs on
 * autoposting page").
 *
 * Pins: the REAL `EarningsCalendar` mounts on EVERY tab when
 * `/api/creator/finances-access` (the Finances guard's own decision) says
 * open; it never mounts — and `/api/finances` is never read — when that
 * guard refuses or cannot be asked; and `/finances` still mounts it.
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
  PostCalendar: () => <div data-testid="planner-calendar" />,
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

describe("Auto Poster, every tab — earnings calendar", () => {
  it("renders the Finances earnings calendar for a user the Finances guard admits", async () => {
    render(<AutoPosterPage />);
    await flush();

    expect(screen.getByTestId("planner-table")).toBeInTheDocument();
    expect(await screen.findByText("Earnings calendar")).toBeInTheDocument();
    expect(calledUrls().some((u) => u.includes("/api/finances?"))).toBe(true);
  });

  it("renders nothing and never reads /api/finances when the guard refuses", async () => {
    access = { status: 200, body: { open: false } };
    render(<AutoPosterPage />);
    await flush();

    expect(screen.getByTestId("planner-table")).toBeInTheDocument();
    expect(calledUrls().some((u) => u.includes("/api/creator/finances-access"))).toBe(true);
    expect(screen.queryByText("Earnings calendar")).toBeNull();
    expect(financesReads()).toEqual([]);
  });

  it("fails closed when the guard cannot be asked", async () => {
    access = { status: 401, body: { error: "Unauthorized" } };
    render(<AutoPosterPage />);
    await flush();

    expect(screen.queryByText("Earnings calendar")).toBeNull();
    expect(financesReads()).toEqual([]);
  });

  it.each(["new", "campaigns"])("also renders on the %s tab", async (tab) => {
    search = `tab=${tab}`;
    render(<AutoPosterPage />);
    await flush();

    expect(await screen.findByText("Earnings calendar")).toBeInTheDocument();
    expect(calledUrls().some((u) => u.includes("/api/finances?"))).toBe(true);
  });

  it.each(["new", "campaigns"])("still fails closed on the %s tab", async (tab) => {
    search = `tab=${tab}`;
    access = { status: 200, body: { open: false } };
    render(<AutoPosterPage />);
    await flush();

    expect(screen.queryByText("Earnings calendar")).toBeNull();
    expect(financesReads()).toEqual([]);
  });

  it("/finances still mounts the same component", () => {
    const src = readFileSync(join(process.cwd(), "app/finances/page.tsx"), "utf8");
    expect(src).toMatch(/from "@\/components\/finances\/EarningsCalendar"/);
    expect(src).toMatch(/<EarningsCalendar\b/);
  });
});
