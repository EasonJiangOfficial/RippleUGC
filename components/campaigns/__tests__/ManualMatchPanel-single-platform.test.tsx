// @vitest-environment jsdom
/**
 * Owner report 2026-10-22: "theres supposed to be 10 vids from youtube but why
 * arent they showing up". A YouTube-only deal's 10 videos sat under
 * "Unmatched (10)" while the panel opened on an empty "Matched (0)" tab.
 *
 *  D1  The panel opens on Unmatched when nothing is matched yet (once the
 *      first load lands), and a tab the user clicked survives a refetch.
 *  D2  Every video on ONE platform = nothing to match: no tabs, no builder,
 *      no match controls, just the videos as one list (same rows, sort,
 *      payout chips, Mark Irrelevant). A second platform brings the tabs back.
 *  D4  The multi-platform empty Matched tab carries no instruction sentence.
 *  F1  Zero videos = nothing to match either: one "No videos yet" line, no
 *      tabs, no sort, no payout row. Tabs need a group or 2+ platforms.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { useState } from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { pickOption } from "@/__tests__/helpers/select-field";

const state = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, whileHover, ...rest } = props;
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
vi.mock("@/lib/toast-context", () => ({ useToast: () => state.toast }));
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false, viewingName: null }),
}));

import {
  ManualMatchPanel,
  creatorMatchPanelEndpoints,
} from "@/components/campaigns/ManualMatchPanel";

const CAMPAIGN_ID = "camp-1";
const noop = () => {};

function post(id: string, platform: string, i: number) {
  return {
    id,
    platform,
    username: `${platform.toLowerCase()}_${i}`,
    caption: `video ${i}`,
    mediaUrl: null,
    viewCount: 100 + i,
    likeCount: 0,
    commentCount: 0,
    postedAt: new Date(Date.UTC(2026, 0, 1 + i)).toISOString(),
    hashStatus: "hashed",
  };
}
const youtube10 = () =>
  Array.from({ length: 10 }, (_, i) => post(`yt-${i}`, "YOUTUBE", i));

function group() {
  const member = (p: string, n: number) => ({
    linkId: `lk-${p}`,
    platformPostId: `pp-${p}`,
    platform: p,
    username: `${p.toLowerCase()}_grouped`,
    caption: "grouped",
    mediaUrl: null,
    viewCount: n,
    likeCount: 0,
    commentCount: 0,
    postedAt: "2026-01-01T00:00:00.000Z",
    manualOverride: false,
  });
  return {
    id: "uv-1",
    label: null,
    videoId: null,
    createdAt: "2026-01-02T00:00:00.000Z",
    platformPosts: [member("INSTAGRAM", 10), member("TIKTOK", 20)],
    aggregated: { totalViews: 30, totalLikes: 0, totalComments: 0, platformCount: 2, postCount: 2 },
  };
}

/** Routes the panel's two list endpoints to the CURRENT `data`, so a test can
 *  swap the server's answer between loads. Earnings answer 500 unless set. */
