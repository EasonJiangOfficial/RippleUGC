// @vitest-environment jsdom
/**
 * Page-level tests for the community creator-detail page
 * (app/community/creators/[id]/page.tsx) — the coach page composition the
 * 2026-10-23 ruling decided (owner: "the video should be the main aspect of
 * the page"; "for the progress and reminders you can better use the space up
 * and split it"):
 *
 *   identity → Videos → daily target calendar → Progress log | Reminders →
 *   member-ops tabs
 *
 * The header card, the stat strip, the Brands & UGC Deals card, the chart band
 * and the shared BrandTopVideos / LatestPostsSection are GONE from this page.
 * The heavy self-fetching children are stubbed and ECHO the props this page is
 * responsible for wiring (ids, org kind, readOnly); the identity block is real.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Suspense } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const state = vi.hoisted(() => ({
  // A STABLE toast object: a fresh one per call breaks loadDetail's
  // useCallback memoization and loops the page back into its spinner.
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  impersonation: { readOnly: false },
  props: {} as Record<string, Record<string, unknown> | null>,
  calendarMounts: 0,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => state.toast,
}));
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({
    readOnly: state.impersonation.readOnly,
    viewingName: null,
  }),
}));

/** A stub that records its props under `name` and renders a marker. */
function echo(name: string) {
  return (props: Record<string, unknown>) => {
    state.props[name] = props;
    return <div data-testid={name} />;
  };
}
vi.mock("@/components/community/CreatorMemberOpsCard", () => ({
  CreatorMemberOpsCard: echo("member-ops"),
}));
vi.mock("@/components/org/ProgressLogTimeline", () => ({
  ProgressLogTimeline: echo("progress-log"),
}));
vi.mock("@/components/org/CreatorRemindersCard", () => ({
  CreatorRemindersCard: echo("reminders"),
}));
vi.mock("@/components/org/CreatorTargetCalendar", async () => {
  const { useEffect } = await vi.importActual<typeof import("react")>("react");
  const Echo = echo("target-calendar");
  return {
    // Counts mounts: a deal save remounts the calendar so its cells re-read.
    CreatorTargetCalendar: (props: Record<string, unknown>) => {
      useEffect(() => {
        state.calendarMounts += 1;
      }, []);
      return <Echo {...props} />;
    },
  };
});
vi.mock("@/components/org/CreatorVideosCard", async () => {
  const actual = await vi.importActual<typeof import("@/components/org/CreatorVideosCard")>(
    "@/components/org/CreatorVideosCard",
  );
  return { ...actual, CreatorVideosCard: echo("videos") };
});

import CommunityCreatorDetailPage from "@/app/community/creators/[id]/page";
import { activeDeal, coachDeal } from "@/components/org/__tests__/coach-fixtures";

const CREATOR_ID = "member-1";
const DETAIL_URL = `/api/community/creators/${CREATOR_ID}`;

function detailPayload() {
  return {
    now: {
      status: null,
      tracker: { light: null, startDate: null, milestone: null, notes: null, phase: null },
      dayN: 9,
      roadmap: { done: 4, total: 12, overdue: 1 },
      lastCheckIn: null,
      videosLast7d: 3,
      openAlerts: [],
    },
    creator: {
      id: CREATOR_ID,
      name: "Riley Member",
      image: null,
      username: "riley",
      joinedAt: "2026-01-01T00:00:00.000Z",
      totalViews: 8000,
      videoCount: 4,
      platforms: ["INSTAGRAM"],
      connectedAccountCount: 1,
      brands: ["Acme"],
      brandCount: 1,
      campaigns: ["Community Program"],
      campaignCount: 1,
      publicProfileUrl: null,
      accounts: [{ platform: "INSTAGRAM", username: "riley", profileUrl: null, needsReauth: false }],
    },
    viewsOverTime: [{ date: "2026-10-01", views: 8000 }],
    viewsPerPlatform: { instagram: 8000, tiktok: 0 },
    postFrequency: [{ date: "2026-10-01", posts: 1 }],
    topVideos: [],
    campaignOptions: [{ id: "camp-c", name: "Community Program" }],
  };
}

