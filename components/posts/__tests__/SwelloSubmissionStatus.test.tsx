// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SwelloSubmissionStatus, swelloSubmissionLabel } from "../SwelloSubmissionStatus";
import type { SwelloSubmissionState } from "@/lib/swello/target-schedule";
const hooks = vi.hoisted(() => ({ router: { push: vi.fn(), back: vi.fn() }, toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
vi.mock("next/navigation", () => ({ useParams: () => ({ id: "synthetic-post" }), useRouter: () => hooks.router }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => hooks.toast }));
vi.mock("@/components/ImpersonationBanner", () => ({ useImpersonation: () => ({ readOnly: false }) }));
vi.mock("@/components/posts/PostCommentThread", () => ({ PostCommentThread: () => null }));
vi.mock("@/components/posts/PostTranscriptCard", () => ({ PostTranscriptCard: () => null }));
vi.mock("@/components/posts/SendClipsToEditorButton", () => ({ SendClipsToEditorButton: () => null }));
vi.mock("@/components/editing/AssignedEditorContact", () => ({ PostEditorContact: () => null }));
vi.mock("@/components/posts/EditorDeliveryCard", () => ({ EditorDeliveryCard: () => null }));
vi.mock("@/components/posts/ViewsOverTimeChart", () => ({ ViewsOverTimeChart: () => null }));
import PostDetailPage from "@/app/posts/[id]/page";
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it("requires acknowledgment, sends once, and never retries an uncertain result", async () => {
  const confirm = vi.fn(async () => "UNKNOWN" as const);
  render(<SwelloSubmissionStatus onConfirm={confirm} targets={[{ submissionStatus: "CONFIRMATION_REQUIRED", confirmationWarningCodes: ["duplicate_video"], confirmationAction: { operationId: "operation", expectedVersion: 2 } }]} />);
  expect(screen.getByRole("button", { name: "Confirm and schedule" })).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Confirm and schedule" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("not confirmed"));
  expect(confirm).toHaveBeenCalledExactlyOnceWith({ operationId: "operation", expectedVersion: 2 });
  expect(screen.queryByRole("button", { name: "Confirm and schedule" })).toBeNull();
});
it("deduplicates pending clicks and resets acknowledgment on a new version", async () => {
  let finish!: (value: string) => void;
  const confirm = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
  const target = { submissionStatus: "CONFIRMATION_REQUIRED" as const, confirmationWarningCodes: ["duplicate_video"], confirmationAction: { operationId: "op", expectedVersion: 2 } };
  const view = render(<SwelloSubmissionStatus targets={[target]} onConfirm={confirm} />);
  fireEvent.click(screen.getByRole("checkbox")); fireEvent.click(screen.getByRole("button")); fireEvent.click(screen.getByRole("button"));
  expect(confirm).toHaveBeenCalledOnce(); expect(screen.getByRole("button")).toBeDisabled();
  finish("UNKNOWN"); await waitFor(() => expect(screen.getByRole("status")).toBeInTheDocument());
  view.rerender(<SwelloSubmissionStatus targets={[{ ...target, confirmationAction: { operationId: "op", expectedVersion: 3 } }]} onConfirm={confirm} />);
  expect(screen.getByRole("checkbox")).not.toBeChecked(); expect(screen.getByRole("button")).toBeDisabled();
});
it.each(["UNKNOWN", "inflight"])("retains %s consumed state across sibling removal and temporary descriptor loss", async outcome => {
  let finish!: (value: string) => void;
  const confirm = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
  const target = { label: "Current", submissionStatus: "CONFIRMATION_REQUIRED" as const, confirmationWarningCodes: ["duplicate_video"], confirmationAction: { operationId: "op", expectedVersion: 2 } };
  const sibling = { label: "Sibling", submissionStatus: "ACCEPTED" as const };
  const view = render(<SwelloSubmissionStatus targets={[sibling, target]} onConfirm={confirm} />);
  fireEvent.click(screen.getByRole("checkbox")); fireEvent.click(screen.getByRole("button"));
  if (outcome === "UNKNOWN") { finish("UNKNOWN"); await waitFor(() => expect(screen.getByRole("status")).toBeInTheDocument()); }
  view.rerender(<SwelloSubmissionStatus targets={[{ ...target, confirmationAction: null }]} onConfirm={confirm} />);
  view.rerender(<SwelloSubmissionStatus targets={[target, sibling]} onConfirm={confirm} />);
  expect(screen.queryByRole("button", { name: "Confirm and schedule" })).toBeNull();
  expect(confirm).toHaveBeenCalledOnce();
  if (outcome === "inflight") { expect(screen.getByRole("button")).toBeDisabled(); finish("UNKNOWN"); await waitFor(() => expect(screen.getByRole("status")).toBeInTheDocument()); }
});
it("actual post page sends only the acknowledgment and refreshes without resending", async () => {
  const post = { id: "synthetic-post", status: "SCHEDULED", publishTransport: "SWELLO", description: "Synthetic post", scheduledAt: "2026-09-12T16:30:00Z", createdAt: "2026-09-08T12:00:00Z", video: null, logs: [], engagementSessions: [], campaign: null, targets: [{ id: "target", status: "SCHEDULED", submissionStatus: "CONFIRMATION_REQUIRED", confirmationWarningCodes: ["duplicate_video"], confirmationAction: { operationId: "operation", expectedVersion: 2 }, connectedAccount: { id: "account", platform: "INSTAGRAM", username: "synthetic" } }] };
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => { if (init?.method === "POST") throw new TypeError("connection lost"); return Response.json(url.endsWith("/view-history") ? { series: [] } : post); });
  vi.stubGlobal("fetch", fetcher); render(<PostDetailPage />);
  await waitFor(() => expect(screen.getByRole("checkbox")).toBeInTheDocument()); fireEvent.click(screen.getByRole("checkbox")); fireEvent.click(screen.getByRole("button", { name: "Confirm and schedule" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("not confirmed"));
  const writes = fetcher.mock.calls.filter(([, init]) => init?.method === "POST"); expect(writes).toHaveLength(1);
  expect(writes[0][0]).toBe("/api/posts/synthetic-post/swello/confirm"); expect(JSON.parse(String(writes[0][1]?.body))).toEqual({ operationId: "operation", expectedVersion: 2, acknowledged: true });
});

it.each([
  ["caption", 202],
  ["reschedule", 200],
] as const)("standalone %s editor stays open while a Swello edit is unconfirmed", async (kind, status) => {
  const post = { id: "synthetic-post", status: "SCHEDULED", publishTransport: "SWELLO", premiumRail: false, description: "Before", scheduledAt: "2077-09-12T16:30:00Z", createdAt: "2026-09-08T12:00:00Z", video: null, logs: [], engagementSessions: [], campaign: null, targets: [] };
  const patchBody = status === 202 ? {} : { swelloEdit: { status: "RESULTS", results: [{ status: "RECEIPT_CONFIRMED" }, { status: "RECEIPT_PENDING" }] } };
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => init?.method === "PATCH"
    ? new Response(JSON.stringify(patchBody), { status })
    : Response.json(url.endsWith("/view-history") ? { series: [] } : post));
  vi.stubGlobal("fetch", fetcher);
  render(<PostDetailPage />);
  if (kind === "caption") {
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(fetcher.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(true));
    await waitFor(() => expect(hooks.toast.warning).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
  } else {
    fireEvent.click(await screen.findByRole("button", { name: "Change Time" }));
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    await waitFor(() => expect(fetcher.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(true));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/confirmation is still pending/i));
    expect(screen.getByRole("button", { name: "Update" })).toBeInTheDocument();
  }
});

it("shows the shared boosted mark and freezes time changes inside the boosted window", async () => {
  const post = { id: "synthetic-post", status: "SCHEDULED", premiumRail: true, description: "Boosted", scheduledAt: new Date(Date.now() + 60_000).toISOString(), createdAt: "2026-09-08T12:00:00Z", video: null, logs: [], engagementSessions: [], campaign: null, targets: [] };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url.endsWith("/view-history") ? { series: [] } : post)));
  render(<PostDetailPage />);
  expect(await screen.findByTestId("boosted-mark")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Change Time" })).toBeDisabled();
});

