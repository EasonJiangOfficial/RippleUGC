// @vitest-environment jsdom
/**
 * "Upload clips" must ALREADY work in the post planner slide-out, for Pro and
 * for Max, on a single existing post AND on a blank draft (the plan flow).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY THIS FILE EXISTS.
 *
 * `__tests__/components/send-clips-surfaces.guard.test.ts` only greps each
 * surface's SOURCE for the string "SendClipsToEditorButton", and
 * `send-clips-assigned-editor-gate.test.tsx` mounts the control on its own.
 * Neither can see the failure mode that actually shipped: the control mounted
 * but painted NOTHING, because it returns `null` while access is loading. A
 * surface can also keep the import and lose the render, or re-gate it behind
 * some local condition, and both files stay green.
 *
 * So these tests mount the REAL `PlannerSlideout` and assert the control is in
 * the document, with the copy the creator reads. Deliberately WITHOUT
 * `SendClipsAccessProvider` in most cases: /posts/create does mount one, but
 * the control must not depend on it (that dependency is exactly what went
 * blank on the post detail page).
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import { SendClipsAccessProvider } from "@/components/posts/SendClipsAccess";
import { FootageWorkflowActions } from "@/components/posts/FootageWorkflowActions";
import {
  SEND_CLIPS_FALLBACK_LABEL,
  SEND_CLIPS_NO_EDITOR_REASON,
  SEND_CLIPS_NO_VIDEO_REASON,
} from "@/lib/editor/send-clips-copy";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { id: "user-1", email: "u@example.com" } },
    status: "authenticated",
  }),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));

vi.mock("next/dynamic", () => ({
  default: () => {
    const DynamicStub = () => null;
    return DynamicStub;
  },
}));

vi.mock("@/components/campaigns/InspirationSection", () => ({
  InspirationSection: () => null,
}));

vi.mock("@/components/posts/ReferenceVideoViewer", () => ({
  ReferenceVideoViewer: ({ onUnlink }: { onUnlink: () => Promise<boolean> }) => (
    <button type="button" onClick={() => void onUnlink()}>Remove reference fixture</button>
  ),
}));

class FakeEventSource {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close(): void {}
}

const TARGET = {
  id: "t-1",
  status: "SCHEDULED",
  publishedAt: null,
  viewCount: null,
  platformPostId: null,
  connectedAccount: { id: "acc-ig-1", platform: "INSTAGRAM", username: "iggy" },
  metrics: null,
};

const VIDEO = { id: "vid-1", filename: "morning-routine-raw.mp4" };

function makePost(overrides: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    description: "Morning routine w/ the new serum",
    script: null,
    hashtags: null,
    status: "SCHEDULED",
    // The phase the hand-off is offered in.
    creativePhase: "FILMING",
    editorState: "NOT_STARTED",
    footageApprovedAt: null,
    rejectionReason: null,
    reviewFeedback: null,
    reviewDecidedVia: null,
    reviewDecidedAt: null,
    approvalDecision: null,
    isBrandSponsored: false,
    scheduledAt: "2026-06-10T12:00:00.000Z",
    createdAt: "2026-06-09T12:00:00.000Z",
    warmupScheduled: false,
    video: VIDEO,
    referenceVideoId: "ref-1",
    videoUrl: null,
    campaign: {
      id: "camp-1",
      name: "Personal Brand",
      color: "#3b82f6",
      brandId: null,
    },
    creatorRequireApproval: false,
    targets: [TARGET],
    totalViews: 0,
    revenue: null,
    logs: [],
    reviewLink: { state: "NONE" as const, url: null, expiresAt: null },
    ...overrides,
  };
}

interface SendClips {
  allowed: boolean;
  hasAssignedEditor: boolean;
  editorName: string | null;
  label: string;
}

/**
 * Pro / Max with no assignment yet. As of 2026-08-21 the SERVER refuses them
 * too (`canUseEditing` reads the assignment only), and the slide-out renders
 * NOTHING: owner, *"make sure if theres no editors assigned to creators htey
 * dont see a place to submit clips for videos to be edited across all
 * surfaces"*.
 */
