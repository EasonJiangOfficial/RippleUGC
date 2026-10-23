// @vitest-environment jsdom
/**
 * B13: the "Waiting for approval · approve by <deadline, ET>" chip must hold
 * its text at every width (320–430px and desktop). jsdom cannot measure, so
 * this pins the STRUCTURE that makes wrapping possible, and the planner row
 * layout that gives the chip the row's width on a phone. The captures in
 * e2e/visual (planner-held-boosted-board at 320/390/desktop) are the visual
 * proof.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";
import { WaitingForApprovalChip, easternDeadlineLabel } from "@/components/posts/SwelloSubmissionStatus";

const { toastMock } = vi.hoisted(() => ({ toastMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toastMock }));
vi.mock("@/components/posts/VideoThumbnail", () => ({ VideoThumbnail: () => null }));
vi.mock("@/components/posts/ReferenceVideoCell", () => ({ ReferenceVideoCell: () => null }));

const AT = new Date("2026-10-18T18:58:00.000Z"); // Oct 18, 2:58 PM ET

const nowrapRuns = (el: HTMLElement) => [...el.querySelectorAll(".whitespace-nowrap")].map(node => node.textContent);

describe("WaitingForApprovalChip wraps inside itself", () => {
  it("reads the same sentence as before", () => {
    render(<WaitingForApprovalChip held={{ kind: "deadline", at: AT }} />);
    expect(screen.getByTestId("waiting-for-approval-chip").textContent).toBe(`Waiting for approval · approve by ${easternDeadlineLabel(AT)}`);
  });

  it("never holds the whole lead or the whole tail on one unbreakable run", () => {
    render(<WaitingForApprovalChip held={{ kind: "deadline", at: AT }} />);
    const runs = nowrapRuns(screen.getByTestId("waiting-for-approval-chip"));
    expect(runs).toEqual(["Waiting for", "approval ·", "approve by", "Oct 18,", expect.stringMatching(/^2:58\sPM ET$/)]);
  });

  it("moves the tail down whole before splitting it (an inline-block no wider than the chip)", () => {
    render(<WaitingForApprovalChip held={{ kind: "deadline", at: AT }} />);
    const tail = screen.getByTestId("waiting-for-approval-chip").querySelector(".inline-block");
    expect(tail?.className).toContain("max-w-full");
    expect(tail?.textContent).toBe(`approve by ${easternDeadlineLabel(AT)}`);
  });

  it("the too-late chip can wrap too", () => {
    render(<WaitingForApprovalChip held={{ kind: "too-late" }} />);
    const chip = screen.getByTestId("waiting-for-approval-chip");
    expect(chip.textContent).toBe("Taken off the schedule · not approved in time");
    expect(nowrapRuns(chip)).toEqual(["Taken off the", "schedule ·", "not approved", "in time"]);
  });

  it("the chip itself is capped to its column", () => {
    render(<WaitingForApprovalChip held={{ kind: "deadline", at: AT }} />);
    expect(screen.getByTestId("waiting-for-approval-chip").className).toContain("max-w-full");
  });
});

// ─── The planner row: the served deadline, and room for the chip ───────────
const CAMPAIGNS = [{ id: "camp-1", name: "Main Program", color: "#3366ff", brandId: null, brand: null, dailyVideos: 0, driveWatchFolder: null }];
const SCHEDULED_AT = new Date(Date.now() + 2 * 24 * 3_600_000).toISOString();
function post(over: Record<string, unknown> = {}) {
  return {
    id: "p-1", status: "PENDING_APPROVAL", creativePhase: "FILMING", description: "Serum routine", scheduledAt: SCHEDULED_AT,
    campaignId: "camp-1", premiumRail: true, publishTransport: "SWELLO_PENDING",
    video: { id: "v-1", filename: "a.mp4", thumbnailUrl: null },
    targets: [{ status: "PENDING_APPROVAL", viewCount: null, connectedAccount: { platform: "TIKTOK", username: "tt" }, remoteScheduledFor: null, providerStatus: null }],
    referenceVideoType: null, referenceVideoId: null, referenceVideoSnapshot: null, sortOrder: 1000, filledFromDriveAt: null, ...over,
  };
}
let posts: Record<string, unknown>[] = [];
beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/campaigns")) return new Response(JSON.stringify(CAMPAIGNS));
    if (url.includes("/api/posts")) return new Response(JSON.stringify(posts));
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
});
async function rows() {
  render(<PostPlannerTable onRowClick={vi.fn()} />);
  await waitFor(() => expect(screen.getAllByTestId("planner-row").length).toBeGreaterThan(0));
  return screen.getAllByTestId("planner-row");
}

describe("the planner row of a held Boosted post", () => {
  it("shows the deadline the LIST served, not one it works out itself", async () => {
    const served = new Date(Date.parse(SCHEDULED_AT) - 9 * 3_600_000);
    posts = [post({ approvalDeadline: served.toISOString(), approvalTooLate: false })];
    await rows();
    expect((await screen.findByTestId("row-waiting-for-approval-chip")).textContent).toBe(`Waiting for approval · approve by ${easternDeadlineLabel(served)}`);
  });

  it("says too late when the list says so: still at the partner, it is coming off", async () => {
    posts = [post({ approvalDeadline: new Date().toISOString(), approvalTooLate: true })];
    await rows();
    expect((await screen.findByTestId("row-waiting-for-approval-chip")).textContent).toBe("Too late to approve · coming off the schedule");
  });

  it("says taken off the schedule once nothing is left at the partner", async () => {
    posts = [post({ approvalDeadline: null, approvalTooLate: true })];
    await rows();
    expect((await screen.findByTestId("row-waiting-for-approval-chip")).textContent).toBe("Taken off the schedule · not approved in time");
  });

  it("gives the chip the row's width on a phone and moves the date to its own line", async () => {
    posts = [post(), post({ id: "p-2", status: "SCHEDULED", publishTransport: null, premiumRail: false, description: "Plain" })];
    const [held, plain] = await rows();
    const heldTags = within(held).getByTestId("row-waiting-for-approval-chip").parentElement!;
    expect(heldTags.className).toMatch(/(^|\s)col-span-2(\s|$)/);
    expect(heldTags.className).toContain("sm:col-span-1");
    const heldDate = within(held).getByTestId("planner-date-cell");
    expect(heldDate.className).toMatch(/(^|\s)row-start-3(\s|$)/);
    expect(heldDate.className).toContain("sm:col-start-4");
    expect(heldDate.className).toContain("sm:row-start-auto");
    // An ordinary row keeps its date beside the tags.
    const plainDate = within(plain).getByTestId("planner-date-cell");
    expect(plainDate.className).not.toMatch(/row-start-3/);
    expect(plainDate.className).toContain("col-start-3");
  });
});