function installFetch(data: {
  matched: unknown[];
  unmatched: unknown[];
  earnings?: unknown;
  /** Runs on a DELETE/PATCH (a mutation) before it answers 200. */
  onMutate?: () => void;
}) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const ok = (payload: unknown) => new Response(JSON.stringify(payload), { status: 200 });
    if (init?.method === "DELETE" || init?.method === "PATCH") {
      data.onMutate?.();
      return ok({ groupRemoved: true });
    }
    if (url.startsWith("/api/unified-videos/unmatched"))
      return ok({ items: data.unmatched, total: data.unmatched.length, page: 1, limit: 100 });
    if (url.startsWith("/api/unified-videos?"))
      return ok({ items: data.matched, total: data.matched.length, page: 1, limit: 50 });
    if (url.endsWith("/videos/earnings") && data.earnings) return ok(data.earnings);
    return new Response(JSON.stringify({ error: "boom" }), { status: 500 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function Panel(props: { refreshToken?: number; readOnly?: boolean }) {
  return (
    <ManualMatchPanel
      open
      variant="inline"
      payoutAttributionLens="creator"
      endpoints={creatorMatchPanelEndpoints(CAMPAIGN_ID)}
      creatorIrrelevantUrl={(id) => `/api/posts/${id}/irrelevant`}
      onClose={noop}
      onMatched={noop}
      {...props}
    />
  );
}

const tabButton = (name: RegExp) => screen.queryByRole("button", { name });

/** The host the deal page is: onChanged re-reads the deal and bumps the
 *  panel's refreshToken, so a mutation causes a second, silent refetch. */
function Host({ onChanged }: { onChanged: () => void }) {
  const [token, setToken] = useState(0);
  return (
    <ManualMatchPanel
      open
      variant="inline"
      payoutAttributionLens="creator"
      endpoints={creatorMatchPanelEndpoints(CAMPAIGN_ID)}
      creatorIrrelevantUrl={(id) => `/api/posts/${id}/irrelevant`}
      onClose={noop}
      onMatched={noop}
      refreshToken={token}
      onChanged={() => {
        onChanged();
        setToken((t) => t + 1);
      }}
    />
  );
}

/** Waits until every fetch the panel started has answered. */
async function settled(fetchMock: ReturnType<typeof vi.fn>, atLeast: number) {
  await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(atLeast));
  await waitFor(() => expect(fetchMock.mock.results.length).toBe(fetchMock.mock.calls.length));
  await Promise.all(fetchMock.mock.results.map((r) => r.value));
}

/** The bordered card around a row's handle. */
const cardOf = (handle: string) =>
  screen.getByText(handle).closest(".rounded-lg") as HTMLElement;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("D1 — opens on the videos", () => {
  it("opens on Unmatched when nothing is matched yet", async () => {
    installFetch({ matched: [], unmatched: [post("ig-1", "INSTAGRAM", 1), post("tt-1", "TIKTOK", 2)] });
    render(<Panel />);
    expect(await screen.findByText("@instagram_1")).toBeInTheDocument();
    expect(screen.getByText("@tiktok_2")).toBeInTheDocument();
    expect(screen.queryByText("No matched videos yet")).toBeNull();
    expect(tabButton(/unmatched \(2\)/i)).toBeInTheDocument();
  });

  it("still opens on Matched when there are groups", async () => {
    installFetch({ matched: [group()], unmatched: [post("ig-1", "INSTAGRAM", 1)] });
    render(<Panel />);
    expect(await screen.findByText("@instagram_grouped")).toBeInTheDocument();
    expect(screen.queryByText("@instagram_1")).toBeNull();
  });

  it("keeps the tab the user clicked across a refetch", async () => {
    const fetchMock = installFetch({
      matched: [],
      unmatched: [post("ig-1", "INSTAGRAM", 1), post("tt-1", "TIKTOK", 2)],
    });
    const view = render(<Panel refreshToken={0} />);
    await screen.findByText("@instagram_1");

    fireEvent.click(tabButton(/^matched \(0\)/i)!);
    expect(screen.getByText("No matched videos yet")).toBeInTheDocument();
    // D4: the empty state is the one line, no instruction sentence.
    expect(screen.queryByText(/switch to the unmatched tab/i)).toBeNull();

    const before = fetchMock.mock.calls.length;
    view.rerender(<Panel refreshToken={1} />);
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(before));
    await waitFor(() => expect(fetchMock.mock.results.length).toBe(fetchMock.mock.calls.length));
    expect(screen.getByText("No matched videos yet")).toBeInTheDocument();
    expect(screen.queryByText("@instagram_1")).toBeNull();
  });
});

