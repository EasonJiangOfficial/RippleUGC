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
import { render, screen } from "@testing-library/react";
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
 * Pro/Max with NO assignment. The SERVER still allows them (`canUseEditing`
 * admits any Pro-tier plan, and that rule is unchanged), but the UI must NOT
 * offer it — owner 2026-08-18: *"dont gate it to plans gate it to people with
 * assigned editors"*. `canSeeAutoEditingUi` is the narrower client rule.
 */
const PAID_NO_EDITOR: SendClips = {
  allowed: true,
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
    <SendClipsToEditorButton postId="p1" creativePhase="FILMING" hasVideo />
  );
}

function singlePanel() {
  return (
    <SendClipsToEditorButton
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

describe("Lite creator WITHOUT an assigned editor — still locked", () => {
  it("batch: the planner row control is disabled and explains the way in", async () => {
    stubServer(LITE_WITHOUT_EDITOR);
    render(withProvider(batchRow()));
    const button = await control();
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("title")).toBe(SEND_CLIPS_NO_EDITOR_REASON);
  });

  it("single: the panel control is disabled and explains the way in", async () => {
    stubServer(LITE_WITHOUT_EDITOR);
    render(withProvider(singlePanel()));
    const button = await control();
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("title")).toBe(SEND_CLIPS_NO_EDITOR_REASON);
    // VISIBLE, not only a tooltip — a greyed control with no words on screen
    // is the same dead end as rendering nothing.
    expect(
      (await screen.findByTestId("send-clips-refusal-reason")).textContent,
    ).toBe(SEND_CLIPS_NO_EDITOR_REASON);
  });

  it("single: no provider does not accidentally unlock it", async () => {
    stubServer(LITE_WITHOUT_EDITOR);
    render(withoutProvider(singlePanel()));
    expect((await control()).disabled).toBe(true);
  });
});

describe("Pro / Max with NO assigned editor — the UI refuses, the server does not", () => {
  it("batch: painted with the fallback label but DISABLED — there is no editor to send to", async () => {
    stubServer(PAID_NO_EDITOR);
    render(withProvider(batchRow()));
    const button = await control();
    // Still RENDERED — never blank. That is the #1337 defect class.
    expect(button.textContent).toContain("Upload clips to your editor");
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("title")).toBe(SEND_CLIPS_NO_EDITOR_REASON);
  });

  it("single: the plan alone no longer enables it, and the reason says so", async () => {
    stubServer(PAID_NO_EDITOR);
    render(withProvider(singlePanel()));
    expect((await control()).disabled).toBe(true);
    expect(
      (await screen.findByTestId("send-clips-refusal-reason")).textContent,
    ).toBe(SEND_CLIPS_NO_EDITOR_REASON);
  });
});

describe("no video yet — the plan-flow case that used to render NOTHING", () => {
  it("an assigned editor + no clips: painted, disabled, and says to attach first", async () => {
    stubServer(LITE_WITH_EDITOR);
    render(
      withProvider(
        <SendClipsToEditorButton
          postId="p1"
          creativePhase="NOT_STARTED"
          hasVideo={false}
          size="panel"
        />,
      ),
    );
    const button = await control();
    expect(button.disabled).toBe(true);
    expect(
      (await screen.findByTestId("send-clips-refusal-reason")).textContent,
    ).toBe(SEND_CLIPS_NO_VIDEO_REASON);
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
  it("a failed access fetch locks the control rather than guessing", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, json: async () => ({}) })));
    render(withProvider(singlePanel()));
    expect((await control()).disabled).toBe(true);
  });
});
