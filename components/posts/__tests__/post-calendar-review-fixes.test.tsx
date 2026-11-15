// @vitest-environment jsdom
/**
 * PostCalendar, review fixes (2026-11-14):
 *  - m1: read-only View-as disables drag-to-reschedule (the server 403s it).
 *  - m2: a Month double-click creates only on the cell's own empty space.
 *  - m3: the latest read wins, and a failed REFETCH keeps the posts on screen.
 *  - m5: with a `refreshKey` it does not also answer the refresh event, and a
 *    refresh keeps the day earnings on screen while it re-reads them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PostCalendar } from "@/components/posts/PostCalendar";
import { PLANNER_REFRESH_EVENT } from "@/lib/planner/refresh";
import type { DragEndEvent } from "@dnd-kit/core";

const { push, imp, dnd } = vi.hoisted(() => ({
  push: vi.fn(),
  imp: { readOnly: false },
  dnd: { onDragEnd: null as null | ((e: DragEndEvent) => void) },
}));
// Drag runs on dnd-kit (2026-11-14). jsdom has no layout, so a pointer drop
// cannot hit a day; the test fires the real onDragEnd with a day as the target,
// as planner-board.test.tsx does.
vi.mock("@dnd-kit/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@dnd-kit/core")>();
  const React = await import("react");
  return {
    ...actual,
    DndContext: (props: React.ComponentProps<typeof actual.DndContext>) => {
      dnd.onDragEnd = props.onDragEnd ?? null;
      return React.createElement(actual.DndContext, props);
    },
  };
});
function dropOnDay(postId: string, day: Date) {
  act(() => {
    dnd.onDragEnd?.({ active: { id: postId }, over: { id: "x", data: { current: { day } } } } as unknown as DragEndEvent);
  });
}
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ warning: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn() }),
}));
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: imp.readOnly, viewingName: null }),
}));

// Tuesday 2026-09-15, local time. The Week is rolling (today + 6), so the
// earnings day (Sep 15) is in it.
const NOW = new Date(2026, 8, 15, 9, 0, 0);
const at = (day: number, hour: number) => new Date(2026, 8, day, hour, 0, 0).toISOString();

const POSTS = [
  { id: "p-film", description: "Filming day", status: "SCHEDULED", scheduledAt: at(16, 12), campaignId: null, creativePhase: "FILMING", targets: [] },
];
const finances = (earned: number) => ({
  earnings: [{ postedAt: at(15, 10), totalEarned: earned, totalViews: 1000, campaignId: null }],
  campaignEarnings: [],
  summary: { totalEarned: earned },
});

type Handler = (url: string, init?: RequestInit) => Promise<Response> | Response;
const json = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body }) as Response;
let handler: Handler;
let fetcher: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  push.mockClear();
  imp.readOnly = false;
  handler = (url) => {
    if (url.endsWith("/api/posts")) return json(POSTS);
    if (url.endsWith("/api/campaigns")) return json([]);
    if (url.startsWith("/api/finances")) return json(finances(12.4));
    return json({}, false);
  };
  fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => handler(String(input), init));
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const postReads = () =>
  fetcher.mock.calls.filter((c) => String(c[0]).endsWith("/api/posts") && !(c[1] as RequestInit | undefined)?.method).length;
const patches = () => fetcher.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === "PATCH");

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** The month cell for a day: the day-number button sits in the cell's header row. */
function monthCell(label: string): HTMLElement {
  const dayButton = screen.getByTitle(`Open ${label}`);
  return dayButton.parentElement!.parentElement as HTMLElement;
}

async function openMonth() {
  await screen.findByTestId("calendar-post-p-film");
  fireEvent.click(screen.getByRole("button", { name: "month" }));
}

describe("m1: read-only View-as", () => {
  it("a SCHEDULED card is draggable outside View-as, and a drop PATCHes (control)", async () => {
    render(<PostCalendar />);
    await openMonth();
    const chip = screen.getByTestId("calendar-post-p-film");
    expect(chip).toHaveAttribute("data-draggable", "true");
    expect(chip.className).toContain("cursor-grab");
    expect(monthCell("Friday, September 18")).toBeTruthy();
    dropOnDay("p-film", new Date(2026, 8, 18));
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(JSON.parse(String((patches()[0][1] as RequestInit).body))).toEqual({
      scheduledAt: new Date(2026, 8, 18, 12, 0, 0).toISOString(),
    });
  });

  it("under View-as the card carries no drag affordance and a drop sends nothing", async () => {
    imp.readOnly = true;
    render(<PostCalendar />);
    await openMonth();
    const chip = screen.getByTestId("calendar-post-p-film");
    expect(chip).toHaveAttribute("data-draggable", "false");
    expect(chip.className).not.toContain("cursor-grab");
    dropOnDay("p-film", new Date(2026, 8, 18));
    await new Promise((r) => setTimeout(r, 10));
    expect(patches()).toHaveLength(0);

    // The week card too.
    fireEvent.click(screen.getByRole("button", { name: "week" }));
    const card = screen.getByTestId("calendar-post-p-film");
    expect(card).toHaveAttribute("data-draggable", "false");
    expect(card.className).not.toContain("cursor-grab");
  });
});

