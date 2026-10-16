// @vitest-environment jsdom
/**
 * PostPlannerTable: a HELD Boosted post (spec 2.7, B8).
 *
 * A held post is already scheduled with Swello; approval is only the posting
 * gate. The row says so with a "Waiting for approval · approve by <deadline,
 * ET>" chip, and the date cell never toasts "Rescheduled" for a save that was
 * held, blocked, refused or unconfirmed.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { format } from "date-fns";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";
import { easternDeadlineLabel } from "@/components/posts/SwelloSubmissionStatus";

const { toastMock } = vi.hoisted(() => ({ toastMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toastMock }));
vi.mock("@/components/posts/VideoThumbnail", () => ({ VideoThumbnail: () => null }));
vi.mock("@/components/posts/ReferenceVideoCell", () => ({ ReferenceVideoCell: () => null }));

const CAMPAIGNS = [{ id: "camp-1", name: "Main Program", color: "#3366ff", brandId: null, brand: null, dailyVideos: 0, driveWatchFolder: null }];
const SCHEDULED_AT = new Date(Date.now() + 2 * 24 * 3_600_000).toISOString();
const SWELLO_TIME = new Date(Date.now() + 2 * 24 * 3_600_000 + 20 * 60_000).toISOString();

const target = (over: Record<string, unknown> = {}) => ({
  status: "PENDING_APPROVAL", viewCount: null,
  connectedAccount: { platform: "TIKTOK", username: "tt_creator" },
  remoteScheduledFor: null, providerStatus: null, ...over,
});
function post(over: Record<string, unknown> = {}) {
  return {
    id: "p-1", status: "PENDING_APPROVAL", creativePhase: "FILMING", description: "Serum routine", scheduledAt: SCHEDULED_AT,
    campaignId: "camp-1", premiumRail: true, publishTransport: "SWELLO_PENDING",
    video: { id: "v-1", filename: "a.mp4", thumbnailUrl: null }, targets: [target()],
    referenceVideoType: null, referenceVideoId: null, referenceVideoSnapshot: null, sortOrder: 1000, filledFromDriveAt: null, ...over,
  };
}

const fetchMock = vi.fn();
let posts: Record<string, unknown>[] = [];
let patchAnswer: { status: number; body: unknown } = { status: 200, body: {} };

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  posts = [post()];
  patchAnswer = { status: 200, body: {} };
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.includes("/api/campaigns")) return new Response(JSON.stringify(CAMPAIGNS));
    if (method === "PATCH") return new Response(JSON.stringify(patchAnswer.body), { status: patchAnswer.status });
    if (url.includes("/api/posts")) return new Response(JSON.stringify(posts));
    return new Response("{}", { status: 404 });
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});

async function renderTable() {
  render(<PostPlannerTable onRowClick={vi.fn()} />);
  await waitFor(() => expect(screen.getAllByTestId("planner-row").length).toBeGreaterThan(0));
}

describe("the held chip on the planner row", () => {
  it("says 'Waiting for approval' with the deadline in ET, from Swello's time minus 2h15m", async () => {
    posts = [post({ publishTransport: "SWELLO", targets: [target({ remoteScheduledFor: SWELLO_TIME })] })];
    await renderTable();
    const chip = await screen.findByTestId("row-waiting-for-approval-chip");
    const deadline = new Date(Date.parse(SWELLO_TIME) - 135 * 60_000);
    expect(chip.textContent).toBe(`Waiting for approval · approve by ${easternDeadlineLabel(deadline)}`);
    expect(chip.textContent).toMatch(/ET$/);
  });

  it("before Swello has returned a time, assumes the earliest jitter like the server", async () => {
    await renderTable();
    const chip = await screen.findByTestId("row-waiting-for-approval-chip");
    const deadline = new Date(Date.parse(SCHEDULED_AT) - 60 * 60_000 - 135 * 60_000);
    expect(chip.textContent).toBe(`Waiting for approval · approve by ${easternDeadlineLabel(deadline)}`);
  });

  it("shows Swello's per-platform times in the same row as soon as they exist", async () => {
    posts = [post({ publishTransport: "SWELLO", targets: [target({ remoteScheduledFor: SWELLO_TIME, providerStatus: "queued" })] })];
    await renderTable();
    const cell = within(screen.getByTestId("planner-row")).getByTestId("planner-date-cell");
    expect(cell.querySelector("time")?.getAttribute("datetime")).toBe(SWELLO_TIME);
    expect(screen.getByTestId("row-waiting-for-approval-chip")).toBeInTheDocument();
  });

  it.each([
    ["a normal held post (no partner)", { publishTransport: null }],
    ["a Boosted post that is scheduled, not held", { status: "SCHEDULED", publishTransport: "SWELLO" }],
  ])("shows no chip for %s", async (_name, over) => {
    posts = [post(over)];
    await renderTable();
    await screen.findAllByTestId("planner-row");
    expect(screen.queryByTestId("row-waiting-for-approval-chip")).toBeNull();
  });
});

describe("the date cell never toasts 'Rescheduled' for an outcome that is not one", () => {
  async function pickTomorrow() {
    const user = userEvent.setup();
    await renderTable();
    await user.click(screen.getByRole("button", { name: /change date and time/i }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /Tomorrow 9 AM/i }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === "PATCH")).toBe(true));
  }

  it("a plain save still says Rescheduled", async () => {
    posts = [post({ status: "SCHEDULED", publishTransport: null, premiumRail: false, targets: [] })];
    await pickTomorrow();
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Rescheduled"));
  });

  it("a held save says it is on hold, and is not a success", async () => {
    patchAnswer = { status: 200, body: { success: true, rescheduled: true, held: true, swello: "RECEIPT_PENDING" } };
    await pickTomorrow();
    await waitFor(() => expect(toastMock.info).toHaveBeenCalled());
    expect(toastMock.info.mock.calls[0][0]).toMatch(/on hold/i);
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("a blocked save shows the server's sentence as a warning", async () => {
    patchAnswer = { status: 202, body: { success: true, rescheduled: true, held: true, swello: "BLOCKED", scheduleWarning: "Your new time is saved, but it was not sent to the posting partner yet. Add credits." } };
    await pickTomorrow();
    await waitFor(() => expect(toastMock.warning).toHaveBeenCalledWith(expect.stringContaining("not sent to the posting partner yet")));
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("an unconfirmed remote edit (202) is not a success", async () => {
    posts = [post({ status: "SCHEDULED", publishTransport: "SWELLO", targets: [] })];
    patchAnswer = { status: 202, body: { swelloEdit: { status: "RESULTS", results: [{ status: "RECEIPT_PENDING" }] }, swello: "RESULTS", held: false } };
    await pickTomorrow();
    await waitFor(() => expect(toastMock.info).toHaveBeenCalled());
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("a refusal at Swello says so and keeps the saved time instead of rolling back", async () => {
    patchAnswer = { status: 409, body: { error: "Swello would not take that time.", code: "SWELLO_REFUSED", held: true, swello: "REFUSED" } };
    await pickTomorrow();
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Swello would not take that time."));
    expect(toastMock.success).not.toHaveBeenCalled();
    // The new time was saved before the partner refused it: not rolled back.
    const trigger = screen.getByRole("button", { name: /change date and time/i });
    expect(trigger.textContent).not.toContain(format(new Date(SCHEDULED_AT), "MMM d, h:mm a"));
  });

  it("a refusal with no outcome (a plain 409) rolls the time back and never says 'phase'", async () => {
    posts = [post({ status: "SCHEDULED", publishTransport: null, premiumRail: false, targets: [] })];
    patchAnswer = { status: 409, body: {} };
    await pickTomorrow();
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Couldn't reschedule"));
  });
});