describe("D1 — a mutation never moves the tab", () => {
  it.each([
    ["after a click on Matched", true],
    ["with no click", false],
  ])(
    "a match removal that empties Matched keeps the panel on Matched (%s)",
    async (_label, click) => {
      const data = {
        matched: [group()] as unknown[],
        unmatched: [post("ig-1", "INSTAGRAM", 1), post("tt-1", "TIKTOK", 2)] as unknown[],
        onMutate: () => {
          // The 2-post group dissolves: nothing matched, all four unmatched.
          data.matched = [];
          data.unmatched = [
            ...data.unmatched,
            post("ig-g", "INSTAGRAM", 3),
            post("tt-g", "TIKTOK", 4),
          ];
        },
      };
      const fetchMock = installFetch(data);
      vi.stubGlobal("confirm", () => true);
      const onChanged = vi.fn();
      render(<Host onChanged={onChanged} />);
      await screen.findByText("@instagram_grouped");
      if (click) fireEvent.click(tabButton(/^matched \(1\)/i)!);

      fireEvent.click(screen.getByRole("button", { name: "Remove INSTAGRAM post from match" }));
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      // fetchAll after the DELETE, then the host's refreshToken refetch.
      await settled(fetchMock, 7);
      expect(await screen.findByRole("button", { name: /unmatched \(4\)/i })).toBeInTheDocument();
      expect(screen.getByText("No matched videos yet")).toBeInTheDocument();
      expect(screen.queryByText("@instagram_1")).toBeNull();
    },
  );

  it("a deal with no videos yet shows the plain list when ONE platform's video arrives (review V3)", async () => {
    const data = { matched: [] as unknown[], unmatched: [] as unknown[] };
    installFetch(data);
    const view = render(<Panel refreshToken={0} />);
    expect(await screen.findByText("No videos yet")).toBeInTheDocument();

    data.unmatched = [post("yt-1", "YOUTUBE", 1)];
    view.rerender(<Panel refreshToken={1} />);
    expect(await screen.findByTestId("single-platform-list")).toBeInTheDocument();
    expect(screen.getByText("@youtube_1")).toBeInTheDocument();
    expect(tabButton(/matched \(/i)).toBeNull();
    expect(screen.queryByText("No videos yet")).toBeNull();
  });

  it("a deal with no videos yet opens on Matched when only groups arrive (review V3)", async () => {
    const data = { matched: [] as unknown[], unmatched: [] as unknown[] };
    installFetch(data);
    const view = render(<Panel refreshToken={0} />);
    expect(await screen.findByText("No videos yet")).toBeInTheDocument();

    data.matched = [group()];
    view.rerender(<Panel refreshToken={1} />);
    expect(await screen.findByText("@instagram_grouped")).toBeInTheDocument();
    expect(tabButton(/^matched \(1\)/i)).toBeInTheDocument();
    expect(tabButton(/unmatched \(0\)/i)).toBeInTheDocument();
    expect(screen.queryByText("No videos yet")).toBeNull();
  });

  it("a deal with no videos yet opens on Unmatched when its videos arrive", async () => {
    // Zero videos shows no tabs (F1), so there is no tab to click first; the
    // once-per-open auto-pick is still pending when the videos land.
    const data = { matched: [] as unknown[], unmatched: [] as unknown[] };
    const fetchMock = installFetch(data);
    const view = render(<Panel refreshToken={0} />);
    expect(await screen.findByText("No videos yet")).toBeInTheDocument();

    data.unmatched = [post("ig-1", "INSTAGRAM", 1), post("tt-1", "TIKTOK", 2)];
    const before = fetchMock.mock.calls.length;
    view.rerender(<Panel refreshToken={1} />);
    expect(await screen.findByRole("button", { name: /unmatched \(2\)/i })).toBeInTheDocument();
    await settled(fetchMock, before + 1);
    expect(screen.getByText("@instagram_1")).toBeInTheDocument();
    expect(screen.queryByText("No matched videos yet")).toBeNull();
    expect(screen.queryByText("No videos yet")).toBeNull();
  });
});

const EARNINGS_ZERO = { videos: [], totalEarnings: 0 };

describe("F1 — the tabs show only when there is something to match", () => {
  it("zero videos: one line, no tabs, no sort, no match controls, no payout row", async () => {
    installFetch({ matched: [], unmatched: [], earnings: EARNINGS_ZERO });
    render(<Panel />);
    expect(await screen.findByText("No videos yet")).toBeInTheDocument();
    expect(tabButton(/matched \(/i)).toBeNull();
    expect(tabButton(/unmatched \(/i)).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByText("No matched videos yet")).toBeNull();
    expect(screen.queryByText("None unmatched")).toBeNull();
    expect(screen.queryByRole("button", { name: /match \d+ group/i })).toBeNull();
    expect(screen.queryByTestId("single-platform-list")).toBeNull();
    expect(screen.queryByText("Total payout")).toBeNull();
  });

  it("one video on one platform: the plain list", async () => {
    installFetch({ matched: [], unmatched: [post("yt-1", "YOUTUBE", 1)] });
    render(<Panel />);
    expect(await screen.findByTestId("single-platform-list")).toBeInTheDocument();
    expect(screen.getByText("@youtube_1")).toBeInTheDocument();
    expect(tabButton(/matched \(/i)).toBeNull();
    expect(screen.queryByText("No videos yet")).toBeNull();
  });

  it("videos on two platforms: the tabs, opened on Unmatched", async () => {
    installFetch({ matched: [], unmatched: [post("yt-1", "YOUTUBE", 1), post("ig-1", "INSTAGRAM", 2)] });
    render(<Panel />);
    expect(await screen.findByRole("button", { name: /unmatched \(2\)/i })).toBeInTheDocument();
    expect(tabButton(/^matched \(0\)/i)).toBeInTheDocument();
    expect(screen.getByText("@youtube_1")).toBeInTheDocument();
    expect(screen.queryByText("No videos yet")).toBeNull();
    expect(screen.queryByTestId("single-platform-list")).toBeNull();
  });

  it.each([
    ["the videos endpoint answers 500", "500"],
    ["the request throws", "throw"],
  ])(
    "a failed first load says so with a retry, never 'No videos yet' (review V1: %s)",
    async (_label, mode) => {
      let fail = true;
      const ok = (payload: unknown) => new Response(JSON.stringify(payload), { status: 200 });
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.startsWith("/api/unified-videos/unmatched")) {
            if (fail && mode === "throw") throw new TypeError("network");
            if (fail) return new Response("{}", { status: 500 });
            const items = youtube10();
            return ok({ items, total: items.length, page: 1, limit: 100 });
          }
          if (url.startsWith("/api/unified-videos?")) return ok({ items: [], total: 0, page: 1, limit: 50 });
          return new Response("{}", { status: 500 });
        }),
      );
      render(<Panel />);
      expect(await screen.findByText("Couldn't load videos")).toBeInTheDocument();
      expect(screen.queryByText("No videos yet")).toBeNull();
      expect(tabButton(/matched \(/i)).toBeNull();

      fail = false;
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(await screen.findByTestId("single-platform-list")).toBeInTheDocument();
      expect(screen.getByText("@youtube_9")).toBeInTheDocument();
      expect(screen.queryByText("Couldn't load videos")).toBeNull();
    },
  );

  it("while the first load runs, the spinner shows alone", async () => {
    let answer!: () => void;
    const gate = new Promise<void>((r) => (answer = r));
    const ok = (payload: unknown) => new Response(JSON.stringify(payload), { status: 200 });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        await gate;
        const url = String(input);
        if (url.startsWith("/api/unified-videos")) return ok({ items: [], total: 0, page: 1, limit: 50 });
        return new Response("{}", { status: 500 });
      }),
    );
    render(<Panel />);
    expect(tabButton(/matched \(/i)).toBeNull();
    expect(screen.queryByText("No videos yet")).toBeNull();
    answer();
    expect(await screen.findByText("No videos yet")).toBeInTheDocument();
  });
});

