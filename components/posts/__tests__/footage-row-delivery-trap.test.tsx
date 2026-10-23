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
    creativePhase: "FEEDBACK" as const,
    videoId: "raw-1",
    editedVideoId: "cut-1",
  };

  it("does NOT offer Approve video", async () => {
    render(wrap(<FootageWorkflowActions {...delivered} />));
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
      wrap(<FootageWorkflowActions {...delivered} />),
    );
    expect(await screen.findByTestId("row-delivery-hold-note")).toBeTruthy();
    expect(container.querySelector("button")).toBeNull();
    const patched = fetchMock.mock.calls.filter(
      ([, init]) => (init as RequestInit | undefined)?.method === "PATCH",
    );
    expect(patched).toHaveLength(0);
  });

  /**
   * This used to pass `footageApprovedAt="2026-08-19..."` to prove an already
   * approved row was STILL held. The prop is gone entirely as of 2026-09-01 —
   * the row can no longer read or write an approval stamp — which makes the
   * property unconditional rather than merely true for one fixture. Keeping
   * the case because the historical rows it describes still exist in the DB.
   */
  it("still says the post is held for a row the creator once approved", async () => {
    render(wrap(<FootageWorkflowActions {...delivered} />));
    expect(await screen.findByTestId("row-delivery-hold-note")).toBeTruthy();
    expect(screen.queryByText("Approve video")).toBeNull();
  });
});

/**
 * ⛔ THESE TWO USED TO ASSERT "Approve video" WAS KEPT HERE.
 *
 * August's fix hid the button only where it was a TRAP (a row with an
 * unaccepted cut), and left it on the two rows where the stamp was harmless.
 * Owner, 2026-09-01: *"i dont get this approve video button what does it
 * do"*, then *"remove it from the row, you cant even watch the video so how
 * would you know whether to approve it or not"*. Harmless is not the same as
 * useful: the row has no player, so the button asked for a verdict on
 * something invisible, and `footageApprovedAt` gates nothing a creator can
 * observe. So the assertion flips from "keeps it" to "offers nothing".
 *
 * The acceptance decision is unmoved and still reachable: `EditorDeliveryCard`
 * mounts a real <video> over "Use this video" / "Request changes" / "Keep my
 * original" on /posts/[id], in the planner slide-out and in the /editing
 * queue. Only the playerless row lost a control.
 */
describe("planner row with NO delivered cut", () => {
  it("offers nothing at all now, not even the once-harmless Approve", () => {
    const { container } = render(
      wrap(
        <FootageWorkflowActions
          creativePhase="FEEDBACK"
          videoId="raw-1"
          editedVideoId={null}
        />,
      ),
    );
    expect(screen.queryByText("Approve video")).toBeNull();
    expect(container.querySelector("button")).toBeNull();
    // No cut to accept means no hold to announce either.
    expect(screen.queryByTestId("row-delivery-hold-note")).toBeNull();
  });

  it("an ACCEPTED cut renders nothing either", () => {
    const { container } = render(
      wrap(
        <FootageWorkflowActions
          creativePhase="FEEDBACK"
          videoId="cut-1"
          editedVideoId="cut-1"
        />,
      ),
    );
    expect(screen.queryByText("Approve video")).toBeNull();
    expect(container.querySelector("button")).toBeNull();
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
