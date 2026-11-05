// @vitest-environment jsdom
/**
 * The finances page sends each row's OWN deal with its payment change.
 *
 * For a cross-platform group the server (/api/finances/post-payment) writes
 * ONLY the copies on the deal being paid, and refuses a group that spans two
 * deals when no campaignId names one. The row knows its deal (the best
 * copy's deal, EarningRow.campaignId), so the single-row save and every
 * per-earning bulk PATCH carry it — each its own, never one shared value.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/finances",
  useSearchParams: () => new URLSearchParams(),
}));
const toastMock = vi.hoisted(() => ({ success: () => {}, error: () => {}, info: () => {}, warning: () => {} }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toastMock }));

import FinancesPage from "@/app/finances/page";

const row = (id: string, description: string, campaignId: string | null) => ({
  id, description, postedAt: "2026-01-02T12:00:00.000Z", campaignId,
  campaignName: "Deal", videoFilename: "a.mp4", totalViews: 10, basePay: 5, bonus: 0, cpm: 0,
  totalEarned: 5, computedAmount: 5, excluded: false, tier: null, isManualOverride: true,
  overrideSource: "SELF", paymentOverride: 5, scheduledPostId: null, targets: [],
});
let rows: unknown[] = [];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  rows = [];
  fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/api/finances/expenses")) return json({ expenses: [] });
    if (url.startsWith("/api/campaigns")) return json([]);
    if (url.startsWith("/api/finances/post-payment")) return json({ success: true, updatedRows: 1 });
    if (url.startsWith("/api/finances?")) {
      return json({
        summary: { totalEarned: 10, thisMonth: 0, avgPerVideo: 5, totalVideos: 2 },
        earnings: rows,
        contentRows: [],
        campaignEarnings: [],
        campaigns: [{ id: "deal-a", name: "Deal A" }, { id: "deal-b", name: "Deal B" }],
        projection: { granularity: "all", byCampaign: [], buckets: [], totals: { projected: 0, maxPosts: 0 } },
      });
    }
    return json({});
  });
  window.fetch = fetchSpy as unknown as typeof fetch;
});
afterEach(() => vi.restoreAllMocks());

const patchBodies = () =>
  fetchSpy.mock.calls
    .filter(([u]) => String(u).startsWith("/api/finances/post-payment"))
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>);

describe("/finances payment changes carry the row's deal", () => {
  it("single row: the save sends the row's campaignId", async () => {
    rows = [row("uv-1", "Row one", "deal-a")];
    render(<FinancesPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit payment for Row one" }, { timeout: 5000 }));
    fireEvent.click(screen.getByRole("button", { name: /Reset to default/ }));
    await waitFor(() => expect(patchBodies()).toHaveLength(1));
    expect(patchBodies()[0]).toMatchObject({ earningId: "uv-1", campaignId: "deal-a" });
  });

  it("single row on no deal: no campaignId is sent (the field is never null)", async () => {
    rows = [row("uv-1", "Row one", null)];
    render(<FinancesPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit payment for Row one" }, { timeout: 5000 }));
    fireEvent.click(screen.getByRole("button", { name: /Reset to default/ }));
    await waitFor(() => expect(patchBodies()).toHaveLength(1));
    expect("campaignId" in patchBodies()[0]).toBe(false);
  });

  it("bulk: every per-earning PATCH carries ITS OWN row's campaignId", async () => {
    rows = [row("uv-1", "Row one", "deal-a"), row("uv-2", "Row two", "deal-b")];
    render(<FinancesPage />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select payment for Row one" }, { timeout: 5000 }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select payment for Row two" }));
    fireEvent.click(screen.getByRole("button", { name: /Use default pay/ }));
    await waitFor(() => expect(patchBodies()).toHaveLength(2));
    const byEarning = Object.fromEntries(patchBodies().map((b) => [b.earningId, b.campaignId]));
    expect(byEarning).toEqual({ "uv-1": "deal-a", "uv-2": "deal-b" });
  });
});