const PAID_NO_EDITOR: SendClips = {
  allowed: false,
  hasAssignedEditor: false,
  editorName: null,
  label: SEND_CLIPS_FALLBACK_LABEL,
};

/** Max with an org-assigned editor: named copy. */
const WITH_EDITOR: SendClips = {
  allowed: true,
  hasAssignedEditor: true,
  editorName: "Priya",
  label: "Send clips to Priya",
};

/** The one locked case: Lite, no assignment. */
const LOCKED: SendClips = {
  allowed: false,
  hasAssignedEditor: false,
  editorName: null,
  label: SEND_CLIPS_FALLBACK_LABEL,
};

function stubFetch(
  post: Record<string, unknown>,
  sendClips: SendClips,
  /** Hang the upload endpoints, so the in-flight window stays observable. */
  stallUploads = false,
) {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : String(input);
      if (url.includes("/api/creator/editors")) {
        return { ok: true, json: async () => ({ orgs: [], sendClips }) };
      }
      if (url.includes("/api/posts/post-1")) {
        return { ok: true, json: async () => post };
      }
      if (stallUploads && url.includes("/api/videos/")) {
        return new Promise(() => {});
      }
      return { ok: true, json: async () => ({}) };
    }),
  );
}

function slideoutProps(over: Record<string, unknown> = {}) {
  return {
    open: true,
    onClose: vi.fn(),
    campaignId: "camp-1",
    campaignName: "Personal Brand",
    campaignColor: "#3b82f6",
    campaignAccounts: [],
    prefillDate: "2026-06-09",
    onPostCreated: vi.fn(),
    existingPostId: "post-1",
    ...over,
  } as React.ComponentProps<typeof PlannerSlideout>;
}

async function control(): Promise<HTMLButtonElement> {
  return (await screen.findByTestId(
    "send-clips-to-editor",
  )) as HTMLButtonElement;
}

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

/**
 * ⚠️ The two no-editor cases below were REWRITTEN 2026-08-21. They used to
 * assert a painted, disabled control with `SEND_CLIPS_NO_EDITOR_REASON` beside
 * it. The owner replaced "explain the refusal" with "do not show it": a greyed
 * control is still something the creator sees. The WHOLE CARD goes with it —
 * `RawClipsArea` collapses rather than leaving a titled empty box — so the
 * heading is asserted absent too.
 */
async function expectNoClipsSurface() {
  await waitFor(() => {
    expect(screen.queryByTestId("send-clips-to-editor")).toBeNull();
  });
  // 2026-08-31: this testid now marks a VISUALLY HIDDEN node (the owner had
  // the grey sentence removed from the layout; `aria-describedby` keeps it for
  // screen readers). So `null` here still means what it always meant — the
  // whole surface is absent, not merely unstyled.
  expect(screen.queryByTestId("send-clips-refusal-reason")).toBeNull();
  // The collapsed container: no hollow "Raw clips for your editor" shell.
  expect(screen.queryByTestId("raw-clips-area")).toBeNull();
  expect(screen.queryByText(SEND_CLIPS_NO_EDITOR_REASON)).toBeNull();
}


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

