// @vitest-environment jsdom
/**
 * The live trap: a green "Approve video" on a planner row whose editor cut had
 * NOT been accepted. `{ footageAction: "APPROVE" }` stamps `footageApprovedAt`
 * and never touches `videoId`, so the publish hold stayed on and — once it
 * cleared — Ripple published the creator's RAW CLIPS while the finished cut
 * sat unused. Every assertion here fails on the pre-fix component.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { FootageWorkflowActions } from "@/components/posts/FootageWorkflowActions";
import { SendClipsToEditorButton } from "@/components/posts/SendClipsToEditorButton";
import { SendClipsAccessProvider } from "@/components/posts/SendClipsAccess";
import { ToastProvider } from "@/lib/toast-context";

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

let fetchMock: ReturnType<typeof vi.fn>;

function wrap(ui: ReactNode) {
  return (
    <ToastProvider>
      <SendClipsAccessProvider>{ui}</SendClipsAccessProvider>
    </ToastProvider>
  );
}

beforeEach(() => {
  fetchMock = vi.fn(async (url: RequestInfo | URL) => {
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
  });
  vi.stubGlobal("fetch", fetchMock);
});

describe("planner row with an UNACCEPTED editor delivery", () => {
  const delivered = {
    postId: "p1",
    creativePhase: "FEEDBACK" as const,
    editorState: "DONE",
    hasVideo: true,
    videoId: "raw-1",
    editedVideoId: "cut-1",
    footageApprovedAt: null,
  };

  it("does NOT offer Approve video", async () => {
    render(wrap(<FootageWorkflowActions {...delivered} onUpdated={() => {}} />));
    await waitFor(() => screen.getByTestId("row-delivery-hold-note"));
    expect(screen.queryByText("Approve video")).toBeNull();
  });

  /**
   * Owner, 2026-08-28: *"Review this edit should not be something that pops up
   * in the post plan a row"*. The row now SAYS the state and offers no action —
   * so the assertion moved from "the button opens the slide-out" to "there is
   * no button here at all", and the trap this file exists for (a row control
   * that PATCHes an approval) is proved by the absence rather than by where the
   * button pointed.
   */
  it("offers NO row action at all, and PATCHes nothing", async () => {
    const { container } = render(
      wrap(<FootageWorkflowActions {...delivered} onUpdated={() => {}} />),
    );
    expect(await screen.findByTestId("row-delivery-hold-note")).toBeTruthy();
    expect(container.querySelector("button")).toBeNull();
    const patched = fetchMock.mock.calls.filter(
      ([, init]) => (init as RequestInit | undefined)?.method === "PATCH",
    );
    expect(patched).toHaveLength(0);
  });

  it("still says the post is held once the creator already pressed the old Approve", async () => {
    render(
      wrap(
        <FootageWorkflowActions
          {...delivered}
          footageApprovedAt="2026-08-19T00:00:00.000Z"
          onUpdated={() => {}}
        />,
      ),
    );
    expect(await screen.findByTestId("row-delivery-hold-note")).toBeTruthy();
    expect(screen.queryByText("Approve video")).toBeNull();
  });
});

describe("planner row with NO delivered cut", () => {
  it("keeps Approve video, which is honest there (nothing to accept, no hold)", async () => {
    render(
      wrap(
        <FootageWorkflowActions
          postId="p2"
          creativePhase="FEEDBACK"
          editorState="DONE"
          hasVideo
          videoId="raw-1"
          editedVideoId={null}
          footageApprovedAt={null}
          onUpdated={() => {}}
        />,
      ),
    );
    expect(await screen.findByText("Approve video")).toBeTruthy();
    expect(screen.queryByTestId("row-delivery-hold-note")).toBeNull();
  });

  it("an ACCEPTED cut is not a trap either", async () => {
    render(
      wrap(
        <FootageWorkflowActions
          postId="p3"
          creativePhase="FEEDBACK"
          editorState="DONE"
          hasVideo
          videoId="cut-1"
          editedVideoId="cut-1"
          footageApprovedAt={null}
          onUpdated={() => {}}
        />,
      ),
    );
    expect(await screen.findByText("Approve video")).toBeTruthy();
  });
});

/**
 * ── These three moved OFF the row, with the control ────────────────────────
 *
 * Owner, 2026-08-19: *"remove this from post planner rows"*. The properties
 * they pin are unchanged and still matter, so they now render the SHARED
 * control directly — the same component the slide-out, the Plan flow's clips
 * step and /posts/[id] render. `FootageWorkflowActions` rendering nothing in
 * these phases is pinned in planner-slideout-upload-clips.test.tsx.
 */
describe("the Plan flow's videoless post", () => {
  it("renders the hand-off control instead of nothing", async () => {
    render(
      wrap(
        <SendClipsToEditorButton
          postId="p4"
          creativePhase="NOT_STARTED"
          hasVideo={false}
          size="panel"
        />,
      ),
    );
    // Pre-fix this branch required `hasVideo`, so a plan-created post rendered
    // NOTHING on the one surface the Plan flow fills.
    expect(await screen.findByTestId("send-clips-to-editor")).toBeTruthy();
  });
});

describe("the send-clips gate is asked per org", () => {
  it("carries the post's brandId to the server so the client answer matches HAND_OFF", async () => {
    render(
      wrap(
        <SendClipsToEditorButton
          postId="p5"
          creativePhase="FILMING"
          hasVideo
          brandId="brand-a"
          size="panel"
        />,
      ),
    );
    await screen.findByTestId("send-clips-to-editor");
    const urls = fetchMock.mock.calls.map(([u]) => String(u));
    expect(urls.some((u) => u.includes("brandId=brand-a"))).toBe(true);
  });

  it("asks the whole-account question for a campaign-less post", async () => {
    render(
      wrap(
        <SendClipsToEditorButton
          postId="p6"
          creativePhase="FILMING"
          hasVideo
          size="panel"
        />,
      ),
    );
    await screen.findByTestId("send-clips-to-editor");
    const urls = fetchMock.mock.calls.map(([u]) => String(u));
    expect(urls.some((u) => u.includes("/api/creator/editors"))).toBe(true);
    expect(urls.every((u) => !u.includes("brandId="))).toBe(true);
  });
});
