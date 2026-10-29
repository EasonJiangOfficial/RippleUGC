// @vitest-environment jsdom
/**
 * CreatorTargetCalendar — the coach's daily video target calendar (owner
 * 2026-10-23: "It should show a calendar with days and whether they hit their
 * video targets on those days ... the platforms that they posted on (with
 * icons), and then, out of how many videos they were supposed to post that
 * day, how many they actually did").
 *
 * `fetch` is stubbed, so every assertion is about the URL the route receives
 * and what the coach sees for a given contract C payload.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, within, cleanup, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DailyTargetCalendarPayload, TargetDay } from "@/lib/org/daily-target-calendar";
import type { PostDetailPayload } from "@/lib/org/post-detail";
import { CreatorTargetCalendar } from "@/components/org/CreatorTargetCalendar";

// Radix Popper measures its anchor; jsdom has no ResizeObserver.
class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const vids = (ids: string[], platforms = ["TIKTOK"]) =>
  ids.map((postId) => ({ postId, thumbnailUrl: `/api/thumbnail?id=${postId}&type=PLATFORM_POST`, platforms }));

/** October 2026, today the 22nd (a Thursday), one deal at 1/day from the 16th. */
function october(over: Record<string, Partial<TargetDay>> = {}): DailyTargetCalendarPayload {
  const days: TargetDay[] = Array.from({ length: 31 }, (_, i) => {
    const date = `2026-10-${String(i + 1).padStart(2, "0")}`;
    const base: TargetDay =
      date > "2026-10-22"
        ? { date, target: 1, posted: 0, status: "future", platforms: [], videos: [] }
        : date < "2026-10-16"
          ? { date, target: 0, posted: 0, status: "none", platforms: [], videos: [] }
          : { date, target: 1, posted: 0, status: "missed", platforms: [], videos: [] };
    return { ...base, ...over[date] };
  });
  return { month: "2026-10", timeZone: "America/New_York", today: "2026-10-22", days, summary: { hitDays: 3, targetDays: 6 } };
}

const DEFAULT = october({
  "2026-10-16": { posted: 1, status: "hit", platforms: ["TIKTOK"], videos: vids(["p16"]) },
  "2026-10-18": {
    target: 2,
    posted: 4,
    status: "hit",
    platforms: ["INSTAGRAM", "TIKTOK"],
    videos: [...vids(["p18a", "p18b"], ["INSTAGRAM", "TIKTOK"]), ...vids(["p18c", "p18d"])],
  },
  "2026-10-19": { target: 2, posted: 1, status: "partial", platforms: ["YOUTUBE"], videos: vids(["p19"], ["YOUTUBE"]) },
  "2026-10-20": { posted: 2, status: "hit", platforms: ["TIKTOK"], videos: vids(["p20"]) },
  "2026-10-21": { posted: 1, status: "hit", platforms: ["TIKTOK"], videos: vids(["p21"]) },
  "2026-10-10": { posted: 1, status: "none", platforms: ["TIKTOK"], videos: vids(["p10"]) },
});

function detail(postId: string): PostDetailPayload {
  return {
    post: {
      postId,
      platform: "TIKTOK",
      platformPostId: `ext-${postId}`,
      username: "ana",
      caption: `Clip ${postId}`,
      thumbnailUrl: null,
      videoUrl: `https://www.tiktok.com/@ana/video/${postId}`,
      mediaType: "VIDEO",
      postedAt: "2026-10-18T15:00:00.000Z",
      viewsSyncedAt: "2026-10-22T15:00:00.000Z",
      importedPost: true,
      metrics: { views: 1200, likes: 40, comments: 3, shares: 2, saves: null, engagementRate: 0.036 },
    },
    copies: [],
    history: [],
    feedback: [],
    discord: { connected: true, channelMapped: true },
  };
}

let payloadFor: (month: string | null) => DailyTargetCalendarPayload | "fail" = () => DEFAULT;
const fetchMock = vi.fn();
const calendarCalls = () =>
  fetchMock.mock.calls
    .map(([u]) => new URL(String(u), "http://x"))
    .filter((u) => u.pathname.endsWith("/daily-targets"));

