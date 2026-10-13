// @vitest-environment jsdom
/**
 * "Awaiting final video" — the raw-clips section AFTER the send.
 *
 * Owner, 2026-08-27, verbatim: *"when I say sent to editors the whole section
 * should transform to 'awaiting final video' with good ui right now im able to
 * hit send clips to editor multiple times, also make sure to change this in the
 * plannign flow too aswell as the slideout, also mention how it'll be back
 * within 24 hours"*, and *"also put cancel job options in slidout, editing page
 * job slideout and component, and the planning flow"*.
 *
 * ═══ WHAT THIS FILE IS ACTUALLY PINNING ════════════════════════════════════
 * Three separate promises, and they fail in different ways:
 *
 *   1. THE SECTION IS REPLACED, NOT DECORATED. A notice above a live drop zone
 *      would satisfy "shows the state" and still leave the creator able to send
 *      the same job again, which is the bug that was reported.
 *   2. THE STATE IS THE SERVER'S. The card is driven by the row and its
 *      `EditRequest` read on mount, never by a local "I pressed send" flag, so
 *      a refresh agrees. That is asserted by mounting FRESH with only server
 *      answers stubbed — no press ever happens in these tests.
 *   3. THE CANCEL IS THE EXISTING ROUTE. `DELETE /api/editing/requests/[id]`,
 *      the one `cancelEditRequestByCreator` sits behind.
 *
 * ⚠️ THE DOUBLE-REFUND PROOF IS NOT HERE, AND MUST NOT BE COPIED HERE.
 * `lib/editor/__tests__/editor-release.test.ts` already owns it — "REFUNDS ONCE
 * for two cancels — the ledger bound, not a flag" — against the REAL domain
 * function with a fake Prisma, which is the only level at which that claim
 * means anything. What this file adds is the CLIENT half: a second press while
 * one is in flight never becomes a second request.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ToastProvider } from "@/lib/toast-context";
import { isAwaitingEditor } from "@/components/posts/use-awaiting-editor";
import { EDITOR_DELIVERY_PROMISE } from "@/lib/editor/windows";
import {
  AWAITING_FINAL_VIDEO_TITLE,
  CANCEL_JOB_BLOCKED_NOTE,
  CANCEL_JOB_LABEL,
} from "@/lib/editor/send-clips-copy";

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

const EDITORS = [{ userId: "ed-sam", name: "Sam", brandId: "brand-a" }];

/** Every DELETE this render fired, so a double press is countable. */
const deletes: string[] = [];

function stubServer(opts: {
  request: Record<string, unknown> | null;
  creativePhase?: string;
  /** The named job's claim clock — what says a NAMED hand-off is out. */
  editClaimDueAt?: string | null;
  /** Hold the DELETE open, so the second press lands mid-flight. */
  holdDelete?: boolean;
}) {
  deletes.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url);
      if (init?.method === "DELETE") {
        deletes.push(href);
        if (opts.holdDelete) await new Promise(() => undefined);
        return { ok: true, json: async () => ({ ok: true, refundedCredits: 4 }) };
      }
      if (href.includes("/api/creator/editors")) {
        return {
          ok: true,
          json: async () => ({
            orgs: [],
            sendClips: {
              allowed: true,
              hasAssignedEditor: true,
              editorName: "Sam",
              label: "Send clips to Sam",
              editors: EDITORS,
              defaultEditorUserId: "ed-sam",
              poolEligible: true,
            },
            autoEditing: { enabled: true },
          }),
        };
      }
      if (href.includes("/edit-request")) {
        return { ok: true, json: async () => ({ gate: null, request: opts.request }) };
      }
      if (href.includes("/edit-assets")) {
        return { ok: true, json: async () => ({ assets: [] }) };
      }
      // GET /api/posts/[id]
      return {
        ok: true,
        json: async () => ({
          creativePhase: opts.creativePhase ?? "FILMING",
          editClaimDueAt: opts.editClaimDueAt ?? null,
          videoId: null,
          editedVideoId: null,
        }),
      };
    }),
  );
}