describe("m2: Month double-click creates only on the empty cell", () => {
  it("double-clicking a chip, the day number or '+N more' never opens the composer; the empty cell does", async () => {
    const many = Array.from({ length: 5 }, (_, i) => ({
      ...POSTS[0],
      id: `p-${i}`,
      scheduledAt: at(20, 10 + i),
    }));
    handler = (url) => {
      if (url.endsWith("/api/posts")) return json([...POSTS, ...many]);
      if (url.endsWith("/api/campaigns")) return json([]);
      return json({}, false);
    };
    render(<PostCalendar />);
    await openMonth();
    const composer = () => push.mock.calls.filter((c) => String(c[0]).startsWith("/posts/create?tab=new"));

    // `doubleClick` fires dblclick alone (no click), so the grid stays put.
    fireEvent.doubleClick(screen.getByTestId("calendar-post-p-0"));
    fireEvent.doubleClick(screen.getByText("+2 more"));
    fireEvent.doubleClick(screen.getByTitle("Open Sunday, September 20"));
    expect(composer()).toHaveLength(0);

    fireEvent.doubleClick(monthCell("Sunday, September 20"));
    expect(composer()).toHaveLength(1);
  });
});

describe("m3: stale reads and a failed refetch", () => {
  it("the latest read wins when an older one lands late", async () => {
    render(<PostCalendar />);
    await screen.findByTestId("calendar-post-p-film");

    const older = deferred<Response>();
    const newer = deferred<Response>();
    const queue = [older, newer];
    handler = (url) => {
      if (url.endsWith("/api/posts")) return queue.shift()!.promise;
      if (url.endsWith("/api/campaigns")) return json([]);
      return json({}, false);
    };
    act(() => {
      window.dispatchEvent(new CustomEvent(PLANNER_REFRESH_EVENT));
    });
    act(() => {
      window.dispatchEvent(new CustomEvent(PLANNER_REFRESH_EVENT));
    });
    await waitFor(() => expect(queue).toHaveLength(0));

    await act(async () => {
      newer.resolve(json([{ ...POSTS[0], description: "Newest title" }]));
    });
    await waitFor(() => expect(screen.getByTestId("calendar-title-p-film")).toHaveTextContent("Newest title"));
    await act(async () => {
      older.resolve(json([{ ...POSTS[0], description: "Stale title" }]));
    });
    expect(screen.getByTestId("calendar-title-p-film")).toHaveTextContent("Newest title");
  });

  it("a failed refetch after a good load keeps the posts and shows no error card", async () => {
    render(<PostCalendar />);
    await screen.findByTestId("calendar-post-p-film");
    handler = (url) => (url.endsWith("/api/posts") ? json({ error: "boom" }, false) : json([]));
    act(() => {
      window.dispatchEvent(new CustomEvent(PLANNER_REFRESH_EVENT));
    });
    await waitFor(() => expect(postReads()).toBe(2));
    await new Promise((r) => setTimeout(r, 10));
    expect(screen.queryByText(/Something went wrong/)).toBeNull();
    expect(screen.getByTestId("calendar-post-p-film")).toBeTruthy();

    // A thrown read (network) behaves the same.
    handler = () => {
      throw new Error("offline");
    };
    act(() => {
      window.dispatchEvent(new CustomEvent(PLANNER_REFRESH_EVENT));
    });
    await waitFor(() => expect(postReads()).toBe(3));
    await new Promise((r) => setTimeout(r, 10));
    expect(screen.queryByText(/Something went wrong/)).toBeNull();
    expect(screen.getByTestId("calendar-post-p-film")).toBeTruthy();
  });

  it("a failed FIRST load still shows the error card", async () => {
    handler = (url) => (url.endsWith("/api/posts") ? json({}, false) : json([]));
    render(<PostCalendar />);
    expect(await screen.findByText(/Something went wrong/)).toBeTruthy();
  });
});

describe("m5: one fetch per refresh, earnings never blank", () => {
  it("with a refreshKey, the refresh event alone fetches nothing; the key bump fetches once", async () => {
    const { rerender } = render(<PostCalendar refreshKey={0} />);
    await screen.findByTestId("calendar-post-p-film");
    expect(postReads()).toBe(1);

    act(() => {
      window.dispatchEvent(new CustomEvent(PLANNER_REFRESH_EVENT));
    });
    rerender(<PostCalendar refreshKey={1} />);
    await waitFor(() => expect(postReads()).toBe(2));
    await new Promise((r) => setTimeout(r, 10));
    expect(postReads()).toBe(2);
  });

  it("keeps the previous day figures while a refresh re-reads them, then shows the new ones", async () => {
    const { rerender } = render(<PostCalendar showEarnings refreshKey={0} />);
    expect(await screen.findByTestId("calendar-day-earned-2026-09-15")).toHaveTextContent("$12.40");

    const pending = deferred<Response>();
    handler = (url) => {
      if (url.endsWith("/api/posts")) return json(POSTS);
      if (url.endsWith("/api/campaigns")) return json([]);
      if (url.startsWith("/api/finances")) return pending.promise;
      return json({}, false);
    };
    // The EARNINGS read (the Money Lost read, lossRates=1, is its own request).
    const financeReads = () =>
      fetcher.mock.calls.filter((c) => String(c[0]).startsWith("/api/finances") && !String(c[0]).includes("lossRates=1")).length;
    const before = financeReads();
    rerender(<PostCalendar showEarnings refreshKey={1} />);
    await waitFor(() => expect(financeReads()).toBe(before + 1));

    // In flight: the old figure stays.
    expect(screen.getByTestId("calendar-day-earned-2026-09-15")).toHaveTextContent("$12.40");
    expect(screen.getByTestId("calendar-period-earned")).toHaveTextContent("Earned $12.40");

    await act(async () => {
      pending.resolve(json(finances(20.5)));
    });
    await waitFor(() => expect(screen.getByTestId("calendar-day-earned-2026-09-15")).toHaveTextContent("$20.50"));
  });
});
