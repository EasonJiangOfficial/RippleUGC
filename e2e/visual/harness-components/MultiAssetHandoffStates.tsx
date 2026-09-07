"use client";

/**
 * Visual harness for the MULTI-FILE editor hand-off (2026-08-19).
 *
 * Owner: *"for editing people are going to upload multiple clips, videos,
 * images, sounds"* and *"theres not even an option to drag files to upload to
 * send to editor"*. Every state below is only judgeable by eye, and several of
 * them (mid-upload, an over-cap refusal) cannot be reached by hand without
 * really pushing a gigabyte at S3.
 *
 *   ?state=empty        — the drop zone with nothing attached, toggle ON.
 *   ?state=dragging     — the drag-hover state, held open.
 *   ?state=uploading    — several mixed files at once, mid transfer.
 *   ?state=refused      — the over-cap refusal, with the list that caused it.
 *   ?state=toggle-off   — the same panel with sending switched off.
 *   ?state=editor       — what the EDITOR sees: every asset, each with a
 *                         download.
 *   ?state=two-editors  — the SAME panel for a creator assigned in two orgs at
 *                         once: the picker appears and the button follows it.
 *   ?state=no-editor    — nothing assigned: no picker, the disabled control
 *                         with its visible reason.
 *   ?state=awaiting     — the clips are GONE. The whole section is the
 *                         "Awaiting final video" card, nobody has taken the
 *                         job yet, and Cancel job is the one action left
 *                         (owner, 2026-08-27).
 *   ?state=awaiting-claimed
 *                       — the same card once an editor has taken it: a
 *                         delivery deadline, and NO cancel, because the
 *                         server's CAS is AVAILABLE-only.
 *
 * REAL components, imported not copied (fidelity level 3, e2e/visual/README).
 * `window.fetch` is stubbed; nothing here reaches a database or S3.
 */
import { useSearchParams } from "next/navigation";
import { ToastProvider } from "@/lib/toast-context";
import { SendClipsAccessProvider } from "@/components/posts/SendClipsAccess";
import { RawClipsArea } from "@/components/posts/RawClipsArea";
import { SendClipsToEditorButton } from "@/components/posts/SendClipsToEditorButton";
import { EditorClipAssets } from "@/components/editor/EditorClipAssets";
import { formatBytes, MAX_EDIT_ASSET_TOTAL_BYTES } from "@/lib/editing/edit-assets";

type StateKey =
  | "empty"
  | "dragging"
  | "uploading"
  | "refused"
  | "toggle-off"
  | "editor"
  | "two-editors"
  | "no-editor"
  | "awaiting"
  | "awaiting-claimed";

const POST_ID = "harness-post-multi-asset";
const PRIYA = { userId: "ed-priya", name: "Priya Raman", brandId: "brand-a" };
const MARCUS = { userId: "ed-marcus", name: "Marcus Hale", brandId: "brand-b" };

const EDITOR_ACCESS = {
  allowed: true,
  hasAssignedEditor: true,
  editorName: "Priya Raman",
  label: "Send clips to Priya Raman",
  editors: [PRIYA],
  defaultEditorUserId: PRIYA.userId,
};

/** A creator assigned in TWO orgs at once — the picker case. */
const TWO_ORG_ACCESS = {
  ...EDITOR_ACCESS,
  editors: [PRIYA, MARCUS],
};

/** Nothing assigned — the disabled control, unchanged by the picker work. */
const NO_EDITOR_ACCESS = {
  allowed: false,
  hasAssignedEditor: false,
  editorName: null,
  label: "Upload clips to your editor",
  editors: [],
  defaultEditorUserId: null,
};

function jsonResponse(body: unknown, status = 200): Response {
  const text = JSON.stringify(body);
  return {
    ok: status < 400,
    status,
    json: async () => body,
    text: async () => text,
  } as unknown as Response;
}

/**
 * Stub ONLY the access endpoint. Everything under `/edit-assets` is left to the
 * real `fetch` on purpose, so the screenshot driver can intercept it with
 * Playwright routing and produce genuine mid-upload and over-cap states rather
 * than a component pretending to be in them.
 */
function accessFor(key: StateKey) {
  if (key === "two-editors") return TWO_ORG_ACCESS;
  if (key === "no-editor") return NO_EDITOR_ACCESS;
  return EDITOR_ACCESS;
}

