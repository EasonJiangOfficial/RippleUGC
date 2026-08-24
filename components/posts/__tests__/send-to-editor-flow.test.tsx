// @vitest-environment jsdom
/**
 * The ONE video / SEVERAL videos fork.
 *
 * Owner: a creator with forty clips on their phone has no way to say *these
 * four are one video and those three are another*. N single sends cannot
 * express it; this is the only thing in the product that groups material.
 *
 * The assertions that matter most here are the two that stop a regression
 * rather than describe a feature:
 *
 *   · "One video" must render TODAY'S TREE, untouched. The whole reason the
 *     fork is a wrapper taking `children` is that the single path keeps
 *     working byte for byte; if that stops being true the wrapper has stopped
 *     earning its shape.
 *   · Group 1's files must land on post 1 and group 2's on post 2, never a
 *     shared pool. That is the V2 branch's own `batch-plan-material-groups`
 *     assertion, rehomed onto main's substrate (a draft per group, files
 *     uploaded straight onto that draft, then HAND_OFF).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { SendToEditorFlow } from "@/components/posts/SendToEditorFlow";
import { SendClipsAccessProvider } from "@/components/posts/SendClipsAccess";
import { ClipsHandoffPanel } from "@/components/posts/ClipsHandoffPanel";
import { SendClipsToEditorButton } from "@/components/posts/SendClipsToEditorButton";
import { SEND_CLIPS_NO_EDITOR_REASON } from "@/lib/editor/send-clips-copy";
import { canAdvance } from "@/lib/planner/composer-steps";
import { ToastProvider } from "@/lib/toast-context";

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

/** Every upload the run performed, as (postId, filename). */
const uploads: { postId: string; filename: string }[] = [];

vi.mock("@/lib/upload/edit-asset-upload", () => ({
  uploadEditAssetFile: vi.fn(async (postId: string, file: File) => {
    uploads.push({ postId, filename: file.name });
    return {
      assetId: `a-${file.name}`,
      kind: "VIDEO",
      filename: file.name,
      sizeBytes: file.size,
    };
  }),
  deleteEditAsset: vi.fn(async () => undefined),
  isUploadCancelled: () => false,
}));

interface Editor {
  userId: string;
  name: string | null;
  brandId: string;
}

const SAM: Editor = { userId: "ed-sam", name: "Sam", brandId: "brand-a" };

/** Every request the run made, in order. */
let calls: { url: string; body: unknown }[] = [];
let draftSeq = 0;

function stubServer(editors: Editor[]) {
  calls = [];
  uploads.length = 0;
  draftSeq = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url);
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ url: href, body });

      if (href.includes("/api/creator/editors")) {
        return {
          ok: true,
          json: async () => ({
            orgs: [],
            autoEditing: { enabled: true },
            sendClips: {
              allowed: editors.length > 0,
              hasAssignedEditor: editors.length > 0,
              editorName: editors[0]?.name ?? null,
              label: "Upload clips to your editor",
              editors,
              defaultEditorUserId: editors[0]?.userId ?? null,
            },
          }),
        };
      }
      if (href === "/api/user/plan") {
        // ADMIN's `Infinity` serialises to null, and null means unlimited.
        return { ok: true, json: async () => ({ posts: { today: 0, limit: null } }) };
      }
      if (href === "/api/posts/draft") {
        draftSeq += 1;
        return { ok: true, json: async () => ({ id: `post-${draftSeq}` }) };
      }
      return { ok: true, json: async () => ({ creativePhase: "EDITING" }) };
    }),
  );
}

/** Exactly what the Plan flow's clips step passes today. */
function singleTree() {
  return (
    <ClipsHandoffPanel postId={null}>
      <SendClipsToEditorButton
        postId={null}
        creativePhase="NOT_STARTED"
        hasVideo={false}
        size="panel"
      />
    </ClipsHandoffPanel>
  );
}

function mount(props: { allowBatch?: boolean } = {}) {
  // The provider is what /posts/create mounts, so the fork and the batch panel
  // share ONE access answer. Without it each hook self-fetches and the batch
  // panel can still be on `loading` when the creator presses send.
  return render(
    <ToastProvider>
      <SendClipsAccessProvider>
        <SendToEditorFlow allowBatch={props.allowBatch ?? true} creativePhase="NOT_STARTED">
          {singleTree()}
        </SendToEditorFlow>
      </SendClipsAccessProvider>
    </ToastProvider>,
  );
}

function clip(name: string): File {
  return new File(["x"], name, { type: "video/mp4" });
}

