"use client";

/**
 * Visual harness for the REAL `components/posts/SendClipsToEditorButton.tsx`.
 *
 * The point of the fixture is the gate itself. As of 2026-08-21 the server
 * (GET /api/creator/editors.sendClips → lib/editor/editing-access.ts
 * `resolveSendClipsAccess`) allows an ASSIGNED EDITOR and nothing else, so a
 * Lite creator WITH one must see and use this control, and a PRO creator
 * WITHOUT one must see NOTHING AT ALL — not a disabled button, not a reason.
 * One state per load via `?state=`, at BOTH sizes:
 *
 *   size="row"   — the planner TABLE rows (many posts): the BATCH surface.
 *   size="panel" — one post: the slideout, the composer's video step, and the
 *                  post detail (edit) page.
 *
 * Imported, not copied (fidelity level 3 in `e2e/visual/README.md`).
 * `window.fetch` is stubbed for the one endpoint the tree touches; nothing
 * here reaches a real endpoint or a database.
 */
import { useSearchParams } from "next/navigation";
import { ToastProvider } from "@/lib/toast-context";
import { SendClipsAccessProvider } from "@/components/posts/SendClipsAccess";
import { SendClipsToEditorButton } from "@/components/posts/SendClipsToEditorButton";
import { RawClipsArea } from "@/components/posts/RawClipsArea";

type StateKey = "lite-with-editor" | "lite-no-editor" | "paid-no-editor";

const STATES: Record<
  StateKey,
  {
    title: string;
    blurb: string;
    sendClips: {
      allowed: boolean;
      hasAssignedEditor: boolean;
      editorName: string | null;
      label: string;
    };
  }
> = {
  "lite-with-editor": {
    title: "Lite creator WITH an assigned editor",
    blurb: "Allowed regardless of plan. The copy names the editor.",
    sendClips: {
      allowed: true,
      hasAssignedEditor: true,
      editorName: "Priya Raman",
      label: "Send clips to Priya Raman",
    },
  },
  "lite-no-editor": {
    title: "Lite creator WITHOUT an assigned editor",
    blurb:
      "No editor: the control and its card are GONE, not greyed (owner 2026-08-21).",
    sendClips: {
      allowed: false,
      hasAssignedEditor: false,
      editorName: null,
      label: "Upload clips to your editor",
    },
  },
  "paid-no-editor": {
    title: "Pro / Max, no assigned editor",
    blurb:
      "THE 2026-08-21 CHANGE. A plan tier no longer opens this. Same empty result as Lite.",
    sendClips: {
      allowed: false,
      hasAssignedEditor: false,
      editorName: null,
      label: "Upload clips to your editor",
    },
  },
};

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

function installFetchStub(state: StateKey) {
  if (typeof window === "undefined") return;
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : String(input);
    if (url.includes("/api/creator/editors")) {
      return jsonResponse({ orgs: [], sendClips: STATES[state].sendClips });
    }
    return jsonResponse({});
  }) as typeof window.fetch;
}

function Sample({ label, children }: { readonly label: string; readonly children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-themed surface-secondary p-4">
      <p className="mb-3 text-xs font-medium uppercase tracking-wider text-themed-muted">
        {label}
      </p>
      {children}
    </section>
  );
}

export function SendClipsAccessStates() {
  const params = useSearchParams();
  const key = (params.get("state") ?? "lite-with-editor") as StateKey;
  const state = STATES[key] ?? STATES["lite-with-editor"];
  installFetchStub(key in STATES ? key : "lite-with-editor");

  return (
    <ToastProvider>
      <SendClipsAccessProvider>
        <main className="mx-auto max-w-3xl space-y-5 p-6" data-testid="send-clips-harness">
          <header>
            <h1 className="text-lg font-semibold text-themed">{state.title}</h1>
            <p className="mt-1 text-sm text-themed-muted">{state.blurb}</p>
          </header>

          <Sample label="Batch — planner table row">
            <SendClipsToEditorButton
              postId="harness-post-1"
              creativePhase="FILMING"
              hasVideo
            />
          </Sample>

          {/* The REAL card the slide-out wraps this control in. It is here so
              the CONTAINER collapse is judgeable by eye: hiding the button and
              leaving a titled empty box is the hollow shell the 2026-08-21
              instruction rules out. `postId` is omitted on purpose — with one
              the card fetches the post to decide whether editing is finished,
              which this harness has no row for. */}
          <Sample label="Single — the slide-out's Raw clips card, with the control inside">
            <RawClipsArea>
              <SendClipsToEditorButton
                postId="harness-post-2"
                creativePhase="NOT_STARTED"
                hasVideo
                size="panel"
              />
            </RawClipsArea>
          </Sample>

          <Sample label="Single — as the edit page places it, under the file line">
            <div className="rounded-xl border border-themed overflow-hidden">
              <div className="p-3 border-t border-themed">
                <p className="text-xs text-themed-dim truncate">IMG_0094.MOV</p>
                <p className="text-[10px] text-themed-dim mt-0.5">18.4 MB · video/quicktime</p>
              </div>
              <div className="px-3 pb-3">
                <SendClipsToEditorButton
                  postId="harness-post-3"
                  creativePhase="NOT_STARTED"
                  hasVideo
                  size="panel"
                />
              </div>
            </div>
          </Sample>
        </main>
      </SendClipsAccessProvider>
    </ToastProvider>
  );
}
