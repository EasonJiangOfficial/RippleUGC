// @vitest-environment jsdom
/**
 * THE EDITOR CAN ACT FROM THEIR OWN LIST (ticket 4840fdac).
 *
 * `/editor/jobs` showed an editor every job assigned to them and then made them
 * navigate to `/editor/{creatorId}` to start, pause or finish one. The slot for
 * the controls was already on `EditingJobsList` (`renderRowActions`); the editor
 * side simply passed nothing into it.
 *
 * ⚠️ WHAT IS PINNED IS THE STATE MEANING, not the buttons. Every control maps
 * onto an action `PATCH /api/editor/videos/[id]` already takes, and NO control
 * appears on a state the server would refuse:
 *
 *   AWAITING_EDITOR / REVISING -> START
 *   EDITOR_WORKING             -> FINISH
 *   DELIVERED / IN_USE / EDITOR_FINISHED / READY_TO_SEND -> nothing at all
 *
 * ⛔ PAUSE / RESUME WERE REMOVED, 2026-08-26. Owner: *"there should be no pause
 * button what does pause even mean"*. These cases USED to assert that
 * EDITOR_WORKING offered PAUSE, and RESUME while `paused`. They now assert the
 * OPPOSITE — that neither is ever offered, in either paused state — because
 * that is the behaviour the owner asked for and an absence nobody pins is an
 * absence that comes back. The `EditBreak` model, the PATCH actions and the
 * net-time maths are deliberately untouched (they still feed the editor
 * dashboard's historic "avg edit" numbers); only the affordance is gone.
 *
 * `paused: true` is still exercised on purpose: a row left paused by the old UI
 * must offer FINISH and nothing else, so it can never get stuck.
 *
 * The negative control at the bottom is the real one: an editor acting on a job
 * that is not theirs is refused by the route, and the row says so rather than
 * looking like it worked. The route's own IDOR fence is pinned in
 * app/api/editor/videos/__tests__.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  EditorJobsView,
  jobActionsFor,
} from "@/components/editing/EditorJobsView";
import type { CreatorEditingState } from "@/components/creator-editing/editing-queue-format";

vi.mock("@/components/posts/ReadOnlyPostDetail", () => ({
  ReadOnlyPostDetail: () => null,
}));

/**
 * ⚠️ EDITOR_WORKING -> ["FINISH"] IS NOW THE ONLY MANUAL ADVANCE IN THE PRODUCT.
 *
 * The editor PLANNER board (PlannerViewerBoard) lost its "Move to Feedback"
 * button on 2026-08-28 — owner: *"why is there a move to feedback button if the
 * editor submits the video it should move to feedback automatically"*. There,
 * sending the finished video IS the transition.
 *
 * This row keeps a fileless FINISH on purpose, and it is the ONLY place the
 * out-of-band case survives: a cut handed over some other way (a Drive link),
 * or files already attached to the round's tray through
 * /api/editor/posts/[id]/deliveries, which the route then promotes. Delete this
 * and that delivery shape has nowhere to finish.
 */
describe("which controls a state earns", () => {
  const cases: Array<[CreatorEditingState, boolean, string[]]> = [
    ["READY_TO_SEND", false, []],
    ["AWAITING_EDITOR", false, ["START"]],
    ["REVISING", false, ["START"]],
    ["EDITOR_WORKING", false, ["FINISH"]],
    // A row still carrying an open break offers the SAME single control.
    ["EDITOR_WORKING", true, ["FINISH"]],
    ["DELIVERED", false, []],
    ["IN_USE", false, []],
    ["EDITOR_FINISHED", false, []],
  ];
  for (const [state, paused, want] of cases) {
    it(`${state}${paused ? " (paused)" : ""} offers ${want.join(" + ") || "nothing"}`, () => {
      expect(jobActionsFor({ state, paused })).toEqual(want);
    });
  }
});