it.each(["UNCONFIRMED", "CONFIRMATION_REQUIRED", "REFUSED", null] as const)("standalone page reload never labels %s target Scheduled", async submissionStatus => {
  const post = { id: "synthetic-post", status: "SCHEDULED", publishTransport: "SWELLO", description: "A new product walkthrough", scheduledAt: "2026-09-12T16:30:00Z", createdAt: "2026-09-08T12:00:00Z", video: null, logs: [], engagementSessions: [], targets: [{ id: "target", status: "SCHEDULED", submissionStatus, connectedAccount: { id: "account", platform: "INSTAGRAM", username: "sample_creator" }, remoteScheduledFor: null }], campaign: null };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith("/view-history") ? { series: [] } : post))));
  Object.assign(post.targets[0], { confirmationWarningCodes: ["duplicate_video"] });
  render(<PostDetailPage />);
  await waitFor(() => expect(screen.getByLabelText("Boosted posting status")).toBeInTheDocument());
  expect(screen.queryByText("Scheduled", { exact: true })).toBeNull();
  expect(screen.getByText(/^Requested:/)).toBeInTheDocument();
  expect(screen.getAllByText(swelloSubmissionLabel([{ submissionStatus }]), { exact: true }).length).toBeGreaterThanOrEqual(2);
  expect(screen.queryByText("Scheduled", { exact: true })).toBeNull();
  expect(screen.queryByText("This video is already scheduled or posted on this account.") !== null).toBe(submissionStatus === "CONFIRMATION_REQUIRED");
});
it.each([
  ["PENDING", "Scheduling…"], ["UNCONFIRMED", "Scheduling not confirmed"],
  ["CONFIRMATION_REQUIRED", "Confirmation required"], ["REFUSED", "Scheduling refused"],
  ["PENDING_CONFIRMATION", "Awaiting confirmation"], ["ACCEPTED", "Scheduled"],
] as const)("shows durable %s without actions or refund claims", (state, title) => {
  render(<SwelloSubmissionStatus targets={[{ label: "Instagram · @creator", submissionStatus: state }]} />);
  expect(screen.getByText(new RegExp(title))).toBeInTheDocument();
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.queryByRole("link")).toBeNull();
  expect(document.body.textContent).not.toMatch(/refunded|credits|force|retry|Scheduled:/);
});
it("does not manufacture accepted status from missing or unknown state", () => {
  render(<SwelloSubmissionStatus targets={[{ submissionStatus: "private-provider-error" as SwelloSubmissionState }]} />);
  expect(screen.getByText("Scheduling not confirmed")).toBeInTheDocument();
  expect(document.body.textContent).not.toContain("private-provider-error");
  expect(swelloSubmissionLabel([{ submissionStatus: "ACCEPTED" }, { submissionStatus: "UNCONFIRMED" }])).toBe("Scheduling not confirmed");
  expect(swelloSubmissionLabel([{ submissionStatus: "ACCEPTED" }, {}])).toBe("Scheduling not confirmed");
});
it("omits terminal/empty target groups supplied by the page", () => {
  const { container } = render(<SwelloSubmissionStatus targets={[]} />);
  expect(container).toBeEmptyDOMElement();
});
it("renders all five owned warnings, with no confirm action or provider text", () => {
  render(<SwelloSubmissionStatus targets={[{ submissionStatus: "CONFIRMATION_REQUIRED", confirmationWarningCodes: ["posts_too_close", "outside_posting_window", "drive_url", "facebook_not_linked", "duplicate_video"] }, { submissionStatus: "ACCEPTED" }]} />);
  expect(screen.getAllByRole("listitem")).toHaveLength(5);
  expect(screen.getByText("This video is already scheduled or posted on this account.")).toBeInTheDocument();
  expect(screen.queryByRole("button")).toBeNull();
});
it.each(["CONFIRMATION_REQUIRED", "ACCEPTED"] as const)("unknown codes never reach %s markup", submissionStatus => {
  render(<SwelloSubmissionStatus targets={[{ submissionStatus, confirmationWarningCodes: ["duplicate_video", "private-provider-text"] }]} />);
  expect(screen.queryByRole("list")).toBeNull();
  expect(document.body.textContent).not.toMatch(/private-provider-text/);
});
it.each([
  ["TRIAL_REEL_NOT_ELIGIBLE", "Instagram hasn't turned on trial reels for this account yet, so this one wasn't posted. Your other platforms still post, and the credits for it are back."],
  ["TRIAL_REEL_DAILY_CAP", "This Instagram account already has 10 trial reels today (US Eastern), Instagram's daily limit. This one wasn't posted; your other platforms still post, and the credits for it are back."],
])("N2: a confirm refused with %s shows the refusal in words, never 'not confirmed'", async (code, copy) => {
  const confirm = vi.fn(async () => ({ status: "REFUSED", code }));
  render(<SwelloSubmissionStatus onConfirm={confirm} targets={[{ submissionStatus: "CONFIRMATION_REQUIRED", confirmationWarningCodes: ["duplicate_video"], confirmationAction: { operationId: "operation", expectedVersion: 2 } }]} />);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Confirm and schedule" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(copy));
  expect(screen.getByRole("status")).not.toHaveTextContent("not confirmed");
  expect(screen.queryByRole("button", { name: "Confirm and schedule" })).toBeNull();
});
it.each([
  [true, "This Instagram account already has 10 trial reels today (US Eastern), Instagram's daily limit. This one wasn't posted; your other platforms still post, and the credits for it are back."],
  [false, "This Instagram account already has 10 trial reels today (US Eastern), Instagram's daily limit. This one wasn't posted; your other platforms still post."],
])("F2: actual post page keeps a refused confirm's words after the refetch drops the failed target (creditsBack %s)", async (creditsBack, copy) => {
  const ig = { id: "ig", status: "SCHEDULED", submissionStatus: "CONFIRMATION_REQUIRED", confirmationWarningCodes: ["duplicate_video"], confirmationAction: { operationId: "operation", expectedVersion: 2 }, connectedAccount: { id: "a1", platform: "INSTAGRAM", username: "synthetic" } };
  const tt = { id: "tt", status: "SCHEDULED", submissionStatus: "ACCEPTED", connectedAccount: { id: "a2", platform: "TIKTOK", username: "synthetic" } };
  let post = { id: "synthetic-post", status: "SCHEDULED", publishTransport: "SWELLO", description: "Synthetic post", scheduledAt: "2026-09-12T16:30:00Z", createdAt: "2026-09-08T12:00:00Z", video: null, logs: [], engagementSessions: [], campaign: null, targets: [ig, tt] };
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      // The server settled it: the Instagram target is FAILED on the next read.
      post = { ...post, targets: [{ ...ig, status: "FAILED", submissionStatus: "REFUSED", confirmationAction: null } as never, tt] };
      return Response.json({ status: "REFUSED", code: "TRIAL_REEL_DAILY_CAP", creditsBack });
    }
    return Response.json(url.endsWith("/view-history") ? { series: [] } : post);
  });
  vi.stubGlobal("fetch", fetcher); render(<PostDetailPage />);
  await waitFor(() => expect(screen.getByRole("checkbox")).toBeInTheDocument()); fireEvent.click(screen.getByRole("checkbox")); fireEvent.click(screen.getByRole("button", { name: "Confirm and schedule" }));
  await waitFor(() => expect(fetcher.mock.calls.filter(([u]) => String(u).endsWith("/synthetic-post")).length).toBeGreaterThanOrEqual(2));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(copy));
  expect(screen.getByRole("status").textContent).toBe(copy);
  expect(screen.getByText(/INSTAGRAM · @synthetic/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Confirm and schedule" })).toBeNull();
});