function liveRequest(state: "AVAILABLE" | "CLAIMED") {
  return {
    id: "er_1",
    state,
    creditsCharged: 4,
    claimDeadlineAt: "2026-08-28T00:00:00.000Z",
    deliveryDeadlineAt: state === "CLAIMED" ? "2026-08-29T00:00:00.000Z" : null,
    editor: state === "CLAIMED" ? { id: "ed-sam", name: "Sam" } : null,
    assets: [],
  };
}

async function mountArea() {
  const { RawClipsArea } = await import("@/components/posts/RawClipsArea");
  const { SendClipsToEditorButton } = await import(
    "@/components/posts/SendClipsToEditorButton"
  );
  return render(
    <ToastProvider>
      <RawClipsArea postId="p1">
        <SendClipsToEditorButton
          postId="p1"
          creativePhase="FILMING"
          hasVideo
          size="panel"
          brandId="brand-a"
        />
      </RawClipsArea>
    </ToastProvider>,
  );
}

beforeEach(() => {
  deletes.length = 0;
});
afterEach(() => {
  vi.unstubAllGlobals();
});

// ═══════════════════════════════════════════════════════════════════════════
// THE PREDICATE — pure, so the rule is provable without a fetch
// ═══════════════════════════════════════════════════════════════════════════