beforeEach(() => stubServer([SAM]));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("the fork", () => {
  it("offers exactly two choices, and 'One video' is today's tree untouched", async () => {
    mount();
    await screen.findByTestId("send-to-editor-flow");

    expect(screen.getAllByRole("radio")).toHaveLength(2);
    expect(screen.getByTestId("send-mode-single")).toHaveAttribute(
      "aria-checked",
      "true",
    );
    // The single path is the EXISTING panel, mounted and unmodified.
    expect(screen.getByTestId("clips-handoff-panel")).toBeTruthy();
    expect(screen.queryByTestId("batch-clips-handoff")).toBeNull();
  });

  it("does not render at all when the surface did not ask for a batch", async () => {
    mount({ allowBatch: false });
    await screen.findByTestId("clips-handoff-panel");
    expect(screen.queryByTestId("send-to-editor-flow")).toBeNull();
    expect(screen.queryByTestId("send-mode-batch")).toBeNull();
  });

  it("DISABLES batch with a visible reason when no editor is assigned, never hides it", async () => {
    stubServer([]);
    mount();
    await screen.findByTestId("send-to-editor-flow");

    const batch = screen.getByTestId("send-mode-batch") as HTMLButtonElement;
    expect(batch).toBeTruthy();
    expect(batch.disabled).toBe(true);
    expect(screen.getByTestId("send-mode-batch-reason").textContent).toBe(
      SEND_CLIPS_NO_EDITOR_REASON,
    );
    // The flow stays finishable in single mode.
    expect(screen.getByTestId("clips-handoff-panel")).toBeTruthy();
  });
});

