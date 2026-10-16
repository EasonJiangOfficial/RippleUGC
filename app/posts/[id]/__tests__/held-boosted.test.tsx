// @vitest-environment jsdom
/**
 * /posts/[id]: a HELD Boosted post (spec 2.7, B8, B13).
 *
 * It is already scheduled with Swello; approval only opens the posting gate.
 * The page says so with the deadline chip, reschedules without ever toasting
 * success for a held, blocked or refused save, and offers no per-target Retry
 * for a post the posting partner owns.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { easternDeadlineLabel } from "@/components/posts/SwelloSubmissionStatus";

const hooks = vi.hoisted(() => ({
  router: { push: vi.fn(), back: vi.fn() },
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));
vi.mock("next/navigation", () => ({ useParams: () => ({ id: "post-1" }), useRouter: () => hooks.router }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => hooks.toast }));
vi.mock("@/components/ImpersonationBanner", () => ({ useImpersonation: () => ({ readOnly: false }) }));
vi.mock("@/components/posts/PostCommentThread", () => ({ PostCommentThread: () => null }));
vi.mock("@/components/posts/PostTranscriptCard", () => ({ PostTranscriptCard: () => null }));
vi.mock("@/components/posts/SendClipsToEditorButton", () => ({ SendClipsToEditorButton: () => null }));
vi.mock("@/components/editing/AssignedEditorContact", () => ({ PostEditorContact: () => null }));
vi.mock("@/components/posts/EditorDeliveryCard", () => ({ EditorDeliveryCard: () => null }));
vi.mock("@/components/posts/ViewsOverTimeChart", () => ({ ViewsOverTimeChart: () => null }));

import PostDetailPage from "@/app/posts/[id]/page";

const DEADLINE = "2077-09-12T09:45:00.000Z";

function post(over: Record<string, unknown> = {}) {
  return {
    id: "post-1", status: "PENDING_APPROVAL", publishTransport: "SWELLO", premiumRail: true, description: "A new product walkthrough",
    scheduledAt: "2077-09-12T16:30:00Z", createdAt: "2026-09-08T12:00:00Z", video: null, logs: [], engagementSessions: [], campaign: null,
    approvalDeadline: DEADLINE, approvalTooLate: false,
    targets: [{ id: "t-1", status: "PENDING_APPROVAL", submissionStatus: "PENDING_CONFIRMATION", connectedAccount: { id: "a", platform: "INSTAGRAM", username: "sample_creator" }, remoteScheduledFor: "2077-09-12T16:20:00Z" }],
    ...over,
  };
}

let current: Record<string, unknown> = post();
let patch: { status: number; body: unknown } = { status: 200, body: {} };

beforeEach(() => {
  vi.clearAllMocks();
  current = post();
  patch = { status: 200, body: {} };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "PATCH") return new Response(JSON.stringify(patch.body), { status: patch.status });
    return Response.json(url.endsWith("/view-history") ? { series: [] } : current);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("the held chip", () => {
  it("shows 'Waiting for approval · approve by <deadline ET>' next to the status", async () => {
    render(<PostDetailPage />);
    const chip = await screen.findByTestId("waiting-for-approval-chip");
    expect(chip.textContent).toBe(`Waiting for approval · approve by ${easternDeadlineLabel(new Date(DEADLINE))}`);
  });

  it("a post taken off the schedule says so and offers Reschedule", async () => {
    current = post({ approvalDeadline: null, approvalTooLate: true, targets: [] });
    render(<PostDetailPage />);
    expect((await screen.findByTestId("waiting-for-approval-chip")).textContent).toMatch(/taken off the schedule/i);
    expect(screen.getByRole("button", { name: "Reschedule" })).toBeInTheDocument();
  });

  it("a Boosted post that is merely scheduled has no chip", async () => {
    current = post({ status: "SCHEDULED", approvalDeadline: undefined });
    render(<PostDetailPage />);
    await screen.findByRole("button", { name: "Change Time" });
    expect(screen.queryByTestId("waiting-for-approval-chip")).toBeNull();
  });
});

describe("Change Time on a held post", () => {
  async function submitNewTime() {
    render(<PostDetailPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Change Time" }));
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    await waitFor(() => expect((fetch as ReturnType<typeof vi.fn>).mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(true));
  }

  it("is offered on a held post (it stays held through a new time)", async () => {
    render(<PostDetailPage />);
    expect(await screen.findByRole("button", { name: "Change Time" })).toBeInTheDocument();
  });

  it("a held save is info, never 'rescheduled successfully'", async () => {
    patch = { status: 200, body: { success: true, rescheduled: true, held: true, swello: "RECEIPT_PENDING" } };
    await submitNewTime();
    await waitFor(() => expect(hooks.toast.info).toHaveBeenCalled());
    expect(hooks.toast.info.mock.calls[0][0]).toMatch(/on hold/i);
    expect(hooks.toast.success).not.toHaveBeenCalled();
  });

  it("a BLOCKED send shows the server's sentence, not 'confirmation pending'", async () => {
    patch = { status: 202, body: { success: true, rescheduled: true, held: true, swello: "BLOCKED", scheduleWarning: "Your new time is saved, but it was not sent to the posting partner yet." } };
    await submitNewTime();
    await waitFor(() => expect(hooks.toast.warning).toHaveBeenCalledWith("Your new time is saved, but it was not sent to the posting partner yet."));
    expect(hooks.toast.success).not.toHaveBeenCalled();
  });

  it("a REFUSED send is an error with the server's sentence", async () => {
    patch = { status: 409, body: { error: "The posting partner did not take that time.", code: "SWELLO_REFUSED", held: true, swello: "REFUSED" } };
    await submitNewTime();
    await waitFor(() => expect(hooks.toast.error).toHaveBeenCalledWith("The posting partner did not take that time."));
    expect(hooks.toast.success).not.toHaveBeenCalled();
  });

  it("an ordinary reschedule is still a success", async () => {
    current = post({ status: "SCHEDULED", publishTransport: null, premiumRail: false, approvalDeadline: undefined, targets: [] });
    patch = { status: 200, body: { id: "post-1" } };
    await submitNewTime();
    await waitFor(() => expect(hooks.toast.success).toHaveBeenCalledWith("Post rescheduled successfully!"));
  });
});

describe("B13: Retry", () => {
  const failed = (over: Record<string, unknown>) => post({
    status: "FAILED", approvalDeadline: undefined,
    targets: [{ id: "t-1", status: "FAILED", connectedAccount: { id: "a", platform: "INSTAGRAM", username: "sample_creator" }, remoteScheduledFor: null }],
    ...over,
  });

  it.each(["SWELLO", "SWELLO_PENDING"])("no per-target Retry when publishTransport is %s", async (publishTransport) => {
    current = failed({ publishTransport });
    render(<PostDetailPage />);
    await screen.findByRole("button", { name: "Reschedule" });
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("a legacy FAILED target still offers Retry", async () => {
    current = failed({ publishTransport: null, premiumRail: false });
    render(<PostDetailPage />);
    expect(await screen.findByRole("button", { name: "Retry" })).toBeInTheDocument();
  });
});
