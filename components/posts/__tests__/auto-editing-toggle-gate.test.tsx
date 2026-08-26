// @vitest-environment jsdom
/**
 * The creator's own auto-editing switch, and how it COMPOSES with the
 * assigned-editor gate.
 *
 * Owner, 2026-08-18: *"have auto editing as a toggle thats on by defualt, if
 * they turn it off uploading clips disapears"*.
 *
 * Two inputs, ANDed, and neither replaces the other:
 *
 *   hasAssignedEditor  — set by the ORG (EditorAssignment). Nobody's own
 *                        choice; the creator cannot fix it from the composer,
 *                        so a refusal here is EXPLAINED, not blank.
 *   autoEditingEnabled — the CREATOR's own choice, on their own settings page.
 *                        A refusal here is BLANK, because that is what they
 *                        asked for and explaining a state you just chose is
 *                        noise.
 *
 * The third case is the one that has to stay true no matter what: with no
 * assigned editor there is no clips hand-off REGARDLESS of the toggle. The
 * toggle can only ever take the affordance away, never grant it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { SendClipsToEditorButton } from "@/components/posts/SendClipsToEditorButton";
import {
  SendClipsAccessProvider,
  useSendClipsAccess,
} from "@/components/posts/SendClipsAccess";
import {
  canSeeAutoEditingUi,
  SEND_CLIPS_NO_EDITOR_REASON,
} from "@/lib/editor/send-clips-copy";
import { ToastProvider } from "@/lib/toast-context";

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

/**
 * What GET /api/creator/editors answers. `autoEditing` is a SIBLING of
 * `sendClips`, not a field inside it — `sendClips` is
 * `resolveSendClipsAccess`'s verbatim payload and stays that way.
 */
function stubServer(opts: {
  hasAssignedEditor: boolean;
  /** Omit entirely to simulate a payload that predates the column. */
  autoEditing?: boolean;
}) {
  const sendClips = {
    allowed: true,
    hasAssignedEditor: opts.hasAssignedEditor,
    editorName: opts.hasAssignedEditor ? "Sam" : null,
    label: opts.hasAssignedEditor
      ? "Send clips to Sam"
      : "Upload clips to your editor",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes("/api/creator/editors")) {
        return {
          ok: true,
          json: async () => ({
            orgs: [],
            sendClips,
            ...(opts.autoEditing === undefined
              ? {}
              : { autoEditing: { enabled: opts.autoEditing } }),
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    }),
  );
}

/**
 * Renders the access state so an ABSENCE assertion can wait for the fetch to
 * land. Without it, "the button is not there" would also pass on the loading
 * tick and prove nothing.
 */
function AccessProbe() {
  const access = useSendClipsAccess();
  return <span data-testid="access-probe">{access.status}</span>;
}

function renderButton() {
  return render(
    <ToastProvider>
      <SendClipsAccessProvider>
        <AccessProbe />
        <SendClipsToEditorButton
          postId="post-1"
          creativePhase="NOT_STARTED"
          hasVideo
          size="panel"
        />
      </SendClipsAccessProvider>
    </ToastProvider>,
  );
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe("canSeeAutoEditingUi — the AND", () => {
  it("only an assigned editor AND the toggle on offers clips", () => {
    expect(canSeeAutoEditingUi(true, true)).toBe(true);
    expect(canSeeAutoEditingUi(true, false)).toBe(false);
    expect(canSeeAutoEditingUi(false, true)).toBe(false);
    expect(canSeeAutoEditingUi(false, false)).toBe(false);
  });

  it("defaults to ON when the caller cannot say — never silently hides", () => {
    expect(canSeeAutoEditingUi(true)).toBe(true);
    // Arity stays 1 so `canSeeAutoEditingUi.length` guards elsewhere hold and
    // no caller is forced to pass a preference it has not resolved.
    expect(canSeeAutoEditingUi.length).toBe(1);
  });
});

describe("the rendered control", () => {
  it("defaults ON for an account that has never set it (no field in payload)", async () => {
    stubServer({ hasAssignedEditor: true });
    renderButton();
    expect(await screen.findByTestId("send-clips-to-editor")).toBeTruthy();
  });

  it("toggle ON with an assigned editor: the hand-off is offered", async () => {
    stubServer({ hasAssignedEditor: true, autoEditing: true });
    renderButton();
    const btn = await screen.findByTestId("send-clips-to-editor");
    expect(btn.textContent).toContain("Send clips to Sam");
  });

  it("toggle OFF: the clips affordance is GONE, not greyed out", async () => {
    stubServer({ hasAssignedEditor: true, autoEditing: false });
    renderButton();
    // Wait for the access fetch to land before asserting an absence, or this
    // would pass on the loading state and prove nothing.
    await screen.findByText("ready");
    expect(screen.queryByTestId("send-clips-to-editor")).toBeNull();
    expect(screen.queryByTestId("send-clips-refusal-reason")).toBeNull();
  });

  // ⚠️ WAS "NO assigned editor + toggle ON: still no clips, AND IT SAYS WHY",
  // asserting a disabled button plus `SEND_CLIPS_NO_EDITOR_REASON` on screen.
  // Owner, 2026-08-21: *"make sure if theres no editors assigned to creators
  // htey dont see a place to submit clips for videos to be edited across all
  // surfaces"*. Both inputs now behave the same way: GONE, not greyed.
  it("NO assigned editor + toggle ON: GONE, not greyed with a reason (2026-08-21)", async () => {
    stubServer({ hasAssignedEditor: false, autoEditing: true });
    renderButton();
    await screen.findByText("ready");
    expect(screen.queryByTestId("send-clips-to-editor")).toBeNull();
    expect(screen.queryByTestId("send-clips-refusal-reason")).toBeNull();
    expect(screen.queryByText(SEND_CLIPS_NO_EDITOR_REASON)).toBeNull();
  });

  it("NO assigned editor + toggle OFF: nothing at all", async () => {
    stubServer({ hasAssignedEditor: false, autoEditing: false });
    renderButton();
    await screen.findByText("ready");
    expect(screen.queryByTestId("send-clips-to-editor")).toBeNull();
  });
});