function installFetch({ fail = false }: { fail?: boolean } = {}) {
  const calls: { url: string; method: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method });
      const ok = (payload: unknown, status = 200) =>
        new Response(JSON.stringify(payload), { status });
      if (method === "GET" && url === DETAIL_URL) {
        return fail ? ok({ error: "boom" }, 500) : ok(detailPayload());
      }
      if (url.startsWith("/api/org/member-statuses")) return ok({ statuses: [] });
      return ok({ error: "unexpected" }, 500);
    }),
  );
  return { calls };
}

function fulfilledParams(id: string): Promise<{ id: string }> {
  const value = { id };
  return Object.assign(Promise.resolve(value), { status: "fulfilled", value });
}

function renderPage() {
  return render(
    <Suspense fallback={null}>
      <CommunityCreatorDetailPage params={fulfilledParams(CREATOR_ID)} />
    </Suspense>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  state.impersonation.readOnly = false;
  state.props = {};
  state.calendarMounts = 0;
});

// 2026-10-28 (owner: "Allow me to add a targeted amount of posts for their
// campaigns"): saving a deal from its chip refetches the payload and remounts
// the target calendar, so the cells read the new posts per day.
describe("CommunityCreatorDetailPage — a deal edit", () => {
  it("a save refetches the payload and remounts the calendar", async () => {
    const V1 = "2026-10-27T10:00:00.000Z";
    const terms = coachDeal({ id: "camp-c", name: "Community Program", dailyVideos: 1, updatedAt: V1 });
    const calls: { url: string; method: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        calls.push({ url, method });
        if (method === "GET" && url === DETAIL_URL) {
          return new Response(JSON.stringify({ ...detailPayload(), dealTerms: [terms], activeDeals: [activeDeal(terms)] }));
        }
        if (url.startsWith("/api/org/member-statuses")) return new Response(JSON.stringify({ statuses: [] }));
        if (method === "PATCH") {
          return new Response(JSON.stringify({ deal: { ...terms, dailyVideos: 2, updatedAt: "2026-10-28T12:00:00.000Z" } }));
        }
        return new Response("{}", { status: 500 });
      }),
    );
    renderPage();
    const chip = await screen.findByRole("button", { name: "Community Program, 0 accounts" });
    // The button can appear before the calendar's passive mount effect runs.
    await waitFor(() => expect(state.calendarMounts).toBe(1));
    fireEvent.click(chip);
    const dialog = await screen.findByRole("dialog", { name: "Community Program" });
    const target = within(dialog).getByTestId("budget-target-card");
    fireEvent.click(within(target).getByRole("button", { name: "Edit" }));
    fireEvent.change(within(target).getByLabelText("Posting target"), { target: { value: "2" } });
    fireEvent.click(within(target).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.filter((c) => c.method === "GET" && c.url === DETAIL_URL)).toHaveLength(2));
    expect(calls.find((c) => c.method === "PATCH")!.url).toBe(
      `/api/org/members/${CREATOR_ID}/deals/camp-c?orgKind=community`,
    );
    await waitFor(() => expect(state.calendarMounts).toBe(2));
  });

  // 2026-11-03: a coach adds a student's account by username (since
  // 2026-11-04 from the deal's own panel). An account write refetches the
  // payload but leaves the calendar alone.
  it("adding an account by username refetches the payload, not the calendar", async () => {
    const deal = activeDeal(coachDeal({ id: "camp-c", name: "Community Program" }));
    const calls: { url: string; method: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        calls.push({ url, method });
        if (method === "GET" && url === DETAIL_URL) {
          return new Response(JSON.stringify({ ...detailPayload(), dealTerms: [deal], activeDeals: [deal], studentAccounts: [] }));
        }
        if (url.startsWith("/api/org/member-statuses")) return new Response(JSON.stringify({ statuses: [] }));
        if (method === "POST") {
          return new Response(
            JSON.stringify({ account: { id: "a1", platform: "INSTAGRAM", username: "riley.ugc", kind: "TRACKING", campaignId: "camp-c" } }),
            { status: 201 },
          );
        }
        return new Response("{}", { status: 500 });
      }),
    );
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Community Program, 0 accounts" }));
    const panel = await screen.findByRole("dialog", { name: "Community Program" });
    fireEvent.click(within(panel).getByTestId("add-by-username"));
    fireEvent.change(within(panel).getByLabelText("Username"), { target: { value: "riley.ugc" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Add account" }));
    await waitFor(() => expect(calls.filter((c) => c.method === "GET" && c.url === DETAIL_URL)).toHaveLength(2));
    expect(calls.find((c) => c.method === "POST")!.url).toBe(`/api/org/members/${CREATOR_ID}/accounts?orgKind=community`);
    expect(state.calendarMounts).toBe(1);
  });

  it("View-as: the deal chip is not a button", async () => {
    state.impersonation.readOnly = true;
    installFetch();
    renderPage();
    await screen.findByTestId("member-ops");
    expect(screen.queryByTestId("deal-chip")).toBeNull();
  });
});

