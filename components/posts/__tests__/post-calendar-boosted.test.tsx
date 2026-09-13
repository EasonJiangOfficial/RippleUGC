// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { PostCalendar } from "../PostCalendar";
import { BOOSTED_FREEZE_LOCK_COPY } from "@/lib/scheduling/lead-time";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => ({ warning: vi.fn(), error: vi.fn(), success: vi.fn() }) }));
const at = "2026-09-13T12:00:00Z";
const returned = "2026-09-13T12:17:00Z";
const posts = [
  { id: "boosted", description: "Boosted post", premiumRail: true, scheduledAt: at, status: "SCHEDULED", targets: [
    { id: "ig", remoteScheduledFor: returned, providerStatus: "assigned", igFacebookCrosspost: true, connectedAccount: { platform: "INSTAGRAM", username: "creator" } },
    { id: "tt", remoteScheduledFor: "2026-09-13T12:32:00Z", providerStatus: "queued", connectedAccount: { platform: "TIKTOK", username: "creator" } },
  ] },
  { id: "native", description: "Normal post", premiumRail: false, scheduledAt: at, status: "SCHEDULED", targets: [] },
];
let fetcher: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-09-13T11:00:00Z"));
  fetcher = vi.fn(async (_input: unknown, _init?: RequestInit) => ({ ok: true, json: async () => posts }));
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it.each(["month", "week", "day"])("shows returned platform times and blocks frozen boosted drag in %s", async view => {
  render(<PostCalendar />);
  await screen.findByTestId("calendar-post-boosted");
  if (view !== "month") fireEvent.click(screen.getByRole("button", { name: view }));
  const boosted = screen.getByTestId("calendar-post-boosted");
  const native = screen.getByTestId("calendar-post-native");
  expect(boosted).toHaveAttribute("draggable", "false");
  expect(native).toHaveAttribute("draggable", "true");
  expect(within(boosted).getByText("Boosted", { exact: true })).toBeTruthy();
  expect(within(native).queryByText("Boosted", { exact: true })).toBeNull();
  expect(within(boosted).getByText(BOOSTED_FREEZE_LOCK_COPY)).toBeTruthy();
  expect(within(boosted).getByText(/Requested/)).toBeTruthy();
  expect(within(boosted).getByText(/Instagram: assigned/)).toBeTruthy();
  expect(within(boosted).getByText(/· queued/)).toBeTruthy();
  expect(boosted.querySelector(`time[datetime="${returned}"]`)).toBeTruthy();
  expect(boosted.querySelector('time[datetime="2026-09-13T12:32:00Z"]')).toBeTruthy();
  expect(within(boosted).getByText(/INSTAGRAM \+ FACEBOOK \(shared time\)/)).toBeTruthy();
  expect(within(boosted).getByText("Facebook crosspost requested; publication unconfirmed.")).toBeTruthy();
  expect(fireEvent.dragStart(boosted)).toBe(false);
  expect(fetcher.mock.calls.filter(call => (call[1] as RequestInit | undefined)?.method === "PATCH")).toHaveLength(0);
});

it("keeps boosted drag available outside the shared freeze window", async () => {
  vi.setSystemTime(new Date("2026-09-13T08:00:00Z"));
  render(<PostCalendar />);
  expect(await screen.findByTestId("calendar-post-boosted")).toHaveAttribute("draggable", "true");
  expect(screen.queryByTestId("calendar-freeze-boosted")).toBeNull();
});

it("constrains a long month title separately from returned schedule details", async () => {
  const title = "LongUnbrokenTitle".repeat(30);
  fetcher.mockResolvedValueOnce({ ok: true, json: async () => [{ ...posts[0], description: title }] });
  render(<PostCalendar />);
  const card = await screen.findByTestId("calendar-post-boosted");
  const titleLine = within(card).getByTestId("calendar-title-boosted");
  expect(titleLine).toHaveClass("block", "min-w-0", "truncate");
  expect(titleLine).toHaveTextContent(title.slice(0, 60));
  const schedule = within(card).getByLabelText("Provider schedule");
  expect(titleLine.contains(schedule)).toBe(false);
  expect(schedule).toHaveTextContent("INSTAGRAM + FACEBOOK (shared time)");
  expect(card).toHaveClass("min-w-0", "overflow-hidden");
});

it.each(["week", "day"])("constrains the %s title flex row without truncating returned times", async view => {
  fetcher.mockResolvedValueOnce({ ok: true, json: async () => [{ ...posts[0], description: "UnbrokenCalendarTitle".repeat(30) }] });
  render(<PostCalendar />);
  await screen.findByTestId("calendar-post-boosted");
  fireEvent.click(screen.getByRole("button", { name: view }));
  const card = screen.getByTestId("calendar-post-boosted");
  const title = within(card).getByTestId("calendar-title-boosted");
  expect(card).toHaveClass("min-w-0", "max-w-full", "overflow-hidden");
  expect(title).toHaveClass("min-w-0", "truncate");
  expect(title.contains(within(card).getByLabelText("Provider schedule"))).toBe(false);
  expect(card.querySelector(`time[datetime="${returned}"]`)).toBeTruthy();
});
