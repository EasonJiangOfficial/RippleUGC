// @vitest-environment jsdom
/**
 * "An assigned editor unlocks it, REGARDLESS OF PLAN."
 *
 * The server is the authority (lib/editor/editing-access.ts
 * `resolveSendClipsAccess`, surfaced as GET /api/creator/editors.sendClips).
 * These tests pin that the SHARED control agrees with it on every surface and
 * never re-derives eligibility from a plan string:
 *
 *   - size="row"   — the planner TABLE rows (many posts at once, via
 *                    FootageWorkflowActions): the BATCH surface.
 *   - size="panel" — one post: the slideout, the New video composer's video
 *                    step (post AND plan paths) and the post detail page.
 *
 * The no-provider case is the post detail page: it renders the control outside
 * SendClipsAccessProvider, and before the hook learned to fetch for itself
 * that surface sat on `loading` forever and rendered NOTHING for everyone.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { SendClipsToEditorButton } from "@/components/posts/SendClipsToEditorButton";
import { SendClipsAccessProvider } from "@/components/posts/SendClipsAccess";
import {
  SEND_CLIPS_NO_EDITOR_REASON,
  SEND_CLIPS_NO_VIDEO_REASON,
} from "@/lib/editor/send-clips-copy";
import { ToastProvider } from "@/lib/toast-context";

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

interface SendClips {
  allowed: boolean;
  hasAssignedEditor: boolean;
  editorName: string | null;
  label: string;
}

/** What the server answers for this creator. The ONLY input to the gate. */
function stubServer(sendClips: SendClips) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes("/api/creator/editors")) {
        return { ok: true, json: async () => ({ orgs: [], sendClips }) };
      }
      return { ok: true, json: async () => ({}) };
    }),
  );
}

/** A Lite (FREE) creator whose org assigned them an editor named Sam. */
const LITE_WITH_EDITOR: SendClips = {
  allowed: true,
  hasAssignedEditor: true,
  editorName: "Sam",
  label: "Send clips to Sam",
};

/** A Lite (FREE) creator with no assignment — the one locked case. */
const LITE_WITHOUT_EDITOR: SendClips = {
  allowed: false,
  hasAssignedEditor: false,
  editorName: null,
  label: "Upload clips to your editor",
};

/**
 * Pro/Max with NO assignment. As of 2026-08-21 the SERVER refuses them too
 * (`canUseEditing` no longer admits a plan tier), so `allowed` is false in the
 * payload as well. Either way the control must be ABSENT — owner: *"make sure
 * if theres no editors assigned to creators htey dont see a place to submit
 * clips for videos to be edited across all surfaces"*.
 */
const PAID_NO_EDITOR: SendClips = {
  allowed: false,
  hasAssignedEditor: false,
  editorName: null,
  label: "Upload clips to your editor",
};

function withProvider(ui: ReactNode) {
  return (
    <ToastProvider>
      <SendClipsAccessProvider>{ui}</SendClipsAccessProvider>
    </ToastProvider>
  );
}

/** The post detail page shape: no provider above the control. */
function withoutProvider(ui: ReactNode) {
  return <ToastProvider>{ui}</ToastProvider>;
}

function batchRow() {
  return (
    <SendClipsToEditorButton referenceVideoId="ref-1" postId="p1" creativePhase="FILMING" hasVideo />
  );
}

function singlePanel() {
  return (
    <SendClipsToEditorButton
          referenceVideoId="ref-1"
      postId="p1"
      creativePhase="FILMING"
      hasVideo
      size="panel"
    />
  );
}

async function control(): Promise<HTMLButtonElement> {
  return (await screen.findByTestId("send-clips-to-editor")) as HTMLButtonElement;
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});


/**
 * ── THE REFUSAL AFTER 2026-08-31: OFF SCREEN, STILL ANNOUNCED ─────────────
 *
 * These used to assert the sentence was VISIBLE under the button. The owner
 * screenshotted that grey line and asked for it gone, so the assertion moved
 * rather than went away: the sentence must still be in the DOM, visually
 * hidden (`sr-only`), and wired to the disabled control with
 * `aria-describedby` so a screen reader still reads it — plus `title` for the
 * pointer. A test that merely stopped checking would be a guard switched off,
 * and the button staying DISABLED is still the load-bearing half.
 */
async function expectRefusalHiddenButAnnounced(button: HTMLElement) {
  const node = await screen.findByTestId("send-clips-refusal-reason");
  expect(node.textContent).toBe(SEND_CLIPS_NO_VIDEO_REASON);
  expect(node.className).toContain("sr-only");
  expect(node.id).toBeTruthy();
  expect(button.getAttribute("aria-describedby")).toBe(node.id);
  expect(button.getAttribute("title")).toBe(SEND_CLIPS_NO_VIDEO_REASON);
}