describe("isAwaitingEditor — one rule for two rails", () => {
  it("a live pool request counts even though the row never moved", () => {
    // ⚠️ THE WHOLE POINT. `PATCH /api/posts/[id]` returns early on a pool send
    // and leaves `creativePhase` at FILMING, so the post read alone reports
    // "nothing has happened" for the exact rail the owner pressed repeatedly.
    expect(
      isAwaitingEditor({ creativePhase: "FILMING" }, { state: "AVAILABLE" }),
    ).toBe(true);
    expect(
      isAwaitingEditor({ creativePhase: "FILMING" }, { state: "CLAIMED" }),
    ).toBe(true);
  });

  it("a NAMED hand-off counts through its clock, with no request at all", () => {
    expect(
      isAwaitingEditor({ creativePhase: "EDITING", editClaimDueAt: "2099-01-01T00:00:00.000Z" }, null),
    ).toBe(true);
    // The column alone is a label (owner, 2026-10-13): a card dragged into
    // Editing has not gone anywhere, so the uploader stays.
    expect(isAwaitingEditor({ creativePhase: "EDITING" }, null)).toBe(false);
  });

  it("a finished job is not awaiting, so the section comes back", () => {
    // Every terminal DTO state, because a cancel MUST hand the uploader back.
    for (const state of [
      "CANCELLED",
      "WITHDRAWN",
      "TIMED_OUT_UNCLAIMED",
      "TIMED_OUT_UNDELIVERED",
      "DELIVERED",
    ] as const) {
      expect(isAwaitingEditor({ creativePhase: "FILMING" }, { state })).toBe(
        false,
      );
    }
    expect(isAwaitingEditor(null, null)).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE SLIDE-OUT / /editing SUBMIT PANEL — RawClipsArea is both
// ═══════════════════════════════════════════════════════════════════════════

describe("the raw-clips section transforms once the clips are gone", () => {
  it("replaces the uploader and the send control outright", async () => {
    stubServer({ request: liveRequest("AVAILABLE") });
    await mountArea();

    expect(await screen.findByTestId("awaiting-final-video")).toBeTruthy();
    // ⛳ THE REPEAT-SEND FIX, STATED AS AN ABSENCE. Not "disabled": absent.
    expect(screen.queryByTestId("send-clips-to-editor")).toBeNull();
    expect(screen.queryByTestId("clips-dropzone")).toBeNull();
    expect(screen.queryByTestId("clips-file-input")).toBeNull();
    expect(screen.queryByTestId("raw-clips-area")).toBeNull();
  });

  it("says where the clips are and when they come back", async () => {
    stubServer({ request: liveRequest("AVAILABLE") });
    await mountArea();
    await screen.findByTestId("awaiting-final-video");

    expect(screen.getByText(AWAITING_FINAL_VIDEO_TITLE)).toBeTruthy();
    // The 24 hours, and the clock that starts at the CLAIM rather than at the
    // press. Read from the shared constant so a copy edit cannot make this
    // pass while the sentence on screen promises a different number.
    expect(EDITOR_DELIVERY_PROMISE).toContain("24 hours");
    expect(
      screen.getByText(new RegExp(EDITOR_DELIVERY_PROMISE.slice(0, 40))),
    ).toBeTruthy();
    // The charge is read off the wire, never a literal 4 in the component.
    expect(screen.getByTestId("awaiting-final-video-charge").textContent).toContain(
      "4 credits",
    );
  });

  it("still transforms on the NAMED rail, where there is no request", async () => {
    stubServer({ request: null, creativePhase: "EDITING", editClaimDueAt: "2099-01-01T00:00:00.000Z" });
    await mountArea();

    const card = await screen.findByTestId("awaiting-final-video");
    expect(card.getAttribute("data-state")).toBe("CLAIMED");
    expect(screen.queryByTestId("clips-dropzone")).toBeNull();
    // No `EditRequest` exists on this rail, so there is nothing to cancel and
    // no button is offered rather than one that would 404.
    expect(screen.queryByTestId("awaiting-final-video-cancel")).toBeNull();
  });

  it("hands the uploader back once the job is cancelled", async () => {
    stubServer({ request: { ...liveRequest("AVAILABLE"), state: "WITHDRAWN" } });
    await mountArea();
    // Server state, not a local flag: a withdrawn request is not awaiting, so
    // the section is the ordinary one again on the very next read.
    expect(await screen.findByTestId("raw-clips-area")).toBeTruthy();
    expect(screen.queryByTestId("awaiting-final-video")).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// CANCEL
// ═══════════════════════════════════════════════════════════════════════════

describe("cancel job", () => {
  it("confirms first, then DELETEs the existing route", async () => {
    stubServer({ request: liveRequest("AVAILABLE") });
    await mountArea();

    fireEvent.click(await screen.findByTestId("awaiting-final-video-cancel"));
    // A stray click must not discard a job. The confirm names what happens to
    // the money before anything is sent.
    expect(screen.getByTestId("awaiting-final-video-confirm").textContent).toContain(
      "4 credits",
    );
    expect(deletes).toHaveLength(0);

    fireEvent.click(screen.getByTestId("awaiting-final-video-cancel-confirm"));
    await waitFor(() => expect(deletes).toHaveLength(1));
    expect(deletes[0]).toBe("/api/editing/requests/er_1");
  });

  it("a second press mid-flight does not fire a second cancel", async () => {
    stubServer({ request: liveRequest("AVAILABLE"), holdDelete: true });
    await mountArea();

    fireEvent.click(await screen.findByTestId("awaiting-final-video-cancel"));
    const confirm = screen.getByTestId("awaiting-final-video-cancel-confirm");
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    await waitFor(() => expect(deletes).toHaveLength(1));
    // ⚠️ The SERVER is still the authority — `cancelEditRequestByCreator`'s CAS
    // means a second DELETE refunds nothing (proved in
    // lib/editor/__tests__/editor-release.test.ts). This is the client half.
    expect(deletes).toHaveLength(1);
  });

  it("offers no cancel once an editor has taken it, and says why", async () => {
    stubServer({ request: liveRequest("CLAIMED") });
    await mountArea();
    await screen.findByTestId("awaiting-final-video");

    // The server's own rule, rendered: the CAS is AVAILABLE-only, so a button
    // here would be an enabled control the route answers 409 to.
    expect(screen.queryByTestId("awaiting-final-video-cancel")).toBeNull();
    expect(
      screen.getByTestId("awaiting-final-video-cancel-blocked").textContent,
    ).toBe(CANCEL_JOB_BLOCKED_NOTE);
    expect(CANCEL_JOB_LABEL).toBe("Cancel job");
  });
});
