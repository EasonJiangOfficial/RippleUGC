// @vitest-environment jsdom
/**
 * Owner, 2026-08-23, verbatim: *"on teh post page why is there a send post to
 * editor, if this post is already posted"*.
 *
 * A PUBLISHED post rendered the editor picker, the "Send clips to Sam" button
 * and "Attach your clips to this post first…" underneath it, because the only
 * gate the control had was the CREATIVE PHASE — and a published row whose
 * phase is still FILMING (nobody ever moved it) walked straight through.
 *
 * The rule is deliberately NOT "hide on PUBLISHED". It is "can what this post
 * publishes still change?", and it lives in ONE place next to the editor hold
 * it is the mirror of: `canSendClipsToEditor` in lib/posts/editor-hold.ts.
 * This file pins BOTH halves — the pure rule for every status in the enum, and
 * the rendered control for the two that matter — so a future caller cannot
 * quietly re-offer a hand-off on a post that is already live.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { SendClipsToEditorButton } from "@/components/posts/SendClipsToEditorButton";
import { SendClipsAccessProvider } from "@/components/posts/SendClipsAccess";
import { ToastProvider } from "@/lib/toast-context";
import {
  EDITOR_HOLD_PHASE,
  canSendClipsToEditor,
} from "@/lib/posts/editor-hold";

const CLOCK = "2099-01-01T00:00:00.000Z";
import { POST_STATUSES } from "@/lib/posts/status-transitions";

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

function wrap(ui: ReactNode) {
  return (
    <ToastProvider>
      <SendClipsAccessProvider>{ui}</SendClipsAccessProvider>
    </ToastProvider>
  );
}

/** Every status where a future publish is still reachable. */
const OFFERED = ["SCHEDULED", "PENDING_APPROVAL", "FAILED", "REJECTED"];
/** Live, mid-flight, or terminally dead. */
const HIDDEN = ["PUBLISHING", "PUBLISHED", "PARTIALLY_PUBLISHED", "CANCELLED"];

describe("canSendClipsToEditor", () => {
  it("covers the whole PostStatus enum with no status left undecided", () => {
    expect([...OFFERED, ...HIDDEN].sort()).toEqual([...POST_STATUSES].sort());
  });

  it.each(OFFERED)("offers on %s", (status) => {
    expect(canSendClipsToEditor({ status, creativePhase: "FILMING" })).toBe(true);
  });

  it.each(HIDDEN)("hides on %s", (status) => {
    expect(canSendClipsToEditor({ status, creativePhase: "FILMING" })).toBe(false);
  });

  it("hides on a live post even when no phase was ever recorded", () => {
    expect(canSendClipsToEditor({ status: "PUBLISHED" })).toBe(false);
    expect(canSendClipsToEditor({ status: "PUBLISHED", creativePhase: null })).toBe(
      false,
    );
  });

  it("still hides a row whose job is already out (clock, open request, or cut awaiting a choice)", () => {
    for (const job of [
      { editClaimDueAt: CLOCK },
      { editDeliveryDueAt: CLOCK },
      { plannedEditRequests: [{ status: "CLAIMED" }] },
      { videoId: "raw", editedVideoId: "cut" },
    ]) {
      expect(
        canSendClipsToEditor({ status: "SCHEDULED", creativePhase: EDITOR_HOLD_PHASE, ...job }),
      ).toBe(false);
    }
  });

  it("F2: hides on a round the editor already FINISHED (editorState DONE)", () => {
    expect(
      canSendClipsToEditor({ status: "SCHEDULED", creativePhase: "FEEDBACK", editorState: "DONE" }),
    ).toBe(false);
    expect(
      canSendClipsToEditor({ status: "SCHEDULED", creativePhase: "FILMING", editorState: "DONE" }),
    ).toBe(false);
  });

  it("F3: hides while the server says a paid pool request is open", () => {
    expect(
      canSendClipsToEditor({ status: "SCHEDULED", creativePhase: EDITOR_HOLD_PHASE, openPaidEditRequest: true }),
    ).toBe(false);
  });

  it("OFFERS on a SCHEDULED card the creator dragged into Editing with no job", () => {
    // Owner, 2026-10-13: *"it's just a stage doesnt mean I need to send clips
    // to editor to do it"*. The column never gates the send.
    expect(
      canSendClipsToEditor({ status: "SCHEDULED", creativePhase: EDITOR_HOLD_PHASE }),
    ).toBe(true);
    expect(canSendClipsToEditor({ status: "SCHEDULED", creativePhase: "FEEDBACK" })).toBe(true);
  });

  it("fails OPEN with no status — the composer mounts before a row exists", () => {
    expect(canSendClipsToEditor({ creativePhase: "NOT_STARTED" })).toBe(true);
    expect(canSendClipsToEditor({})).toBe(true);
  });
});

describe("SendClipsToEditorButton status gate", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL) => {
        if (String(url).includes("/api/creator/editors")) {
          return {
            ok: true,
            json: async () => ({
              orgs: [],
              sendClips: {
                allowed: true,
                hasAssignedEditor: true,
                editorName: "Sam",
                label: "Send clips to Sam",
              },
            }),
          };
        }
        return { ok: true, json: async () => ({}) };
      }),
    );
  });

  it("renders NOTHING on a PUBLISHED post — no button, no picker, no hint", async () => {
    const { container } = render(
      wrap(
        <SendClipsToEditorButton
          postId="p1"
          status="PUBLISHED"
          creativePhase="FILMING"
          hasVideo={false}
          size="panel"
        />,
      ),
    );
    // Let the access fetch land, so this is a real "hidden", not the loading tick.
    await waitFor(() => {
      expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(0);
    });
    expect(screen.queryByTestId("send-clips-to-editor")).toBeNull();
    expect(screen.queryByTestId("send-clips-editor-picker")).toBeNull();
    // 2026-08-31: this testid now marks a VISUALLY HIDDEN node (the owner had
    // the grey sentence removed from the layout; `aria-describedby` keeps it
    // for screen readers). So `null` here still means what it always meant —
    // the whole surface is absent, not merely unstyled.
    expect(screen.queryByTestId("send-clips-refusal-reason")).toBeNull();
    expect(container.textContent).not.toContain("Send clips to Sam");
  });

  it("still offers it on a SCHEDULED post — the feature is not broken", async () => {
    render(
      wrap(
        <SendClipsToEditorButton
          postId="p1"
          status="SCHEDULED"
          creativePhase="FILMING"
          hasVideo
          size="panel"
        />,
      ),
    );
    expect(
      await screen.findByRole("button", { name: "Send clips to Sam" }),
    ).toBeTruthy();
  });
});