describe("Lite creator WITH an assigned editor — unlocked regardless of plan", () => {
  it("batch: the planner row control is visible and enabled, named for the editor", async () => {
    stubServer(LITE_WITH_EDITOR);
    render(withProvider(batchRow()));
    const button = await control();
    expect(button.disabled).toBe(false);
    expect(button.textContent).toContain("Send clips to Sam");
    expect(button.getAttribute("title")).toBeNull();
  });

  it("single: the panel control is visible and enabled, named for the editor", async () => {
    stubServer(LITE_WITH_EDITOR);
    render(withProvider(singlePanel()));
    const button = await control();
    expect(button.disabled).toBe(false);
    expect(button.textContent).toContain("Send clips to Sam");
  });

  it("single: it works with NO provider mounted (the post detail page)", async () => {
    stubServer(LITE_WITH_EDITOR);
    render(withoutProvider(singlePanel()));
    const button = await control();
    expect(button.disabled).toBe(false);
    expect(button.textContent).toContain("Send clips to Sam");
  });

  it("batch: it works with NO provider mounted", async () => {
    stubServer(LITE_WITH_EDITOR);
    render(withoutProvider(batchRow()));
    expect((await control()).disabled).toBe(false);
  });
});

/**
 * ⚠️ REWRITTEN 2026-08-21. Both describes below used to assert a DISABLED
 * control carrying `SEND_CLIPS_NO_EDITOR_REASON` as visible text, under the
 * 2026-08-18 rule *"a refused creator still sees the control and is told why"*.
 * The owner superseded it: *"make sure if theres no editors assigned to
 * creators htey dont see a place to submit clips for videos to be edited
 * across all surfaces"*. "dont see" is ABSENT FROM THE DOM, so that is what is
 * pinned now. A greyed control with a sentence beside it would pass the old
 * assertions and fail the instruction.
 */
async function expectNoControl() {
  // Wait for the access fetch to land, so this cannot pass on the loading tick.
  await waitFor(() => {
    expect(fetch).toHaveBeenCalled();
  });
  await waitFor(() => {
    expect(screen.queryByTestId("send-clips-to-editor")).toBeNull();
  });
  // 2026-08-31: this testid now marks a VISUALLY HIDDEN node (the owner had
  // the grey sentence removed from the layout; `aria-describedby` keeps it for
  // screen readers). So `null` here still means what it always meant — the
  // whole surface is absent, not merely unstyled.
  expect(screen.queryByTestId("send-clips-refusal-reason")).toBeNull();
  expect(screen.queryByText(SEND_CLIPS_NO_EDITOR_REASON)).toBeNull();
}

describe("Lite creator WITHOUT an assigned editor — the control is ABSENT", () => {
  it("batch: the planner row renders no control at all, not a disabled one", async () => {
    stubServer(LITE_WITHOUT_EDITOR);
    render(withProvider(batchRow()));
    await expectNoControl();
  });

  it("single: the panel renders no control and no refusal sentence", async () => {
    stubServer(LITE_WITHOUT_EDITOR);
    render(withProvider(singlePanel()));
    await expectNoControl();
  });

  it("single: no provider does not accidentally render it", async () => {
    stubServer(LITE_WITHOUT_EDITOR);
    render(withoutProvider(singlePanel()));
    await expectNoControl();
  });
});

describe("PRO / MAX with NO assigned editor — refused by the UI AND the server", () => {
  // This pair IS the 2026-08-21 behaviour change. It used to render a
  // fallback-labelled DISABLED button; the plan no longer buys anything.
  it("batch: a PRO creator with no editor sees no planner-row control", async () => {
    stubServer(PAID_NO_EDITOR);
    render(withProvider(batchRow()));
    await expectNoControl();
  });

  it("single: a PRO creator with no editor sees no panel control", async () => {
    stubServer(PAID_NO_EDITOR);
    render(withProvider(singlePanel()));
    await expectNoControl();
  });

  it("the payload the server sends for this creator is itself a refusal", () => {
    // `canUseEditing` is the single authority and it now reads the assignment
    // only, so `allowed` and `hasAssignedEditor` can no longer disagree.
    expect(PAID_NO_EDITOR.allowed).toBe(false);
    expect(PAID_NO_EDITOR.hasAssignedEditor).toBe(false);
  });
});

describe("no video yet — the plan-flow case that used to render NOTHING", () => {
  it("an assigned editor + no clips: painted, disabled, and says to attach first", async () => {
    stubServer(LITE_WITH_EDITOR);
    render(
      withProvider(
        <SendClipsToEditorButton
          referenceVideoId="ref-1"
          postId="p1"
          creativePhase="NOT_STARTED"
          hasVideo={false}
          size="panel"
        />,
      ),
    );
    const button = await control();
    expect(button.disabled).toBe(true);
    await expectRefusalHiddenButAnnounced(button);
  });

  it("the label keeps its spaces — never \"clips toSam\"", async () => {
    stubServer(LITE_WITH_EDITOR);
    render(withProvider(singlePanel()));
    const button = await control();
    expect(button.textContent).toContain("Send clips to Sam");
    expect(button.textContent).not.toMatch(/clips to\S/);
  });
});

describe("the server is the only authority", () => {
  it("a failed access fetch hides the control rather than guessing", async () => {
    // WAS "locks the control": it asserted a disabled button. Failing closed is
    // unchanged, but failing closed now means rendering nothing.
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, json: async () => ({}) })));
    render(withProvider(singlePanel()));
    await expectNoControl();
  });
});
