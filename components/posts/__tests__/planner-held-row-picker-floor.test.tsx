// @vitest-environment jsdom
/**
 * #1802 gap: the row's calendar gave the held 4h10m floor only to rows already
 * PENDING_APPROVAL. PATCH also holds a FAILED Boosted row that a new time
 * RE-HOLDS (its creator flag, or a brand gate), and refuses it under 4h10m
 * with 400 BOOSTED_HELD_MIN_LEAD_TIME. The row must refuse the same time
 * itself, before any PATCH, and must not over-hold a row the save leaves free.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PostPlannerTable } from "../PostPlannerTable";

const { toastMock } = vi.hoisted(() => ({ toastMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toastMock }));
vi.mock("@/components/posts/VideoThumbnail", () => ({ VideoThumbnail: () => null }));
vi.mock("@/components/posts/ReferenceVideoCell", () => ({ ReferenceVideoCell: () => null }));

const MIN = 60_000;
const own = { id: "own", name: "Own deal", color: "#3366ff", brandId: null, requireApproval: false, approvalMode: "NONE", dailyVideos: 0 };
const gated = { id: "gated", name: "Brand deal", color: "#ff6633", brandId: "brand-1", requireApproval: true, approvalMode: "ON_SITE", brand: { id: "brand-1", brandName: "Acme", orgType: "BRAND" }, dailyVideos: 0 };

let posts: Record<string, unknown>[] = [];
const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.includes("/api/campaigns")) return { ok: true, json: async () => [own, gated] } as Response;
  if ((init?.method ?? "GET").toUpperCase() === "PATCH") return { ok: true, status: 200, json: async () => ({}) } as Response;
  return { ok: true, json: async () => posts } as Response;
});

beforeEach(() => {
  localStorage.clear(); vi.clearAllMocks();
  global.fetch = fetchMock as unknown as typeof fetch;
});

/** A FAILED Boosted row 3h30m out: clear of the 3h floor, inside the held 4h10m one. */
const failedRow = (over: Record<string, unknown>) => ({
  id: "p-1", status: "FAILED", creativePhase: "FEEDBACK", description: "row", campaignId: "own",
  publishTransport: "SWELLO_PENDING", premiumRail: true, sortOrder: 1000, targets: [],
  scheduledAt: new Date(Date.now() + 210 * MIN).toISOString(), ...over,
});

/** Opens the row's calendar on its Time tab and presses Done on the row's own time. */
async function doneOnRowTime() {
  const user = userEvent.setup();
  const row = await screen.findByTestId("planner-row");
  await user.click(within(row).getByRole("button", { name: /Change date and time/ }));
  await user.click(await screen.findByRole("button", { name: /^Time$/ }));
  await screen.findByRole("button", { name: "Hour up" });
  await user.click(screen.getByRole("button", { name: "Done" }));
}
const patches = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH");

describe("the row picker uses the held floor whenever the save would hold the row", () => {
  it.each([
    ["the creator's own approval flag", { creatorRequireApproval: true }],
    ["a brand gate on its campaign", { campaignId: "gated", creatorRequireApproval: null }],
  ])("a FAILED Boosted row re-held by %s: 3h30m is refused in the picker, no PATCH", async (_label, over) => {
    posts = [failedRow(over)];
    render(<PostPlannerTable onRowClick={vi.fn()} />);
    await doneOnRowTime();
    expect(await screen.findByTestId("datetime-lead-error")).toHaveTextContent("Posts must be scheduled at least 4 hours 10 minutes from now.");
    expect(patches()).toHaveLength(0);
  });

  it("a FAILED Boosted row the save leaves free: 3h30m clears the 3h floor and saves", async () => {
    posts = [failedRow({ creatorRequireApproval: false })];
    render(<PostPlannerTable onRowClick={vi.fn()} />);
    await doneOnRowTime();
    expect(screen.queryByTestId("datetime-lead-error")).toBeNull();
    expect(patches()).toHaveLength(1);
    expect(Object.keys(JSON.parse(String(patches()[0][1]!.body)))).toEqual(["scheduledAt"]);
  });

  it("an approved SCHEDULED row that keeps its creator flag is not re-held by a new time", async () => {
    posts = [failedRow({ status: "SCHEDULED", creatorRequireApproval: true })];
    render(<PostPlannerTable onRowClick={vi.fn()} />);
    await doneOnRowTime();
    expect(screen.queryByTestId("datetime-lead-error")).toBeNull();
    expect(patches()).toHaveLength(1);
  });
});