// 2026-11-05 (owner: "allow me to refresh the accounts and videos of each
// student ... As if I were logged in as Eason and refreshed my own"): a
// successful Refresh refetches every block that shows videos or numbers.
describe("CommunityCreatorDetailPage — Refresh", () => {
  function installRefreshFetch(status: number) {
    const calls: { url: string; method: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        calls.push({ url, method });
        if (method === "GET" && url === DETAIL_URL) return new Response(JSON.stringify(detailPayload()));
        if (url.startsWith("/api/org/member-statuses")) return new Response(JSON.stringify({ statuses: [] }));
        if (url === `/api/org/members/${CREATOR_ID}/refresh?orgKind=community`) {
          if (method === "GET") return new Response(JSON.stringify({ remainingToday: 3, lastRefreshedAt: null }));
          return status === 200
            ? new Response(JSON.stringify({ synced: 4, accounts: 1, refreshedAt: new Date().toISOString(), remainingToday: 2 }))
            : new Response(JSON.stringify({ error: "Limit reached", retryAfterSec: 600, remainingToday: 0 }), { status });
        }
        return new Response("{}", { status: 500 });
      }),
    );
    return calls;
  }

  it("success refetches the payload, hands the Videos card a new fetcher and remounts the calendar", async () => {
    const calls = installRefreshFetch(200);
    renderPage();
    const button = await screen.findByRole("button", { name: "Refresh" });
    const firstFetcher = state.props.videos!.fetchVideos;
    expect(state.calendarMounts).toBe(1);
    fireEvent.click(button);
    await waitFor(() => expect(calls.filter((c) => c.method === "GET" && c.url === DETAIL_URL)).toHaveLength(2));
    await waitFor(() => expect(state.calendarMounts).toBe(2));
    expect(state.props.videos!.fetchVideos).not.toBe(firstFetcher);
    expect(state.toast.success).toHaveBeenCalledWith("Updated 4 videos across 1 account");
  });

  it("a 429 refetches nothing", async () => {
    const calls = installRefreshFetch(429);
    renderPage();
    const button = await screen.findByRole("button", { name: "Refresh" });
    const firstFetcher = state.props.videos!.fetchVideos;
    fireEvent.click(button);
    await waitFor(() => expect(state.toast.warning).toHaveBeenCalledWith("Limit reached. Try again in 10 minutes."));
    expect(calls.filter((c) => c.method === "GET" && c.url === DETAIL_URL)).toHaveLength(1);
    expect(state.calendarMounts).toBe(1);
    expect(state.props.videos!.fetchVideos).toBe(firstFetcher);
  });

  it("View-as: no Refresh", async () => {
    state.impersonation.readOnly = true;
    installRefreshFetch(200);
    renderPage();
    await screen.findByTestId("member-ops");
    expect(screen.queryByTestId("refresh-student")).toBeNull();
  });
});