beforeEach(() => {
  payloadFor = () => DEFAULT;
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input: string) => {
    const url = new URL(String(input), "http://x");
    if (url.pathname.endsWith("/daily-targets")) {
      const body = payloadFor(url.searchParams.get("month"));
      if (body === "fail") return { ok: false, status: 500, json: async () => ({ error: "boom" }) };
      return { ok: true, status: 200, json: async () => body };
    }
    // The slideout's player probes the org play route (owner, 2026-10-24).
    if (/\/posts\/[^/]+\/play$/.test(url.pathname)) {
      return { ok: true, status: 200, json: async () => ({ state: "unavailable", reason: "no-source-video" }) };
    }
    const m = url.pathname.match(/\/posts\/([^/]+)$/);
    if (m) return { ok: true, status: 200, json: async () => detail(m[1]) };
    throw new Error(`unexpected fetch ${url.pathname}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("ResizeObserver", NoopResizeObserver);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderCalendar(props: Partial<React.ComponentProps<typeof CreatorTargetCalendar>> = {}) {
  return render(
    <CreatorTargetCalendar creatorId="c1" orgKind="community" readOnly={false} creatorName="Ana Lopez" {...props} />,
  );
}
const cell = (date: string) => document.querySelector(`li[data-date="${date}"]`) as HTMLElement;
const dayButton = (name: RegExp) => screen.getByRole("button", { name });

describe("<CreatorTargetCalendar /> — the read", () => {
  it("loads the creator's current month from the org route", async () => {
    renderCalendar();
    await screen.findByText("Hit 3 of 6 days");
    const url = calendarCalls()[0];
    expect(url.pathname).toBe("/api/org/members/c1/daily-targets");
    expect(Object.fromEntries(url.searchParams)).toEqual({ orgKind: "community" });
  });

  it("asks with orgKind=brand on the brand twin", async () => {
    renderCalendar({ orgKind: "brand" });
    await screen.findByText("Hit 3 of 6 days");
    expect(calendarCalls()[0].searchParams.get("orgKind")).toBe("brand");
  });

  it("shows the month summary once, and none when no day had a target", async () => {
    renderCalendar();
    expect(await screen.findAllByText("Hit 3 of 6 days")).toHaveLength(1);
    cleanup();
    payloadFor = () => ({ ...october(), summary: { hitDays: 0, targetDays: 0 } });
    renderCalendar();
    await screen.findByRole("list", { name: "Oct 2026" });
    expect(screen.queryByTestId("target-summary")).toBeNull();
  });

  it("an error offers Retry, and Retry loads", async () => {
    let fail = true;
    payloadFor = () => (fail ? "fail" : DEFAULT);
    renderCalendar();
    const retry = await screen.findByRole("button", { name: "Retry" });
    fail = false;
    fireEvent.click(retry);
    await screen.findByText("Hit 3 of 6 days");
  });
});

describe("<CreatorTargetCalendar /> — each day", () => {
  it("starts the grid on the right weekday (Oct 1 2026 is a Thursday)", async () => {
    renderCalendar();
    const grid = await screen.findByRole("list", { name: "Oct 2026" });
    const items = Array.from(grid.children);
    expect(items.slice(0, 4).every((li) => li.getAttribute("aria-hidden") === "true")).toBe(true);
    expect(items[4]).toHaveAttribute("data-date", "2026-10-01");
  });

  it("states posted/target and the status in words and icon, never colour alone", async () => {
    renderCalendar();
    await screen.findByText("Hit 3 of 6 days");
    expect(dayButton(/^Sunday, October 18, 4 of 2 videos, Hit, Instagram, TikTok$/)).toBeTruthy();
    expect(within(cell("2026-10-18")).getByText("4/2")).toBeTruthy();
    expect(cell("2026-10-18").querySelector("svg.lucide-circle-check")).not.toBeNull();

    expect(dayButton(/^Monday, October 19, 1 of 2 videos, Partial, YouTube$/)).toBeTruthy();
    expect(cell("2026-10-19").querySelector("svg.lucide-contrast")).not.toBeNull();

    const missed = within(cell("2026-10-17")).getByRole("group");
    expect(missed).toHaveAccessibleName("Saturday, October 17, 0 of 1 videos, Missed");
    expect(missed.querySelector("svg.lucide-circle-x")).not.toBeNull();
    expect(cell("2026-10-17")).toHaveAttribute("data-state", "missed");
  });

  it("today below target reads In progress, not Missed, and is marked as today", async () => {
    renderCalendar();
    await screen.findByText("Hit 3 of 6 days");
    const today = within(cell("2026-10-22")).getByRole("group");
    expect(today).toHaveAccessibleName("Thursday, October 22, 0 of 1 videos, In progress");
    expect(today).toHaveAttribute("aria-current", "date");
    expect(today.querySelector("svg.lucide-clock")).not.toBeNull();
    expect(cell("2026-10-22")).toHaveAttribute("data-state", "today");
  });

  it("future days are muted: no count, no button", async () => {
    renderCalendar();
    await screen.findByText("Hit 3 of 6 days");
    const future = within(cell("2026-10-23")).getByRole("group");
    expect(future).toHaveAccessibleName("Friday, October 23, Upcoming");
    expect(within(cell("2026-10-23")).queryByText("0/1")).toBeNull();
    expect(future.className).toMatch(/border-dashed/);
  });

  it("a zero-target day says so, and still counts a video posted that day", async () => {
    renderCalendar();
    await screen.findByText("Hit 3 of 6 days");
    expect(dayButton(/^Saturday, October 10, 1 video, No target, TikTok$/)).toBeTruthy();
    expect(within(cell("2026-10-10")).getByText("1")).toBeTruthy();
    expect(within(cell("2026-10-09")).getByRole("group")).toHaveAccessibleName("Friday, October 9, No target");
    // Colour + icon, never colour alone: "No target" draws its own muted mark,
    // so it cannot be mistaken for a blank cell.
    expect(cell("2026-10-09").querySelector("svg.lucide-circle-minus")).not.toBeNull();
    expect(cell("2026-10-10").querySelector("svg.lucide-circle-minus")).not.toBeNull();
  });

  // 2026-10-23 ruling (review UI-2): below 640px a cell keeps compact platform
  // dots ("counts + dots"); only the thumbnails are hidden there.
  it("draws the platforms at every width and up to three thumbnails with +n, thumbnails hidden below 640px", async () => {
    renderCalendar();
    await screen.findByText("Hit 3 of 6 days");
    const c = cell("2026-10-18");
    expect(c.querySelectorAll('[role="img"][aria-label="Instagram"], [role="img"][aria-label="TikTok"]').length).toBeGreaterThanOrEqual(2);
    const thumbs = c.querySelectorAll("img");
    expect(thumbs).toHaveLength(3);
    // sm+ shows two and "+2"; lg+ shows three and "+1".
    expect(within(c).getByText("+2").className).toMatch(/lg:hidden/);
    expect(within(c).getByText("+1").className).toMatch(/\bhidden\b.*\blg:inline\b/);
    const strip = thumbs[0].closest("span.hidden") as HTMLElement;
    expect(strip.className).toMatch(/\bhidden\b.*\bsm:flex\b/);
    const dots = within(c).getByTestId("day-platforms");
    expect(dots.className).not.toMatch(/(^|\s)hidden(\s|$)/);
    expect(dots.querySelector('[role="img"][aria-label="TikTok"]')).not.toBeNull();
    expect(dots.innerHTML).toContain("h-2 w-2 sm:h-3 sm:w-3");
  });

  // The heal rung (the old page tests' "heal-rung mutation check"): an expired
  // CDN thumbnail falls back ONCE to the self-healing endpoint for that row.
  it("a day thumbnail whose stored URL fails swaps to /api/thumbnail for its post row", async () => {
    payloadFor = () =>
      october({
        "2026-10-16": {
          posted: 1,
          status: "hit",
          platforms: ["TIKTOK"],
          videos: [{ postId: "db-heal-1", thumbnailUrl: "https://cdn.example/expired.jpg", platforms: ["TIKTOK"] }],
        },
      });
    renderCalendar();
    await screen.findByText("Hit 3 of 6 days");
    const img = cell("2026-10-16").querySelector("img") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe("https://cdn.example/expired.jpg");
    fireEvent.error(img);
    expect((cell("2026-10-16").querySelector("img") as HTMLImageElement).getAttribute("src")).toBe(
      "/api/thumbnail?id=db-heal-1&type=PLATFORM_POST",
    );
  });
});

describe("<CreatorTargetCalendar /> — popover and slideout", () => {
  it("clicking a day lists that day's videos with their platforms", async () => {
    const user = userEvent.setup();
    renderCalendar();
    await screen.findByText("Hit 3 of 6 days");
    await user.click(dayButton(/^Sunday, October 18,/));
    const list = await screen.findByRole("list", { name: "Videos on October 18" });
    const items = within(list).getAllByRole("button");
    expect(items.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Open video 1: Instagram, TikTok",
      "Open video 2: Instagram, TikTok",
      "Open video 3: TikTok",
      "Open video 4: TikTok",
    ]);
  });

  it("names videos that went live but have not synced yet", async () => {
    const user = userEvent.setup();
    renderCalendar();
    await screen.findByText("Hit 3 of 6 days");
    await user.click(dayButton(/^Tuesday, October 20,/));
    expect(await screen.findByText("1 more not synced yet")).toBeTruthy();
  });

  it("a video opens the post slideout, steps through that day only, and Escape returns focus to the day", async () => {
    const user = userEvent.setup();
    renderCalendar();
    await screen.findByText("Hit 3 of 6 days");
    const day = dayButton(/^Sunday, October 18,/);
    await user.click(day);
    await user.click(await screen.findByRole("button", { name: "Open video 2: Instagram, TikTok" }));

    const sheet = await screen.findByRole("dialog");
    await within(sheet).findByText("Clip p18b");
    expect(fetchMock.mock.calls.some(([u]) => String(u).startsWith("/api/org/members/c1/posts/p18b?orgKind=community"))).toBe(true);
    expect(screen.queryByRole("list", { name: "Videos on October 18" })).toBeNull();

    // Next steps to the day's third video, never off the day.
    await user.keyboard("{ArrowRight}");
    await within(sheet).findByText("Clip p18c");
    await user.keyboard("{ArrowRight}");
    await within(sheet).findByText("Clip p18d");
    await user.keyboard("{ArrowRight}");
    await within(sheet).findByText("Clip p18d");
    expect(fetchMock.mock.calls.some(([u]) => /\/posts\/p19\?/.test(String(u)))).toBe(false);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(dayButton(/^Sunday, October 18,/)));
  });

  it("readOnly (View-as): the slideout has no feedback composer", async () => {
    const user = userEvent.setup();
    renderCalendar({ readOnly: true });
    await screen.findByText("Hit 3 of 6 days");
    await user.click(dayButton(/^Friday, October 16,/));
    await user.click(await screen.findByRole("button", { name: "Open video 1: TikTok" }));
    const sheet = await screen.findByRole("dialog");
    await within(sheet).findByText("Clip p16");
    expect(within(sheet).queryByRole("textbox")).toBeNull();
  });
});

describe("<CreatorTargetCalendar /> — month pager", () => {
  it("next is disabled on the current month; prev loads the month before, then next comes back", async () => {
    payloadFor = (month) =>
      month === "2026-09"
        ? {
            ...october(),
            month: "2026-09",
            days: Array.from({ length: 30 }, (_, i) => ({
              date: `2026-09-${String(i + 1).padStart(2, "0")}`,
              target: 0,
              posted: 0,
              status: "none" as const,
              platforms: [],
              videos: [],
            })),
            summary: { hitDays: 0, targetDays: 0 },
          }
        : DEFAULT;
    renderCalendar();
    await screen.findByText("Hit 3 of 6 days");
    const next = screen.getByRole("button", { name: "Next month" });
    expect(next).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(next);
    expect(calendarCalls()).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    await screen.findByRole("list", { name: "Sep 2026" });
    expect(calendarCalls().at(-1)!.searchParams.get("month")).toBe("2026-09");
    expect(screen.getByRole("button", { name: "Next month" })).not.toHaveAttribute("aria-disabled");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    });
    await screen.findByRole("list", { name: "Oct 2026" });
    expect(calendarCalls().at(-1)!.searchParams.get("month")).toBe("2026-10");
  });

  // 2026-10-25 (review leftover e): the brand twin used to key this calendar
  // on matchVersion, so every match / irrelevant change remounted it onto the
  // current month while the coach was reading an earlier one. A bump of
  // refreshToken refetches the month ON SCREEN, in place.
  it("a refreshToken bump refetches the viewed month and keeps it", async () => {
    const september = (posted: number): DailyTargetCalendarPayload => ({
      ...october(),
      month: "2026-09",
      days: Array.from({ length: 30 }, (_, i) => ({
        date: `2026-09-${String(i + 1).padStart(2, "0")}`,
        target: 1,
        posted: i === 9 ? posted : 0,
        status: i === 9 && posted > 0 ? ("hit" as const) : ("missed" as const),
        platforms: [],
        videos: [],
      })),
      summary: { hitDays: posted > 0 ? 1 : 0, targetDays: 30 },
    });
    let septemberPosted = 1;
    payloadFor = (month) => (month === "2026-09" ? september(septemberPosted) : DEFAULT);
    const { rerender } = renderCalendar({ orgKind: "brand", refreshToken: 0 });
    await screen.findByText("Hit 3 of 6 days");
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    await screen.findByText("Hit 1 of 30 days");

    // The match regrouped videos: the server's September changed.
    septemberPosted = 0;
    const before = calendarCalls().length;
    rerender(
      <CreatorTargetCalendar creatorId="c1" orgKind="brand" readOnly={false} creatorName="Ana Lopez" refreshToken={1} />,
    );
    await screen.findByText("Hit 0 of 30 days");
    expect(calendarCalls()).toHaveLength(before + 1);
    expect(calendarCalls().at(-1)!.searchParams.get("month")).toBe("2026-09");
    expect(screen.getByRole("list", { name: "Sep 2026" })).toBeInTheDocument();
  });

  it("a refresh before any month step stays on the month the first answer showed", async () => {
    const { rerender } = renderCalendar({ refreshToken: 0 });
    await screen.findByText("Hit 3 of 6 days");
    expect(calendarCalls()[0].searchParams.get("month")).toBeNull();
    rerender(
      <CreatorTargetCalendar creatorId="c1" orgKind="community" readOnly={false} creatorName="Ana Lopez" refreshToken={1} />,
    );
    await waitFor(() => expect(calendarCalls()).toHaveLength(2));
    expect(calendarCalls()[1].searchParams.get("month")).toBe("2026-10");
  });
});
