// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { PostPlannerTable } from "../PostPlannerTable";

vi.mock("@/lib/toast-context", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }) }));
vi.mock("@/components/posts/VideoThumbnail", () => ({ VideoThumbnail: () => null }));
vi.mock("@/components/posts/ReferenceVideoCell", () => ({ ReferenceVideoCell: () => null }));

const requested = "2026-09-13T00:10:00Z";
const instagramTime = "2026-09-12T23:47:00Z";
const tiktokTime = "2026-09-13T00:29:00Z";
const target = (platform: string, time: string | null) => ({
  viewCount: null, connectedAccount: { platform, username: `${platform.toLowerCase()}_creator` },
  remoteScheduledFor: time, providerStatus: "queued", providerPostedAt: "2026-09-13T00:31:00Z",
});

beforeEach(() => { localStorage.clear(); vi.clearAllMocks(); });
async function mount(targets: ReturnType<typeof target>[]) {
  const onRowClick = vi.fn();
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => ({
    ok: true,
    json: async () => String(input).includes("/api/campaigns")
      ? [{ id: "campaign", name: "Campaign", color: "#3366ff", brandId: null }]
      : [{ id: "post", status: "SCHEDULED", creativePhase: "FILMING", description: "Scheduled video", scheduledAt: requested, campaignId: "campaign", targets, sortOrder: 1000 }],
  })));
  render(<PostPlannerTable onRowClick={onRowClick} />);
  const row = await screen.findByTestId("planner-row");
  return { cell: within(row).getByTestId("planner-date-cell"), onRowClick };
}

describe("provider-returned scheduling in the planner row", () => {
  it("shows each returned account time, keeping requested and published instants separate", async () => {
    const { cell, onRowClick } = await mount([target("INSTAGRAM", instagramTime), target("TIKTOK", tiktokTime)]);
    expect(within(cell).getByText("Swello scheduled")).toBeInTheDocument();
    expect(within(cell).getByText(/Requested/)).toBeInTheDocument();
    expect(Array.from(cell.querySelectorAll("time")).map(el => el.dateTime)).toEqual([instagramTime, tiktokTime]);
    const format = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
    expect(Array.from(cell.querySelectorAll("time")).map(el => el.textContent)).toEqual([instagramTime, tiktokTime].map(time => format.format(new Date(time))));
    expect(cell.textContent).toContain("INSTAGRAM");
    expect(cell.textContent).toContain("TIKTOK");
    fireEvent.click(within(cell).getByText("Swello scheduled"));
    expect(onRowClick).not.toHaveBeenCalled();
  });
  it.each([{ targets: [] }, { targets: [target("INSTAGRAM", null)] }, { targets: [target("INSTAGRAM", "invalid")] }])("keeps native or missing-provider rows unchanged (%j)", async ({ targets }) => {
    const { cell } = await mount(targets);
    expect(within(cell).queryByText("Swello scheduled")).toBeNull();
    expect(cell.textContent).not.toContain("Requested");
    expect(cell.querySelectorAll("time")).toHaveLength(0);
  });
  it("labels a partial response without inventing other account times", async () => {
    const { cell } = await mount([target("INSTAGRAM", instagramTime), target("TIKTOK", null)]);
    expect(within(cell).getByText("Other account times not returned")).toBeInTheDocument();
    expect(cell.querySelectorAll("time")).toHaveLength(1);
  });
  it("labels Instagram and Facebook as one shared returned time", async () => {
    const { cell } = await mount([{ ...target("INSTAGRAM", instagramTime), igFacebookCrosspost: true } as ReturnType<typeof target>]);
    expect(within(cell).getByText(/INSTAGRAM \+ FACEBOOK/)).toBeInTheDocument();
    expect(cell.querySelectorAll("time")).toHaveLength(1);
    expect(cell.querySelector("time")?.dateTime).toBe(instagramTime);
  });
});