describe("post planner slide-out — single existing post", () => {
  it.each([false, true])("disables Send immediately after unlinking a saved reference (targetless=%s)", async (targetless) => {
    stubFetch(makePost({
      ...(targetless ? { targets: [] } : {}),
      referenceVideoType: "TREND_VIDEO",
      referenceVideoSnapshot: { title: "Saved reference", platform: "TIKTOK", createdAt: "2026-10-19T00:00:00Z" },
    }), WITH_EDITOR);
    render(<PlannerSlideout {...slideoutProps()} />);
    const button = await control();
    expect(button).toBeEnabled();
    fireEvent.click(await screen.findByRole("button", { name: /Saved reference/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove reference fixture" }));
    await waitFor(() => expect(button).toBeDisabled());
    expect(screen.getByTestId("send-clips-reference-missing")).toBeVisible();
    expect(screen.queryByRole("button", { name: /Saved reference/ })).toBeNull();
  });
  it("hides editor handoff for a scheduled final video", async () => {
    stubFetch(makePost({ videoId: VIDEO.id }), WITH_EDITOR);
    render(<PlannerSlideout {...slideoutProps()} />);
    await screen.findByText(VIDEO.filename);
    await expectNoClipsSurface();
  });

  it("PRO/MAX with no editor: no control AND no raw-clips card (2026-08-21)", async () => {
    stubFetch(makePost(), PAID_NO_EDITOR);
    render(<PlannerSlideout {...slideoutProps()} />);
    await expectNoClipsSurface();
  });

  it("names the assigned editor, with the space intact", async () => {
    stubFetch(makePost(), WITH_EDITOR);
    render(<PlannerSlideout {...slideoutProps()} />);

    const button = await control();
    expect(button.disabled).toBe(false);
    const input = (await screen.findByLabelText(
      "Choose multiple files",
    )) as HTMLInputElement;
    expect(input.multiple).toBe(true);
    // "clips toPriya" is the production-build whitespace collapse this asserts
    // against: the space is part of the string, never JSX adjacency.
    expect(button.textContent).toContain("Send clips to Priya");
  });

  it("renders identically inside SendClipsAccessProvider (what /posts/create mounts)", async () => {
    stubFetch(makePost(), WITH_EDITOR);
    render(
      <SendClipsAccessProvider>
        <PlannerSlideout {...slideoutProps()} />
      </SendClipsAccessProvider>,
    );

    const button = await control();
    expect(button.disabled).toBe(false);
    expect(button.textContent).toContain("Send clips to Priya");
  });

  // WAS "locked creators still SEE it, disabled, with the way in — never
  // blank". Blank is now the requirement, not the defect.
  it("a Lite creator with no editor sees no clips surface at all", async () => {
    stubFetch(makePost(), LOCKED);
    render(<PlannerSlideout {...slideoutProps()} />);
    await expectNoClipsSurface();
  });

  it("THE OWNER'S BUG: a planned row with NO video still shows the control", async () => {
    // A row created by the PLAN path has targets and no video — the Plan flow
    // has no video step (lib/planner/composer-steps.ts). It renders through
    // `renderExistingPost`, where the control used to be gated on
    // `existingPost.video` and therefore vanished for exactly this creator.
    stubFetch(makePost({ video: null }), WITH_EDITOR);
    render(<PlannerSlideout {...slideoutProps()} />);

    const button = await control();
    expect(button.textContent).toContain("Send clips to Priya");
    expect(button.disabled).toBe(true);
    await expectRefusalHiddenButAnnounced(button);
  });
});

describe("post planner slide-out — blank draft (the plan flow)", () => {
  it("the create form offers it once the draft has a video and reference", async () => {
    // targets: [] is `isBlankDraftMode`, which renders the create form rather
    // than the existing-post panel. The video is already on the draft
    // (early-attach), so the control has something to hand off.
    stubFetch(makePost({ targets: [], referenceVideoId: "ref-1" }), WITH_EDITOR);
    render(<PlannerSlideout {...slideoutProps()} />);

    const button = await control();
    expect(button.disabled).toBe(false);
    expect(button.textContent).toContain("Send clips to Priya");
  });

  it("shows a visible reference cue and blocks send when the draft has clips but no reference", async () => {
    stubFetch(makePost({ targets: [], referenceVideoId: null }), WITH_EDITOR);
    render(<PlannerSlideout {...slideoutProps()} />);
    const button = await control();
    expect(button.disabled).toBe(true);
    expect(screen.getByTestId("send-clips-reference-missing")).toHaveTextContent("Add a reference video");
  });

  it("a blank draft with NO video shows the control DISABLED, not absent", async () => {
    stubFetch(makePost({ targets: [], video: null }), WITH_EDITOR);
    render(<PlannerSlideout {...slideoutProps()} />);

    await screen.findByText("Personal Brand");
    const button = await control();
    // Still refuses the hand-off — there is nothing to hand off — but says so.
    expect(button.disabled).toBe(true);
    await expectRefusalHiddenButAnnounced(button);
  });

  it("a file that is still uploading is not yet something to hand off", async () => {
    // `handleBlankDraftFileUpload` sets `file` and clears `persistedVideoId`
    // before the transfer, so gating on `file` painted an enabled control for
    // the whole upload — and pressing it PATCHed HAND_OFF against a draft with
    // no video, which the server can only reject.
    stubFetch(makePost({ targets: [], video: null }), WITH_EDITOR, true);
    render(<PlannerSlideout {...slideoutProps()} />);
    await screen.findByText("Personal Brand");

    // The slide-out renders through a portal, so query the document, not the
    // RTL container.
    const input = document.body.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    expect(input).not.toBeNull();
    fireEvent.change(input, {
      target: { files: [new File(["x"], "clip.mp4", { type: "video/mp4" })] },
    });

    // The upload is hung, so this is the real in-flight state: a picked file,
    // no video id on the draft yet.
    await waitFor(() => {
      expect(screen.getByText(/Uploading|%/)).toBeInTheDocument();
    });
    // #1340's rule survives: an in-flight file is NOT a hand-off. What changed
    // is that the refusal is announced instead of the control disappearing.
    const inFlightButton = await control();
    expect(inFlightButton.disabled).toBe(true);
    await expectRefusalHiddenButAnnounced(inFlightButton);
  });
});

/**
 * ── THE ROW NO LONGER CARRIES THE HAND-OFF ────────────────────────────────
 *
 * Owner, 2026-08-19, on a screenshot of the pill inside a planner row:
 * *"remove this from post planner rows"*. These tests used to assert the
 * opposite. They are inverted deliberately, not deleted, because the row is
 * exactly where the control kept reappearing and a silent absence is how it
 * would come back.
 *
 * Every OTHER surface still carries it, and the tests above this line are the
 * ones that prove that — the slide-out for a single post and for a blank
 * draft. Nothing about `hasVideo` gating was re-introduced.
 */
describe("planner table rows — the hand-off is NOT here any more", () => {
  it("a row in FILMING with a video renders nothing", async () => {
    stubFetch(makePost(), WITH_EDITOR);
    const { container } = render(
      <FootageWorkflowActions creativePhase="FILMING" />,
    );

    await waitFor(() => expect(container.textContent).toBe(""));
    expect(screen.queryByTestId("send-clips-to-editor")).toBeNull();
    expect(screen.queryByTestId("send-clips-editor-picker")).toBeNull();
  });

  it("a NOT_STARTED row renders nothing either", async () => {
    stubFetch(makePost(), WITH_EDITOR);
    const { container } = render(
      <FootageWorkflowActions creativePhase="NOT_STARTED" />,
    );

    await waitFor(() => expect(container.textContent).toBe(""));
  });

  it("a DELIVERED cut is STATED on the row, never acted on there", async () => {
    // Owner, 2026-08-28: *"Review this edit should not be something that pops
    // up in the post plan a row"*. The row says the post is held; opening it is
    // how the creator reaches the accept / request-changes decision, which
    // still lives only in EditorDeliveryCard.
    stubFetch(makePost(), WITH_EDITOR);
    render(
      <FootageWorkflowActions
        creativePhase="FEEDBACK"
        videoId="raw-1"
        editedVideoId="cut-1"
      />,
    );

    expect(await screen.findByTestId("row-delivery-hold-note")).toBeTruthy();
    expect(screen.queryByText("Review the edit")).toBeNull();
  });
});
