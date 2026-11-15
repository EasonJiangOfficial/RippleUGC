// @vitest-environment jsdom
/**
 * PostCalendar, Money Lost (owner, 2026-11-14): *"for the calendar before
 * showing how much you've missed out on with green and red it doesnt really
 * show up in the new ui can you add it back"*.
 *
 * The same read and computation as /finances (lib/finances/money-loss.ts): a
 * green wash on an earned day, a red wash and "-$X" on a completed day that
 * missed its daily target, nothing on today or the future, nothing without
 * `showEarnings`, earnings without loss when the loss read fails, and a red
 * "Missed ~$Y" (an estimate, never added to Earned) in the toolbar.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { PostCalendar } from "@/components/posts/PostCalendar";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => ({ warning: vi.fn(), error: vi.fn(), success: vi.fn() }) }));

// Wednesday 2026-09-16, local time.
const NOW = new Date(2026, 8, 16, 9, 0, 0);
const at = (day: number, hour = 12) => new Date(2026, 8, day, hour, 0, 0).toISOString();

const POSTS = [
  { id: "p-next", description: "Next one", status: "SCHEDULED", scheduledAt: at(18), campaignId: "c-1", creativePhase: "FILMING", targets: [] },
  { id: "p-old", description: "Old one", status: "PUBLISHED", scheduledAt: at(1), campaignId: "c-1", creativePhase: "POSTED", targets: [] },
];
const CAMPAIGNS = [{ id: "c-1", name: "Glow Serum", color: "#e4572e", logoUrl: null }];
// Earned: Sep 3 only.
const MONTH = {
  earnings: [{ postedAt: at(3), totalEarned: 12.4, totalViews: 1000, campaignId: "c-1" }],
  campaignEarnings: [],
  summary: { totalEarned: 12.4 },
};
// One video a day on c-1. Posted Sep 2 and Sep 3. Sep 1 prices at the deal's
// terms ($10, no history yet); Sep 4-15 at the 30-day average ($12.40).
const LOSS = {
  earnings: MONTH.earnings,
  contentRows: [
    { postedAt: at(2), campaignId: "c-1" },
    { postedAt: at(3), campaignId: "c-1" },
  ],
  dealTargets: [{ campaignId: "c-1", dailyVideos: 1, createdAt: "2026-08-01T00:00:00.000Z", archivedAt: null, paymentPerVideo: 10 }],
  platformAvgPerVideo: null,
  priorRates: {},
};

type Handler = (url: string) => Promise<Response> | Response;
const json = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body }) as Response;
let loss: Handler;
let fetcher: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  loss = () => json(LOSS);
  fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/api/posts")) return json(POSTS);
    if (url.endsWith("/api/campaigns")) return json(CAMPAIGNS);
    if (url.startsWith("/api/finances") && url.includes("lossRates=1")) return loss(url);
    if (url.startsWith("/api/finances")) return json(MONTH);
    return json({}, false);
  });
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function openMonth(props: { showEarnings?: boolean } = { showEarnings: true }) {
  const view = render(<PostCalendar {...props} />);
  await screen.findByTestId("calendar-post-p-next");
  fireEvent.click(screen.getByRole("button", { name: "month" }));
  return view;
}
const cell = (day: number) => screen.getByTestId(`calendar-day-cell-2026-09-${String(day).padStart(2, "0")}`);

describe("PostCalendar Money Lost", () => {
  it("Month: green on an earned day, red plus -$X on a missed past day, nothing today or after", async () => {
    await openMonth();
    await waitFor(() => expect(cell(1)).toHaveAttribute("data-wash", "lost"));
    expect(within(cell(1)).getByTestId("calendar-day-lost-2026-09-01")).toHaveTextContent("-$10");
    expect(cell(3)).toHaveAttribute("data-wash", "earned");
    expect(within(cell(3)).getByTestId("calendar-day-earned-2026-09-03")).toHaveTextContent("$12.40");
    // Posted, earned nothing yet: neither.
    expect(cell(2)).not.toHaveAttribute("data-wash");
    expect(within(cell(15)).getByTestId("calendar-day-lost-2026-09-15")).toHaveTextContent("-$12.40");
    for (const day of [16, 17, 18, 30]) {
      expect(cell(day)).not.toHaveAttribute("data-wash");
      expect(within(cell(day)).queryByTestId(/calendar-day-lost-/)).toBeNull();
    }
    // The chip still sits in a washed cell, readable.
    expect(within(cell(1)).getByTestId("calendar-post-p-old")).toBeTruthy();
  });

  it("toolbar: a red 'Missed ~$Y' for the period with the estimate tooltip, beside Earned and not added to it", async () => {
    await openMonth();
    const missed = await screen.findByTestId("calendar-period-missed");
    // Sep 1 at $10 + Sep 4-15 at $12.40.
    expect(missed).toHaveTextContent("Missed ~$158.80");
    expect(missed.getAttribute("title")).toMatch(/^Estimate: daily-target videos you didn't post/);
    expect(screen.getByTestId("calendar-period-earned")).toHaveTextContent("Earned $12.40");
  });

  it("Week (rolling, from today): no loss today or ahead; the past week, one click back, is red", async () => {
    render(<PostCalendar showEarnings />);
    await screen.findByTestId("calendar-post-p-next");
    await waitFor(() => expect(fetcher.mock.calls.some((c) => String(c[0]).includes("lossRates=1"))).toBe(true));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByTestId("calendar-period-missed")).toBeNull();
    expect(screen.getByTestId("calendar-day-head-2026-09-16")).not.toHaveAttribute("data-wash");

    fireEvent.click(screen.getByRole("button", { name: "Previous week" }));
    expect(await screen.findByTestId("calendar-period-missed")).toHaveTextContent("Missed ~$86.80");
    const head = screen.getByTestId("calendar-day-head-2026-09-12");
    expect(head).toHaveAttribute("data-wash", "lost");
    expect(within(head).getByTestId("calendar-day-lost-2026-09-12")).toHaveTextContent("-$12.40");
  });

  it("nothing at all without showEarnings: no loss read, no wash, no Missed", async () => {
    await openMonth({ showEarnings: false });
    expect(fetcher.mock.calls.some((c) => String(c[0]).startsWith("/api/finances"))).toBe(false);
    expect(cell(1)).not.toHaveAttribute("data-wash");
    expect(screen.queryByTestId(/calendar-day-lost-/)).toBeNull();
    expect(screen.queryByTestId("calendar-period-missed")).toBeNull();
  });

  it.each([
    ["a 500", () => json({ error: "boom" }, false)],
    ["a network error", () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("a loss read failure (%s) shows the earnings without the loss", async (_label, fail) => {
    loss = fail as Handler;
    await openMonth();
    await waitFor(() => expect(cell(3)).toHaveAttribute("data-wash", "earned"));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.getByTestId("calendar-period-earned")).toHaveTextContent("Earned $12.40");
    expect(cell(1)).not.toHaveAttribute("data-wash");
    expect(screen.queryByTestId(/calendar-day-lost-/)).toBeNull();
    expect(screen.queryByTestId("calendar-period-missed")).toBeNull();
  });

  it("keeps the loss figures on screen while a refresh re-reads them", async () => {
    const { rerender } = render(<PostCalendar showEarnings refreshKey={0} />);
    await screen.findByTestId("calendar-post-p-next");
    fireEvent.click(screen.getByRole("button", { name: "month" }));
    expect(await screen.findByTestId("calendar-day-lost-2026-09-01")).toHaveTextContent("-$10");

    let release!: (r: Response) => void;
    loss = () => new Promise<Response>((r) => { release = r; });
    rerender(<PostCalendar showEarnings refreshKey={1} />);
    await waitFor(() => expect(fetcher.mock.calls.filter((c) => String(c[0]).includes("lossRates=1")).length).toBe(2));
    expect(screen.getByTestId("calendar-day-lost-2026-09-01")).toHaveTextContent("-$10");
    expect(screen.getByTestId("calendar-period-missed")).toHaveTextContent("Missed ~$158.80");

    await act(async () => {
      release(json({ ...LOSS, contentRows: [...LOSS.contentRows, { postedAt: at(1), campaignId: "c-1" }] }));
    });
    await waitFor(() => expect(screen.queryByTestId("calendar-day-lost-2026-09-01")).toBeNull());
  });
});