/**
 * The awaiting states are SERVER states, so the harness supplies them the only
 * way the component accepts them: as the two reads `useAwaitingEditor` makes.
 * Nothing is faked inside the component — this is the real card rendering the
 * real answer, which is the whole point of a level-3 harness.
 */
function awaitingRequest(key: StateKey) {
  const claimed = key === "awaiting-claimed";
  return {
    id: "er_harness",
    state: claimed ? "CLAIMED" : "AVAILABLE",
    creditsCharged: 4,
    claimDeadlineAt: "2026-08-28T09:00:00.000Z",
    deliveryDeadlineAt: claimed ? "2026-08-29T09:00:00.000Z" : null,
    editor: claimed ? { id: "ed-priya", name: "Priya Raman" } : null,
    assets: [],
  };
}

function installFetchStub(key: StateKey) {
  if (typeof window === "undefined") return;
  const w = window as Window & { __maRealFetch?: typeof fetch };
  w.__maRealFetch ??= window.fetch.bind(window);
  const real = w.__maRealFetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : String(input);
    if (
      (key === "awaiting" || key === "awaiting-claimed") &&
      url.includes("/edit-request")
    ) {
      return jsonResponse({ gate: null, request: awaitingRequest(key) });
    }
    if (
      (key === "awaiting" || key === "awaiting-claimed") &&
      url.includes(`/api/posts/${POST_ID}`)
    ) {
      return jsonResponse({
        creativePhase: "FILMING",
        videoId: null,
        editedVideoId: null,
      });
    }
    if (url.includes("/api/creator/editors")) {
      return jsonResponse({
        orgs: [],
        sendClips: accessFor(key),
        autoEditing: { enabled: true },
      });
    }
    return real(input, init);
  }) as typeof window.fetch;
}

function Sample({
  label,
  children,
}: {
  readonly label: string;
  readonly children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-themed surface-secondary p-4">
      <p className="mb-3 text-xs font-medium uppercase tracking-wider text-themed-muted">
        {label}
      </p>
      {children}
    </section>
  );
}

/**
 * Drives the panel into a state a screenshot cannot otherwise reach.
 *
 * `dragging` is a CSS-visible state that only exists while a real pointer holds
 * files over the element, and `uploading` / `refused` need a live transfer.
 * Rather than fake the component, this dispatches the real DOM events the real
 * handlers listen for, so what is photographed is the component's own rendering
 * of its own state.
 */
function driveState(key: StateKey) {
  if (typeof window === "undefined") return;
  window.setTimeout(() => {
    const zone = document.querySelector('[data-testid="clips-dropzone"]');
    if (!zone) return;
    if (key === "dragging") {
      const ev = new Event("dragover", { bubbles: true, cancelable: true });
      zone.dispatchEvent(ev);
    }
  }, 300);
}

export function MultiAssetHandoffStates() {
  const params = useSearchParams();
  const key = (params.get("state") ?? "empty") as StateKey;
  installFetchStub(key);
  driveState(key);

  return (
    <ToastProvider>
      <SendClipsAccessProvider>
        <main
          className="mx-auto max-w-2xl space-y-5 p-6"
          data-testid="multi-asset-harness"
        >
          {key === "editor" ? (
            <Sample label="Editor — the incoming job's files">
              <EditorClipAssets
                endpoint={`/api/editor/posts/${POST_ID}/edit-assets`}
              />
            </Sample>
          ) : (
            <Sample
              label={
                key === "refused"
                  ? `Creator — over the ${formatBytes(MAX_EDIT_ASSET_TOTAL_BYTES)} total`
                  : key === "two-editors"
                    ? "Creator — assigned in two orgs, choosing who gets these"
                    : key === "no-editor"
                      ? "Creator — no editor assigned yet"
                      : key === "awaiting"
                        ? "Creator — sent, waiting for an editor to take it"
                        : key === "awaiting-claimed"
                          ? "Creator — an editor has taken the job"
                          : "Creator — raw clips for the editor"
              }
            >
              <RawClipsArea postId={POST_ID}>
                <SendClipsToEditorButton
                  postId={POST_ID}
                  hasVideo
                  size="panel"
                  creativePhase="FILMING"
                />
              </RawClipsArea>
            </Sample>
          )}
        </main>
      </SendClipsAccessProvider>
    </ToastProvider>
  );
}
