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
// Spec change 2026-10-21: boosted posting (Swello) ended. The post page no
// longer mounts the Swello confirm or the boosted mark, even for an old row
// still marked as Swello-owned, and it never offers to send one.
it("the post page renders no Swello confirm and no boosted mark for an old Swello row", async () => {
  const post = { id: "synthetic-post", status: "SCHEDULED", publishTransport: "SWELLO", premiumRail: true, description: "Synthetic post", scheduledAt: "2026-09-12T16:30:00Z", createdAt: "2026-09-08T12:00:00Z", video: null, logs: [], engagementSessions: [], campaign: null, targets: [{ id: "target", status: "SCHEDULED", submissionStatus: "CONFIRMATION_REQUIRED", confirmationWarningCodes: ["duplicate_video"], confirmationAction: { operationId: "operation", expectedVersion: 2 }, connectedAccount: { id: "account", platform: "INSTAGRAM", username: "synthetic" } }] };
  const fetcher = vi.fn(async (url: string) => Response.json(url.endsWith("/view-history") ? { series: [] } : post));
  vi.stubGlobal("fetch", fetcher); render(<PostDetailPage />);
  await screen.findByText("Synthetic post");
  expect(screen.queryByRole("button", { name: "Confirm and schedule" })).toBeNull();
  // The status block's label never says Boosted (review UI-6); it is not mounted here at all.
  expect(screen.queryByLabelText("Scheduling status")).toBeNull();
  expect(screen.queryByLabelText(/boosted/i)).toBeNull();
  expect(screen.queryByTestId("boosted-mark")).toBeNull();
  expect(fetcher.mock.calls.some(([u]) => String(u).includes("/swello/"))).toBe(false);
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
// Review UI-6: an old Swello row's status block is labelled the way it reads,
// never "Boosted".
it("labels the status block 'Scheduling status', never Boosted", () => {
  render(<SwelloSubmissionStatus targets={[{ submissionStatus: "ACCEPTED" }]} />);
  expect(screen.getByLabelText("Scheduling status")).toBeInTheDocument();
  expect(screen.queryByLabelText(/boosted/i)).toBeNull();
});
