// @vitest-environment jsdom
/**
 * PlannerSlideout: a Boosted post under the approval model (spec 2.1, 2.7, 2.8,
 * B8, B13).
 *
 * A HELD Boosted post is already scheduled with Swello; approval only opens the
 * posting gate, and it has a deadline. The slideout:
 *   - says "Waiting for approval · approve by <deadline, ET>";
 *   - never toasts "Locked in" / "Post rescheduled!" for a held, blocked,
 *     refused or unconfirmed save (it says the honest sentence);
 *   - answers a too-late approval with the server's sentence and opens the time
 *     picker, instead of a dead end;
 *   - offers no per-target Retry for a post the posting partner owns.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import { easternDeadlineLabel } from "@/components/posts/SwelloSubmissionStatus";
import { createFakeXHR } from "./helpers/fake-xhr";

const { toastMock } = vi.hoisted(() => ({ toastMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), prefetch: vi.fn() }) }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { id: "user-1", email: "u@example.com" } }, status: "authenticated" }) }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toastMock }));
vi.mock("next/dynamic", () => ({ default: () => { const DynamicStub = () => null; return DynamicStub; } }));
vi.mock("@/components/campaigns/InspirationSection", () => ({ InspirationSection: () => null }));

class FakeEventSource {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close(): void {}
}

const DEADLINE = "2030-06-10T09:45:00.000Z";
const DEADLINE_TEXT = `Waiting for approval · approve by ${easternDeadlineLabel(new Date(DEADLINE))}`;

function slideoutProps(over: Record<string, unknown> = {}) {
  return {
    open: true, onClose: vi.fn(), campaignId: "camp-1", campaignName: "Personal Brand", campaignColor: "#3b82f6",
    campaignAccounts: [], prefillDate: "2030-06-09", onPostCreated: vi.fn(), ...over,
  } as React.ComponentProps<typeof PlannerSlideout>;
}

function target(over: Record<string, unknown> = {}) {
  return {
    id: "t-1", status: "PENDING_APPROVAL", publishedAt: null, viewCount: null, platformPostId: null,
    remoteScheduledFor: "2030-06-10T12:20:00.000Z", providerStatus: "queued",
    connectedAccount: { id: "acc-ig-1", platform: "INSTAGRAM", username: "iggy" }, metrics: null, ...over,
  };
}

/** A held Boosted post at Swello, as GET /api/posts/[id] returns it. */
function heldPost(over: Record<string, unknown> = {}) {
  return {
    id: "post-1", description: "Morning routine w/ the new serum", script: null, hashtags: null,
    status: "PENDING_APPROVAL", rejectionReason: null,
    scheduledAt: "2030-06-10T12:00:00.000Z", createdAt: "2030-06-09T12:00:00.000Z", warmupScheduled: false,
    video: { id: "vid-1", filename: "serum.mp4", sizeBytes: "1048576", mimeType: "video/mp4" }, videoUrl: null,
    campaign: { id: "camp-1", name: "Personal Brand", color: "#3b82f6" },
    creatorRequireApproval: true, approvalReady: true, premiumRail: true, publishTransport: "SWELLO",
    approvalDeadline: DEADLINE, approvalTooLate: false,
    targets: [target()], totalViews: 0, revenue: null, logs: [], ...over,
  };
}

type Answer = { status: number; body: unknown };
const answers: { selfApprove: Answer; patch: Answer; post: Record<string, unknown>; retry: Answer } = {
  selfApprove: { status: 200, body: { ok: true, held: false, swello: "AT_SWELLO" } },
  patch: { status: 200, body: {} },
  post: heldPost(),
  retry: { status: 202, body: { ok: true } },
};
let calls: Array<{ url: string; method: string; body: unknown }> = [];