const jobRow = (over: Record<string, unknown> = {}) => ({
  id: "p1",
  state: "AWAITING_EDITOR",
  counterpartName: "Dana",
  counterpartImage: null,
  headline: "A video",
  clipCount: 0,
  refCount: 0,
  submittedAt: "2026-08-01T10:00:00.000Z",
  editStartedAt: null,
  editorDeliveredAt: null,
  editClaimDueAt: null,
  editDeliveryDueAt: null,
  paused: false,
  href: "/editor/u1",
  detail: null,
  ...over,
});

function stubJobs(rows: unknown[], patch?: () => unknown) {
  const fetchMock = vi.fn(async (url: string, init?: { method?: string }) => {
    if (init?.method === "PATCH") return patch?.() ?? { ok: true, status: 200 };
    return { ok: true, status: 200, json: async () => ({ rows }) };
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => vi.restoreAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe("the editor's row controls", () => {
  it("sends START for an assigned job without leaving the list", async () => {
    const fetchMock = stubJobs([jobRow()]);
    render(<EditorJobsView />);
    await screen.findByTestId("editor-job-action-START");
    await userEvent.click(screen.getByTestId("editor-job-action-START"));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            url === "/api/editor/videos/p1" &&
            (init as { body?: string })?.body === JSON.stringify({ action: "START" }),
        ),
      ).toBe(true),
    );
  });

  it("FINISH from the list sends no video id — the route promotes the tray cut", async () => {
    const fetchMock = stubJobs([
      jobRow({ state: "EDITOR_WORKING", paused: false }),
    ]);
    render(<EditorJobsView />);
    await screen.findByTestId("editor-job-action-FINISH");
    await userEvent.click(screen.getByTestId("editor-job-action-FINISH"));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            url === "/api/editor/videos/p1" &&
            (init as { body?: string })?.body ===
              JSON.stringify({ action: "FINISH" }),
        ),
      ).toBe(true),
    );
  });

  // Owner removed Pause ("what does pause even mean"). Rewritten from
  // "offers Resume, never a second Pause" — the assertion is now that NEITHER
  // control is reachable, and that a row left paused by the old UI is not
  // stranded: FINISH is offered, and the route closes the open break.
  it("offers neither Pause nor Resume — even on a row left paused", async () => {
    stubJobs([jobRow({ state: "EDITOR_WORKING", paused: true })]);
    render(<EditorJobsView />);
    await screen.findByTestId("editor-job-action-FINISH");
    expect(screen.queryByTestId("editor-job-action-PAUSE")).toBeNull();
    expect(screen.queryByTestId("editor-job-action-RESUME")).toBeNull();
  });

  it("offers no Pause on an unpaused in-flight row either", async () => {
    stubJobs([jobRow({ state: "EDITOR_WORKING", paused: false })]);
    render(<EditorJobsView />);
    await screen.findByTestId("editor-job-action-FINISH");
    expect(screen.queryByTestId("editor-job-action-PAUSE")).toBeNull();
  });

  it("draws no controls at all on a job that is with the creator", async () => {
    stubJobs([jobRow({ state: "DELIVERED" })]);
    render(<EditorJobsView />);
    await screen.findByTestId("editing-job-row");
    expect(screen.queryByTestId("editor-job-actions")).toBeNull();
  });

  // THE NEGATIVE CONTROL.
  it("says so, and does not look like it worked, when the route refuses", async () => {
    stubJobs([jobRow()], () => ({ ok: false, status: 403 }));
    render(<EditorJobsView />);
    await screen.findByTestId("editor-job-action-START");
    await userEvent.click(screen.getByTestId("editor-job-action-START"));
    expect(
      (await screen.findByTestId("editor-job-action-error")).textContent,
    ).toContain("not assigned to you");
    // The control is still there: nothing moved.
    expect(screen.getByTestId("editor-job-action-START")).toBeTruthy();
  });
});
