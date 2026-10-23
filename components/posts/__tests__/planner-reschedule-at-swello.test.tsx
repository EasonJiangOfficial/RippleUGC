// @vitest-environment jsdom
/**
 * Owner, 2026-10-17, on a Boosted row at Swello: "for these why am I not able
 * to change these posting times anymore". Since #1686 the row dropped its
 * change-time control once Swello returned per-platform times. It keeps it now,
 * beside the chips, exactly where the server would accept the edit.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { format } from "date-fns";
import { PostPlannerTable } from "../PostPlannerTable";

const { toastMock } = vi.hoisted(() => ({ toastMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toastMock }));
vi.mock("@/components/posts/VideoThumbnail", () => ({ VideoThumbnail: () => null }));
vi.mock("@/components/posts/ReferenceVideoCell", () => ({ ReferenceVideoCell: () => null }));

const HOUR = 3_600_000;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();
const target = (platform: string, time: string, over: Record<string, unknown> = {}) => ({
  status: "SCHEDULED", viewCount: null, connectedAccount: { platform, username: `${platform.toLowerCase()}_creator` },
  remoteScheduledFor: time, providerStatus: "queued", providerPermalink: null, ...over,
});
const post = (over: Record<string, unknown>) => ({
  id: "p-1", status: "SCHEDULED", creativePhase: "FEEDBACK", description: "2099 format", campaignId: "campaign",
  publishTransport: "SWELLO", premiumRail: true, sortOrder: 1000, targets: [], ...over,
});

let posts: Record<string, unknown>[] = [];
let patchAnswer: { status: number; body: unknown } = { status: 200, body: {} };
const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.includes("/api/campaigns")) return { ok: true, json: async () => [{ id: "campaign", name: "Higgsfield", color: "#3366ff", brandId: null, dailyVideos: 0 }] } as Response;
  if ((init?.method ?? "GET").toUpperCase() === "PATCH") return { ok: patchAnswer.status < 400, status: patchAnswer.status, json: async () => patchAnswer.body, text: async () => JSON.stringify(patchAnswer.body) } as Response;
  return { ok: true, json: async () => posts } as Response;
});

beforeEach(() => {
  localStorage.clear(); vi.clearAllMocks(); patchAnswer = { status: 200, body: {} };
  global.fetch = fetchMock as unknown as typeof fetch;
});

async function mount() {
  render(<PostPlannerTable onRowClick={vi.fn()} />);
  return screen.findByTestId("planner-row");
}
const picker = (row: HTMLElement) => within(row).queryByRole("button", { name: /Change date and time/ });

describe("a Boosted row at Swello keeps its change-time control while Swello still takes edits", () => {
  it("at Swello, outside the lock: the picker (labelled Requested) AND the per-platform chips", async () => {
    const requested = at(26 * HOUR);
    posts = [post({ scheduledAt: requested, targets: [target("INSTAGRAM", at(26 * HOUR + 2 * 60_000)), target("TIKTOK", at(26 * HOUR + 47 * 60_000))] })];
    const row = await mount();
    const trigger = picker(row)!;
    expect(trigger).toBeInTheDocument();
    expect(trigger.getAttribute("aria-label")).toBe(`Change date and time, currently ${format(new Date(requested), "MMM d, h:mm a")}`);
    const cell = within(row).getByTestId("planner-requested-time-cell");
    expect(cell).toContainElement(trigger);
    expect(within(cell).getByText("Requested")).toBeInTheDocument();
    expect(within(row).getByTestId("planner-date-cell").querySelectorAll("time")).toHaveLength(2);
  });

  it("inside Swello's 2h lock: the chips, and no picker", async () => {
    posts = [post({ scheduledAt: at(100 * 60_000), targets: [target("INSTAGRAM", at(94 * 60_000)), target("TIKTOK", at(3 * HOUR))] })];
    const row = await mount();
    expect(picker(row)).toBeNull();
    expect(within(row).queryByTestId("planner-requested-time-cell")).toBeNull();
    expect(within(row).getByTestId("planner-date-cell").querySelectorAll("time")).toHaveLength(2);
  });

  it("an account Swello has not confirmed yet: the chips, and no picker (the server answers 409)", async () => {
    posts = [post({ scheduledAt: at(26 * HOUR), targets: [target("INSTAGRAM", at(26 * HOUR + 2 * 60_000)), target("TIKTOK", null as unknown as string, { providerStatus: null })] })];
    const row = await mount();
    expect(picker(row)).toBeNull();
    expect(within(row).getByText("Other account times not returned")).toBeInTheDocument();
  });

  it("published: the chips with View post links, and no picker", async () => {
    posts = [post({ status: "PUBLISHED", creativePhase: "POSTED", scheduledAt: at(-20 * HOUR), targets: [
      target("INSTAGRAM", at(-20 * HOUR), { status: "PUBLISHED", providerStatus: "posted", providerPermalink: "https://www.instagram.com/p/x" }),
      target("TIKTOK", at(-20 * HOUR), { status: "PUBLISHED", providerStatus: "posted", providerPermalink: "https://www.tiktok.com/@x/video/1" }),
    ] })];
    render(<PostPlannerTable onRowClick={vi.fn()} />);
    await userEvent.setup().click(await screen.findByRole("button", { name: /Posted\b/i }));
    const row = await screen.findByTestId("planner-row");
    expect(picker(row)).toBeNull();
    expect(within(row).getAllByRole("link", { name: "View post" })).toHaveLength(2);
  });

  it("a native row is unchanged: the picker in the DATE cell, no Requested cell", async () => {
    posts = [post({ publishTransport: null, premiumRail: false, scheduledAt: at(26 * HOUR), targets: [{ status: "SCHEDULED", viewCount: null, connectedAccount: { platform: "TIKTOK", username: "t" } }] })];
    const row = await mount();
    expect(within(row).getByTestId("planner-date-cell")).toContainElement(picker(row));
    expect(within(row).queryByTestId("planner-requested-time-cell")).toBeNull();
    expect(within(row).queryByText("Requested")).toBeNull();
  });

  it("a change from the row sends the same PATCH and shows the honest notice", async () => {
    posts = [post({ scheduledAt: at(26 * HOUR), targets: [target("INSTAGRAM", at(26 * HOUR + 2 * 60_000))] })];
    patchAnswer = { status: 202, body: { swelloEdit: { status: "RESULTS", results: [{ operationId: "op", status: "ATTEMPTING" }] }, held: false, swello: "RESULTS" } };
    const user = userEvent.setup();
    const row = await mount();
    await user.click(picker(row)!);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /Tomorrow 9 AM/i }));
    await waitFor(() => expect(toastMock.info).toHaveBeenCalledWith("Change requested. The posting partner has not confirmed it yet. Check the post before changing it again."));
    const patch = fetchMock.mock.calls.find(([, init]) => init?.method === "PATCH")!;
    expect(String(patch[0])).toBe("/api/posts/p-1");
    expect(Object.keys(JSON.parse(String(patch[1]!.body)))).toEqual(["scheduledAt"]);
    expect(toastMock.success).not.toHaveBeenCalled();
  });
});