describe("CommunityCreatorDetailPage — composition", () => {
  it("renders identity, Videos, calendar, the notes row and the ops tabs, in that order", async () => {
    installFetch();
    renderPage();
    const identity = await screen.findByTestId("creator-identity");
    const order = [
      identity,
      screen.getByTestId("videos"),
      screen.getByTestId("target-calendar"),
      screen.getByTestId("progress-log"),
      screen.getByTestId("reminders"),
      screen.getByTestId("member-ops"),
    ];
    for (let i = 1; i < order.length; i++) {
      expect(
        order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  it("Progress log and Reminders are the two DIRECT children of one lg:grid-cols-2 row", async () => {
    installFetch();
    renderPage();
    const log = await screen.findByTestId("progress-log");
    const row = log.parentElement!;
    expect(row.className).toContain("lg:grid-cols-2");
    expect(Array.from(row.children)).toEqual([log, screen.getByTestId("reminders")]);
  });

  // 2026-10-23 ruling: the header card, 4-tile stat strip, Brands & UGC Deals
  // card, the three charts and the two shared dashboard cards are retired here.
  it("the retired blocks are gone; total views has ONE home", async () => {
    installFetch();
    renderPage();
    await screen.findByTestId("creator-identity");
    expect(screen.getAllByText("8.0K")).toHaveLength(1);
    for (const gone of [
      "Total Views",
      "Total Videos",
      "Platforms",
      "Brands & UGC Deals",
      "Views over time",
      "Views by platform",
      "Posting cadence",
      "Top videos",
      "Latest Posts",
    ]) {
      expect(screen.queryByText(gone)).not.toBeInTheDocument();
    }
  });

  // 2026-10-25 (review leftover h): Total paid came back on the BRAND twin
  // only. The community lens stays money-free even if a payload carried it.
  it("never shows a paid figure, even when the payload carries one", async () => {
    const payload = detailPayload();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === DETAIL_URL) {
          return new Response(JSON.stringify({ ...payload, creator: { ...payload.creator, totalPaid: 999 } }));
        }
        if (url.startsWith("/api/org/member-statuses")) return new Response(JSON.stringify({ statuses: [] }));
        return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
      }),
    );
    const { container } = renderPage();
    await screen.findByTestId("creator-identity");
    expect(container.textContent).not.toMatch(/\$|paid|999/i);
    for (const [name, props] of Object.entries(state.props)) {
      expect(Object.keys(props ?? {}), name).not.toContain("totalPaid");
    }
  });

  it("View-as: brands, UGC deals and handles are chips in the identity block, without counts", async () => {
    state.impersonation.readOnly = true;
    installFetch();
    renderPage();
    const chips = await screen.findByRole("list", { name: "Accounts and UGC deals" });
    expect(within(chips).getByText("Acme")).toBeInTheDocument();
    expect(within(chips).getByText("Community Program")).toBeInTheDocument();
    expect(within(chips).getByText("@riley")).toBeInTheDocument();
    expect(screen.queryByText(/\(\d+\)/)).not.toBeInTheDocument();
    expect(screen.getByTestId("identity-now")).toHaveTextContent("Step 5 of 12");
  });

  // 2026-11-04 (owner: "just have their ugc deals show up"): the coach's line 2
  // is the payload's activeDeals as chips, and nothing else.
  it("the coach view: the payload's active deals are the only chips", async () => {
    const deal = activeDeal(coachDeal({ id: "camp-c", name: "Community Program" }), { accountCount: 1 });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === DETAIL_URL) return new Response(JSON.stringify({ ...detailPayload(), activeDeals: [deal] }));
        if (url.startsWith("/api/org/member-statuses")) return new Response(JSON.stringify({ statuses: [] }));
        return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
      }),
    );
    renderPage();
    const chips = await screen.findByRole("list", { name: "UGC deals" });
    expect(within(chips).getByRole("button", { name: "Community Program, 1 account" })).toBeInTheDocument();
    expect(within(chips).queryByText("Acme")).toBeNull();
    expect(within(chips).queryByText("@riley")).toBeNull();
  });

  // 2026-11-05 (owner: "make sure all the information on there is accurate,
  // including: how things sync up; when things sync up"): the payload's sync
  // facts reach the identity block, and a payload without them still renders.
  it("threads the payload's sync facts into the identity block: one freshness line", async () => {
    const dataAsOf = new Date(Date.now() - 3 * 3_600_000).toISOString();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === DETAIL_URL) {
          return new Response(
            JSON.stringify({
              ...detailPayload(),
              dataAsOf,
              dailySyncHourUtc: 9,
              partnerAccounts: [{ id: "p1", platform: "INSTAGRAM", username: "riley.boosted", lastSyncedAt: null }],
            }),
          );
        }
        if (url.startsWith("/api/org/member-statuses")) return new Response(JSON.stringify({ statuses: [] }));
        return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
      }),
    );
    renderPage();
    const line = await screen.findByTestId("identity-freshness");
    expect(line).toHaveTextContent(/^Data as of 3h ago · next sync (tomorrow )?\d{1,2}:\d{2} [AP]M$/);
    expect(screen.getAllByText(/Data as of/)).toHaveLength(1);
  });

  it("a payload without sync facts shows no freshness line", async () => {
    installFetch();
    renderPage();
    await screen.findByTestId("identity-now");
    expect(screen.queryByTestId("identity-freshness")).toBeNull();
  });

  it("wires the Videos card and calendar to THIS member on the community lens", async () => {
    const { calls } = installFetch();
    renderPage();
    await screen.findByTestId("videos");
    const videos = state.props.videos!;
    expect(videos.creatorId).toBe(CREATOR_ID);
    expect(videos.orgKind).toBe("community");
    expect(videos.creatorName).toBe("Riley Member");
    expect(videos.campaignOptions).toEqual([{ id: "camp-c", name: "Community Program" }]);
    expect(state.props["target-calendar"]).toMatchObject({ creatorId: CREATOR_ID, orgKind: "community" });

    // The fetcher hits the community per-creator route, never the brand twin's.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        calls.push({ url: String(input), method: "GET" });
        return new Response(JSON.stringify({ videos: [], nextOffset: null, total: 0, range: "all" }));
      }),
    );
    await (videos.fetchVideos as (q: unknown) => Promise<unknown>)({
      range: "all",
      offset: 0,
      limit: 12,
      sort: "recent",
    });
    expect(calls.at(-1)!.url).toMatch(
      new RegExp(`^/api/community/creators/${CREATOR_ID}/top-videos\\?`),
    );
    expect(calls.some((c) => c.url.startsWith("/api/brand/"))).toBe(false);
  });

  it("a failed load shows Retry, not an endless spinner", async () => {
    installFetch({ fail: true });
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load this creator.");
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });
});

describe("CommunityCreatorDetailPage — View-as threads readOnly into every composer", () => {
  it.each([true, false])("readOnly=%s reaches every writing block", async (readOnly) => {
    state.impersonation.readOnly = readOnly;
    installFetch();
    renderPage();
    await screen.findByTestId("member-ops");
    for (const name of ["member-ops", "progress-log", "reminders", "videos", "target-calendar"]) {
      expect(state.props[name]?.readOnly, name).toBe(readOnly);
    }
    expect(state.props["member-ops"]?.apiPrefix).toBe("/api/community/creators");
    expect(state.props["progress-log"]?.orgKind).toBe("community");
    expect(state.props.reminders?.orgKind).toBe("community");
  });
});