function stubServer() {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("XMLHttpRequest", createFakeXHR() as unknown as typeof XMLHttpRequest);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown = null;
    if (typeof init?.body === "string") { try { body = JSON.parse(init.body); } catch { body = null; } }
    calls.push({ url, method, body });
    const reply = (a: Answer) => new Response(JSON.stringify(a.body), { status: a.status });
    if (url.includes("/self-approve")) return reply(answers.selfApprove);
    if (url.includes("/retry-target")) return reply(answers.retry);
    if (url.includes("/api/posts/post-1") && method === "PATCH") return reply(answers.patch);
    if (url.includes("/api/posts/post-1")) return reply({ status: 200, body: answers.post });
    return new Response("{}", { status: 404 });
  }));
}

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  calls = [];
  answers.selfApprove = { status: 200, body: { ok: true, held: false, swello: "AT_SWELLO" } };
  answers.patch = { status: 200, body: {} };
  answers.post = heldPost();
  answers.retry = { status: 202, body: { ok: true } };
  stubServer();
});

async function open() {
  render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);
  await screen.findByText("Personal Brand");
}

describe("the held chip and the approval banner", () => {
  it("shows 'Waiting for approval · approve by <deadline ET>' from the server's deadline", async () => {
    await open();
    const banner = await screen.findByTestId("self-held-banner");
    const chip = within(banner).getByTestId("waiting-for-approval-chip");
    expect(chip.textContent).toBe(DEADLINE_TEXT);
    expect(chip.textContent).toMatch(/ET$/);
  });

  it("says it is already scheduled and that approving spends nothing, with no cost on the button", async () => {
    await open();
    const banner = await screen.findByTestId("self-held-banner");
    expect(banner.textContent).toMatch(/already scheduled with the posting partner/i);
    // Spec change 2026-10-21: credits are for editing only, so the approval
    // copy no longer talks about credits at all.
    expect(banner.textContent).not.toMatch(/credit/i);
    expect(screen.getByTestId("self-approve-button").textContent).toBe("Approve");
    expect(screen.queryByTestId("self-approve-cost-label")).toBeNull();
  });

  it("shows Swello's per-platform time on the account row as soon as the post is scheduled", async () => {
    await open();
    await screen.findByTestId("self-held-banner");
    const time = document.querySelector('time[datetime="2030-06-10T12:20:00.000Z"]');
    expect(time).not.toBeNull();
  });

  it("shows Swello's time on each account row as soon as the post is scheduled, once per account", async () => {
    answers.post = heldPost({
      targets: [
        target(),
        target({ id: "t-2", remoteScheduledFor: "2030-06-10T12:41:00.000Z", connectedAccount: { id: "acc-tt-1", platform: "TIKTOK", username: "tt" } }),
      ],
    });
    await open();
    await screen.findByTestId("self-held-banner");
    expect(Array.from(document.querySelectorAll("time")).map((el) => el.getAttribute("datetime"))).toEqual(["2030-06-10T12:20:00.000Z", "2030-06-10T12:41:00.000Z"]);
  });

  it("a brand-held Boosted post (no self-approve button) still carries the chip", async () => {
    answers.post = heldPost({ creatorRequireApproval: false });
    await open();
    expect(await screen.findByTestId("waiting-for-approval-chip")).toHaveTextContent(DEADLINE_TEXT);
    expect(screen.queryByTestId("self-approve-button")).toBeNull();
  });

  it("past the 3h cutoff but still at the partner: too late to approve, coming off, never an 'approve by' in the past", async () => {
    answers.post = heldPost({ approvalDeadline: new Date(Date.now() - 60_000).toISOString(), approvalTooLate: true });
    await open();
    const banner = await screen.findByTestId("self-held-banner");
    expect(within(banner).getByTestId("waiting-for-approval-chip").textContent).toBe("Too late to approve · coming off the schedule");
    expect(banner.textContent).toMatch(/Approval closes 3 hours before this post goes out/);
    expect(banner.textContent).toMatch(/taken off the schedule within minutes/);
    expect(banner.textContent).not.toMatch(/approve by/i);
    expect(screen.queryByTestId("self-approve-button")).toBeNull();
    expect(screen.getByRole("button", { name: "Reschedule" })).toBeInTheDocument();
  });

  it("a post taken off the schedule says so, offers Reschedule, and has no Approve button", async () => {
    answers.post = heldPost({ approvalDeadline: null, approvalTooLate: true });
    await open();
    const banner = await screen.findByTestId("self-held-banner");
    expect(within(banner).getByTestId("waiting-for-approval-chip").textContent).toMatch(/taken off the schedule/i);
    expect(banner.textContent).toMatch(/Pick a new time/i);
    expect(screen.queryByTestId("self-approve-button")).toBeNull();
    expect(screen.getByRole("button", { name: "Reschedule" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Change Time" })).toBeNull();
  });

  it("K17: a held post the deadline took off (every target cancelled) can still be cancelled; a cancelled one cannot", async () => {
    answers.post = heldPost({ approvalDeadline: null, approvalTooLate: true, targets: [target({ status: "CANCELLED" })] });
    await open();
    await screen.findByTestId("self-held-banner");
    expect(screen.getByRole("button", { name: "Cancel post" })).toBeInTheDocument();
  });

  it("K17: a cancelled post at the partner offers no Cancel", async () => {
    answers.post = heldPost({ status: "CANCELLED", approvalDeadline: null, approvalTooLate: false, targets: [target({ status: "CANCELLED" })] });
    await open();
    await screen.findAllByText("iggy", { exact: false });
    expect(screen.queryByRole("button", { name: "Cancel post" })).toBeNull();
  });

  it("a normal (non-Boosted) held post has no chip", async () => {
    answers.post = heldPost({ premiumRail: false, publishTransport: null, approvalDeadline: undefined });
    await open();
    await screen.findByTestId("self-held-banner");
    expect(screen.queryByTestId("waiting-for-approval-chip")).toBeNull();
  });
});

describe("Approve", () => {
  it("a post already at Swello: approved, and told it stays scheduled", async () => {
    await open();
    fireEvent.click(await screen.findByTestId("self-approve-button"));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalled());
    expect(toastMock.success.mock.calls[0][0]).toMatch(/stays scheduled with the posting partner/i);
  });

  it("an approval that sent something Swello has not confirmed is not a success", async () => {
    answers.selfApprove = { status: 200, body: { ok: true, held: false, swello: "BLOCKED", scheduleWarning: "Approved, but it was not sent to the posting partner yet. Add credits." } };
    await open();
    fireEvent.click(await screen.findByTestId("self-approve-button"));
    await waitFor(() => expect(toastMock.warning).toHaveBeenCalledWith(expect.stringContaining("not sent to the posting partner yet")));
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("too late: shows the server's sentence and opens the time picker (no dead end)", async () => {
    answers.selfApprove = {
      status: 409,
      body: { error: "Approval came after the deadline, so this post was taken off the schedule. Pick a new time.", code: "BOOSTED_APPROVAL_TOO_LATE" },
    };
    await open();
    fireEvent.click(await screen.findByTestId("self-approve-button"));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Approval came after the deadline, so this post was taken off the schedule. Pick a new time."));
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(await screen.findByRole("button", { name: "Update" })).toBeInTheDocument();
  });

  it("under 3 hours from the slot: the sentence and the picker, at the earliest time", async () => {
    answers.selfApprove = { status: 400, body: { error: "Boosted posts need at least 3 hours of lead time.", code: "BOOSTED_MIN_LEAD_TIME", earliestAt: "2030-06-10T15:00:00.000Z" } };
    await open();
    fireEvent.click(await screen.findByTestId("self-approve-button"));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Boosted posts need at least 3 hours of lead time."));
    expect(await screen.findByRole("button", { name: "Update" })).toBeInTheDocument();
  });
});

describe("Change Time / Reschedule never toasts 'Post rescheduled!' for what it is not", () => {
  async function submitNewTime() {
    await open();
    fireEvent.click(await screen.findByRole("button", { name: "Change Time" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Update" })); });
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
  }

  it("a held save (the time is saved at Swello, the post stays held) is info, and closes the picker", async () => {
    answers.patch = { status: 200, body: { success: true, rescheduled: true, held: true, swello: "RECEIPT_PENDING" } };
    await submitNewTime();
    await waitFor(() => expect(toastMock.info).toHaveBeenCalled());
    expect(toastMock.info.mock.calls[0][0]).toMatch(/on hold/i);
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Update" })).toBeNull();
  });

  it("a BLOCKED send is a warning that says it was not sent (not 'provider confirmation pending')", async () => {
    answers.patch = { status: 202, body: { success: true, rescheduled: true, held: true, swello: "BLOCKED", scheduleWarning: "Your new time is saved, but it was not sent to the posting partner yet. Add credits." } };
    await submitNewTime();
    await waitFor(() => expect(toastMock.warning).toHaveBeenCalledWith(expect.stringContaining("not sent to the posting partner yet")));
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.info).not.toHaveBeenCalled();
    expect(screen.queryByText(/Last change request was not confirmed/)).toBeNull();
  });

  it("a REFUSED send is an error with the server's sentence, and re-reads the post", async () => {
    answers.patch = { status: 409, body: { error: "The posting partner did not take that time.", code: "SWELLO_REFUSED", held: true, swello: "REFUSED" } };
    await submitNewTime();
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("The posting partner did not take that time."));
    expect(toastMock.success).not.toHaveBeenCalled();
    await waitFor(() => expect(calls.filter((c) => c.method === "GET" && c.url.endsWith("/api/posts/post-1")).length).toBeGreaterThan(1));
  });

  it("a confirmed edit of a post that is NOT held is a plain success", async () => {
    answers.post = heldPost({ status: "SCHEDULED", creatorRequireApproval: false, targets: [target({ status: "SCHEDULED" })] });
    answers.patch = { status: 200, body: { swelloEdit: { status: "RESULTS", results: [{ status: "RECEIPT_CONFIRMED" }] }, held: false, swello: "RESULTS" } };
    await submitNewTime();
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Post rescheduled!"));
  });
});

describe("the Require approval toggle on a post at Swello (spec 2.8)", () => {
  async function flip() {
    answers.post = heldPost({ status: "SCHEDULED", creatorRequireApproval: false, targets: [target({ status: "SCHEDULED" })] });
    await open();
    fireEvent.click(await screen.findByTestId("existing-creator-require-approval-toggle"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
  }

  it("turning it ON holds the post without touching Swello: info 'on hold', not success", async () => {
    answers.patch = { status: 200, body: { id: "post-1", status: "PENDING_APPROVAL", held: true } };
    await flip();
    await waitFor(() => expect(toastMock.info).toHaveBeenCalled());
    expect(toastMock.info.mock.calls[0][0]).toMatch(/on hold/i);
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ creatorRequireApproval: true });
  });

  it("inside the deadline: the server's honest sentence, never the transport-owned 409 copy", async () => {
    const sentence = "This post goes out too soon to hold it for approval now: the posting partner needs approval at least 3 hours before it posts. It stays scheduled.";
    answers.patch = { status: 409, body: { error: sentence, code: "BOOSTED_APPROVAL_TOO_LATE" } };
    await flip();
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(sentence));
    expect(toastMock.error).not.toHaveBeenCalledWith(expect.stringMatching(/managed by its publishing provider/i));
  });

  it("turning it OFF on a held post releases it: success, and says it stays scheduled", async () => {
    answers.patch = { status: 200, body: { id: "post-1", status: "SCHEDULED", held: false, swello: "AT_SWELLO" } };
    answers.post = heldPost();
    await open();
    fireEvent.click(await screen.findByTestId("existing-creator-require-approval-toggle"));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalled());
    expect(toastMock.success.mock.calls[0][0]).toMatch(/stays scheduled with the posting partner/i);
  });
});

describe("B13: no per-target Retry for a post the posting partner owns", () => {
  const failed = (over: Record<string, unknown> = {}) => heldPost({ status: "FAILED", creatorRequireApproval: false, targets: [target({ status: "FAILED", remoteScheduledFor: null })], ...over });

  it.each(["SWELLO", "SWELLO_PENDING"])("hides Retry for a FAILED target when publishTransport is %s, and offers Reschedule", async (publishTransport) => {
    answers.post = failed({ publishTransport });
    await open();
    await screen.findAllByText("iggy", { exact: false });
    expect(screen.queryByTitle("Retry publishing")).toBeNull();
    expect(screen.getByRole("button", { name: "Reschedule" })).toBeInTheDocument();
  });

  it("still offers Retry for a legacy (null transport) FAILED target", async () => {
    answers.post = failed({ publishTransport: null, premiumRail: false });
    await open();
    expect(await screen.findByTitle("Retry publishing")).toBeInTheDocument();
  });
});
