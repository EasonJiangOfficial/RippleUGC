// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import AdminOverviewTab from "../AdminOverviewTab";
import type { AdminStats } from "../AdminUI";

const stats = { users: { total: 42, paying: 8, active7d: 6 }, brands: { total: 3 }, posts: { published: 120, failed: 99 } } as AdminStats;
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("names the four business totals according to their source fields", () => {
  vi.stubGlobal("fetch", vi.fn());
  render(<AdminOverviewTab stats={stats} onRetryStats={() => {}} systemAlertCounts={null} canViewSystemHealth={false} canViewEditors={false} canViewPartnerCalls={false} onSelectTab={() => {}} renderDetails={() => null} />);
  expect(screen.getByText("Users").parentElement).toHaveTextContent("42");
  expect(screen.getByText("Posting users (7d)").parentElement).toHaveTextContent("6");
  expect(screen.getByText("Posting users (7d)")).toHaveAttribute("title", expect.stringMatching(/created a post/i));
  expect(screen.getByText("Organization accounts").parentElement).toHaveTextContent("3");
  expect(screen.getByText("Published posts").parentElement).toHaveTextContent("120");
  expect(screen.queryByText("Paying creators")).toBeNull();
});

it("shows actionable queues without mistaking lifetime failed posts for open work, and mounts detail only on demand", async () => {
  const fetcher = vi.fn(async (url: string) => ({ ok: true, json: async () =>
    url.includes("withdrawals") ? { requests: [{ status: "REQUESTED" }, { status: "SETTLED" }] }
      : { available: true, queue: [{ status: "AWAITING_BOOKING" }], pending: [{ campaignId: "p1" }], truncated: false, pendingTruncated: false } }));
  vi.stubGlobal("fetch", fetcher);
  const onSelectTab = vi.fn();
  const renderDetails = vi.fn(() => <div>Detailed stats mounted</div>);
  render(<AdminOverviewTab stats={stats} onRetryStats={() => {}} systemAlertCounts={{ info: 0, warn: 2, error: 2, critical: 1, persistentWarn: 1, total: 5 }} canViewSystemHealth canViewEditors canViewPartnerCalls onSelectTab={onSelectTab} renderDetails={renderDetails} />);
  expect(renderDetails).not.toHaveBeenCalled();
  expect(screen.queryByText("99")).toBeNull();
  expect(await screen.findByText("1 payout request")).toBeInTheDocument();
  expect(screen.getByText("1 boosted setup")).toBeInTheDocument();
  expect(screen.getByText("1 boost request")).toBeInTheDocument();
  expect(screen.getByText("1 persistent system warning")).toBeInTheDocument();
  const systemQueue = screen.getByRole("button", { name: /3 open system errors/i });
  expect(systemQueue.className).toContain("focus-visible:outline-[var(--color-primary)]");
  fireEvent.click(systemQueue);
  expect(onSelectTab).toHaveBeenCalledWith("system-health");
  fireEvent.click(screen.getByRole("button", { name: /show detailed statistics/i }));
  expect(renderDetails).toHaveBeenCalledTimes(1);
});

it("does not fetch queues without grants and keeps unknown counts explicit", async () => {
  const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
  render(<AdminOverviewTab stats={null} statsError onRetryStats={() => {}} systemAlertCounts={null} canViewSystemHealth={false} canViewEditors={false} canViewPartnerCalls={false} onSelectTab={() => {}} renderDetails={() => null} />);
  await waitFor(() => expect(fetcher).not.toHaveBeenCalled());
  expect(screen.getByText(/business totals unavailable/i)).toBeInTheDocument();
  expect(screen.queryByText(/all clear/i)).toBeNull();
});

it("shows a retry after a queue failure instead of an empty queue", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true, json: async () => ({ requests: [] }) });
  vi.stubGlobal("fetch", fetcher);
  render(<AdminOverviewTab stats={stats} onRetryStats={() => {}} systemAlertCounts={null} canViewSystemHealth={false} canViewEditors canViewPartnerCalls={false} onSelectTab={() => {}} renderDetails={() => null} />);
  expect(await screen.findByText(/payout request: unavailable/i)).toBeInTheDocument();
  const retry = screen.getByRole("button", { name: /retry queue counts/i });
  expect(retry.className).toContain("text-[var(--color-primary)]");
  fireEvent.click(retry);
  expect(await screen.findByText("0 payout requests")).toBeInTheDocument();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("labels retained totals as last known and offers retry after a failed refresh", () => {
  const onRetryStats = vi.fn();
  vi.stubGlobal("fetch", vi.fn());
  render(<AdminOverviewTab stats={stats} statsError onRetryStats={onRetryStats} systemAlertCounts={null} canViewSystemHealth={false} canViewEditors={false} canViewPartnerCalls={false} onSelectTab={() => {}} renderDetails={() => null} />);
  expect(screen.getByText("42")).toBeInTheDocument();
  expect(screen.getByText(/last known business totals/i)).toBeInTheDocument();
  const retry = screen.getByRole("button", { name: "Retry" });
  expect(retry.className).toContain("text-[var(--color-primary)]");
  fireEvent.click(retry);
  expect(onRetryStats).toHaveBeenCalledTimes(1);
});