describe("the batch run", () => {
  it("gives every group its OWN post, and never a shared pool", async () => {
    mount();
    await screen.findByTestId("send-to-editor-flow");
    fireEvent.click(screen.getByTestId("send-mode-batch"));

    const input = screen.getByTestId("batch-file-input");
    fireEvent.change(input, {
      target: { files: [clip("a.mp4"), clip("b.mp4"), clip("c.mp4"), clip("d.mp4"), clip("e.mp4")] },
    });
    expect(screen.getByTestId("batch-staged-count").textContent).toContain("5 files");

    fireEvent.click(screen.getByTestId("batch-to-organise"));
    fireEvent.click(screen.getByTestId("batch-add-group"));

    // a, b, c → video 1; d, e → video 2. The `<select>` is the primary move
    // path because `dragstart` does not exist on the phone the clips came from.
    for (const [name, group] of [
      ["a.mp4", "video-1"],
      ["b.mp4", "video-1"],
      ["c.mp4", "video-1"],
      ["d.mp4", "video-2"],
      ["e.mp4", "video-2"],
    ] as const) {
      fireEvent.change(screen.getByLabelText(`Which video ${name} belongs to`), {
        target: { value: group },
      });
    }

    fireEvent.click(screen.getByTestId("batch-send"));
    await screen.findByTestId("batch-results");

    const drafts = calls.filter((c) => c.url === "/api/posts/draft");
    expect(drafts).toHaveLength(2);

    expect(uploads).toEqual([
      { postId: "post-1", filename: "a.mp4" },
      { postId: "post-1", filename: "b.mp4" },
      { postId: "post-1", filename: "c.mp4" },
      { postId: "post-2", filename: "d.mp4" },
      { postId: "post-2", filename: "e.mp4" },
    ]);

    // One HAND_OFF per group, naming the picked editor, on that group's post.
    const handoffs = calls.filter(
      (c) => (c.body as { footageAction?: string } | null)?.footageAction === "HAND_OFF",
    );
    expect(handoffs.map((h) => h.url)).toEqual(["/api/posts/post-1", "/api/posts/post-2"]);
    for (const h of handoffs) {
      expect((h.body as { handOffEditorUserId?: string }).handOffEditorUserId).toBe(
        "ed-sam",
      );
    }
    expect(screen.getByTestId("batch-summary").textContent).toContain("2 videos sent");
  });

  it("refuses to send while a group is empty, rather than creating a blank post", async () => {
    mount();
    await screen.findByTestId("send-to-editor-flow");
    fireEvent.click(screen.getByTestId("send-mode-batch"));

    fireEvent.change(screen.getByTestId("batch-file-input"), {
      target: { files: [clip("only.mp4")] },
    });
    fireEvent.click(screen.getByTestId("batch-to-organise"));
    fireEvent.click(screen.getByTestId("batch-add-group"));
    fireEvent.change(screen.getByLabelText("Which video only.mp4 belongs to"), {
      target: { value: "video-1" },
    });

    expect((screen.getByTestId("batch-send") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("batch-blocked-reason").textContent).toContain(
      "Every video needs at least one file",
    );
    expect(calls.some((c) => c.url === "/api/posts/draft")).toBe(false);
  });

  it("a mid-run failure is THAT group's outcome, and the rest still send", async () => {
    mount();
    await screen.findByTestId("send-to-editor-flow");
    fireEvent.click(screen.getByTestId("send-mode-batch"));

    fireEvent.change(screen.getByTestId("batch-file-input"), {
      target: { files: [clip("one.mp4"), clip("two.mp4")] },
    });
    fireEvent.click(screen.getByTestId("batch-to-organise"));
    fireEvent.click(screen.getByTestId("batch-add-group"));
    fireEvent.change(screen.getByLabelText("Which video one.mp4 belongs to"), {
      target: { value: "video-1" },
    });
    fireEvent.change(screen.getByLabelText("Which video two.mp4 belongs to"), {
      target: { value: "video-2" },
    });

    // The FIRST hand-off is refused. The second must still be attempted.
    let handoffs = 0;
    const inner = globalThis.fetch as unknown as (
      u: RequestInfo | URL,
      i?: RequestInit,
    ) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;
    vi.stubGlobal("fetch", async (u: RequestInfo | URL, i?: RequestInit) => {
      const body = i?.body ? JSON.parse(String(i.body)) : null;
      if (body?.footageAction === "HAND_OFF") {
        handoffs += 1;
        calls.push({ url: String(u), body });
        if (handoffs === 1) {
          return { ok: false, json: async () => ({ error: "Upgrade to Pro or Max" }) };
        }
        return { ok: true, json: async () => ({ creativePhase: "EDITING" }) };
      }
      return inner(u, i);
    });

    fireEvent.click(screen.getByTestId("batch-send"));
    await screen.findByTestId("batch-results");

    expect(handoffs).toBe(2);
    expect(screen.getByTestId("batch-result-video-1").textContent).toContain(
      "Upgrade to Pro or Max",
    );
    expect(screen.getByTestId("batch-result-video-2").textContent).toContain(
      "sent to your editor",
    );
    expect(screen.getByTestId("batch-summary").textContent).toBe("1 sent, 1 not sent.");
    // And the retry offers only the one that can succeed on a second press.
    expect(screen.getByTestId("batch-retry")).toBeTruthy();
  });

  it("a retry re-sends only the failures, and re-uploads nothing", async () => {
    mount();
    await screen.findByTestId("send-to-editor-flow");
    fireEvent.click(screen.getByTestId("send-mode-batch"));

    fireEvent.change(screen.getByTestId("batch-file-input"), {
      target: { files: [clip("one.mp4"), clip("two.mp4")] },
    });
    fireEvent.click(screen.getByTestId("batch-to-organise"));
    fireEvent.click(screen.getByTestId("batch-add-group"));
    fireEvent.change(screen.getByLabelText("Which video one.mp4 belongs to"), {
      target: { value: "video-1" },
    });
    fireEvent.change(screen.getByLabelText("Which video two.mp4 belongs to"), {
      target: { value: "video-2" },
    });

    let handoffs = 0;
    const inner = globalThis.fetch as unknown as (
      u: RequestInfo | URL,
      i?: RequestInit,
    ) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;
    vi.stubGlobal("fetch", async (u: RequestInfo | URL, i?: RequestInit) => {
      const body = i?.body ? JSON.parse(String(i.body)) : null;
      if (body?.footageAction === "HAND_OFF") {
        handoffs += 1;
        calls.push({ url: String(u), body });
        if (handoffs === 1) return { ok: false, json: async () => ({ error: "nope" }) };
        return { ok: true, json: async () => ({ creativePhase: "EDITING" }) };
      }
      return inner(u, i);
    });

    fireEvent.click(screen.getByTestId("batch-send"));
    await screen.findByTestId("batch-results");

    const draftsBefore = calls.filter((c) => c.url === "/api/posts/draft").length;
    const uploadsBefore = uploads.length;

    fireEvent.click(screen.getByTestId("batch-retry"));
    await waitFor(() =>
      expect(screen.getByTestId("batch-summary").textContent).toBe(
        "2 videos sent to your editor.",
      ),
    );

    // The row already exists and the file is already on it, so neither is
    // repeated. Only the step that failed runs again.
    expect(calls.filter((c) => c.url === "/api/posts/draft").length).toBe(draftsBefore);
    expect(uploads.length).toBe(uploadsBefore);
    expect(handoffs).toBe(3);
  });
});

/**
 * Source-level, because these are structural facts no render can reach: WHICH
 * surfaces are allowed to offer a batch at all.
 */
describe("where the fork is mounted", () => {
  const src = (rel: string) => readFileSync(resolve(rel), "utf8");

  it("the existing-post slide-out branch has no fork", () => {
    const t = src("components/posts/PlannerSlideout.tsx");
    // Exactly one mount, and it is the blank-draft create form. Batch mints
    // NEW posts, so there is nothing to batch onto a row that already exists.
    expect(t.match(/<SendToEditorFlow\b/g) ?? []).toHaveLength(1);
    const fork = t.indexOf("<SendToEditorFlow");
    const existingBranch = t.indexOf("<RawClipsArea postId={existingPost.id}>");
    expect(existingBranch).toBeGreaterThan(-1);
    expect(fork).toBeGreaterThan(existingBranch);
  });

  it("the Plan flow's clips step gets one, and the Post flow's video step does not", () => {
    const t = src("components/posts/composer/NewVideoComposer.tsx");
    const clipsStep = t.slice(t.indexOf('testId="composer-clips-step-area"'));
    expect(clipsStep.slice(0, clipsStep.indexOf("</UploadArea>"))).toContain(
      "<SendToEditorFlow",
    );
    const postStep = t.slice(
      t.indexOf('testId="composer-final-video-area"'),
      t.indexOf('testId="composer-clips-step-area"'),
    );
    expect(postStep).not.toContain("SendToEditorFlow");
  });

  it("the clips step still never blocks the creator from moving on", () => {
    // The step exists to OFFER the hand-off, never to require it. A batch that
    // turned it into a gate would strand every creator who does not use one.
    expect(canAdvance("clips", {} as never)).toBe(true);
  });
});