describe("D2 — one platform is one list", () => {
  it("shows all 10 YouTube videos as one list with no tabs and no match controls", async () => {
    installFetch({ matched: [], unmatched: youtube10() });
    render(<Panel />);
    expect(await screen.findByTestId("single-platform-list")).toBeInTheDocument();
    for (let i = 0; i < 10; i++) expect(screen.getByText(`@youtube_${i}`)).toBeInTheDocument();

    expect(tabButton(/matched \(/i)).toBeNull();
    expect(tabButton(/unmatched \(/i)).toBeNull();
    expect(screen.queryByText("No matched videos yet")).toBeNull();
    expect(screen.queryByText(/click cards to build a match/i)).toBeNull();
    expect(screen.queryByText("None unmatched")).toBeNull();
    expect(screen.queryByRole("button", { name: /match \d+ group/i })).toBeNull();
    // The count lives in the host's section heading, never repeated here.
    expect(screen.queryByText(/\(10\)/)).toBeNull();
    // Rows are not selection targets — nothing to match against.
    expect(screen.getByText("@youtube_0").closest("button")).toBeNull();
    // Same actions the unmatched rows carry.
    expect(screen.getAllByText("Mark Irrelevant")).toHaveLength(10);
    expect(screen.getByRole("combobox", { name: "Sort videos" })).toBeInTheDocument();
  });

  it("sorts the one list with the shared sort", async () => {
    installFetch({ matched: [], unmatched: youtube10() });
    render(<Panel />);
    await screen.findByTestId("single-platform-list");
    const handles = () =>
      screen.getAllByText(/^@youtube_\d$/).map((n) => n.textContent);
    expect(handles()[0]).toBe("@youtube_9"); // most recent first
    await pickOption(screen.getByRole("combobox", { name: "Sort videos" }), "Oldest");
    expect(handles()[0]).toBe("@youtube_0");
  });

  it("read-only keeps the list but drops Mark Irrelevant", async () => {
    installFetch({ matched: [], unmatched: youtube10() });
    render(<Panel readOnly />);
    await screen.findByTestId("single-platform-list");
    expect(screen.queryByText("Mark Irrelevant")).toBeNull();
    expect(screen.getByText("@youtube_3")).toBeInTheDocument();
  });

  it("rows are plain: no hover highlight, and View-as does not dim them", async () => {
    installFetch({ matched: [], unmatched: youtube10() });
    render(<Panel readOnly />);
    await screen.findByTestId("single-platform-list");
    const card = cardOf("@youtube_0");
    expect(card.className).not.toMatch(/hover:border/);
    expect(card.className).not.toMatch(/opacity-40/);
  });

  it("selectable rows in the unmatched list keep their hover highlight", async () => {
    installFetch({ matched: [], unmatched: [post("ig-1", "INSTAGRAM", 1), post("tt-1", "TIKTOK", 2)] });
    render(<Panel />);
    await screen.findByText("@instagram_1");
    expect(cardOf("@instagram_1").className).toMatch(/hover:border/);
  });

  it("drops a match draft when the panel falls to one platform", async () => {
    const data = {
      matched: [] as unknown[],
      unmatched: [post("ig-1", "INSTAGRAM", 1), post("tt-1", "TIKTOK", 2)] as unknown[],
    };
    installFetch(data);
    const view = render(<Panel refreshToken={0} />);
    await screen.findByText("@instagram_1");
    fireEvent.click(screen.getByText("@instagram_1").closest("button")!);
    expect(screen.getByRole("button", { name: "Remove Instagram from draft" })).toBeInTheDocument();

    // The TikTok video goes away: one platform, one list.
    data.unmatched = [post("ig-1", "INSTAGRAM", 1)];
    view.rerender(<Panel refreshToken={1} />);
    await screen.findByTestId("single-platform-list");

    // It comes back: the tabs return with no stale draft.
    data.unmatched = [post("ig-1", "INSTAGRAM", 1), post("tt-1", "TIKTOK", 2)];
    view.rerender(<Panel refreshToken={2} />);
    expect(await screen.findByRole("button", { name: /unmatched \(2\)/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove Instagram from draft" })).toBeNull();
  });

  it("brings the tabs back when a second platform's videos arrive", async () => {
    const data = { matched: [] as unknown[], unmatched: youtube10() as unknown[] };
    const fetchMock = installFetch(data);
    const view = render(<Panel refreshToken={0} />);
    await screen.findByTestId("single-platform-list");

    data.unmatched = [...youtube10(), post("ig-1", "INSTAGRAM", 20)];
    view.rerender(<Panel refreshToken={1} />);
    expect(await screen.findByRole("button", { name: /unmatched \(11\)/i })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalled();
    expect(screen.queryByTestId("single-platform-list")).toBeNull();
    // D1 already put the panel on Unmatched, where the builder now lives.
    expect(screen.getByText("@instagram_20")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /match 0 group/i })).toBeInTheDocument();
  });
});
