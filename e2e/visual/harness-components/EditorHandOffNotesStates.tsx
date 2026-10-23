"use client";

/**
 * Visual harness for the creator's hand-off note, on both sides of the job.
 * Imported, not copied: the REAL send controls and the REAL editor drawer and
 * board. `window.fetch` is stubbed; nothing leaves the page.
 */
import { useSearchParams } from "next/navigation";
import { ToastProvider } from "@/lib/toast-context";
import { SendClipsAccessProvider } from "@/components/posts/SendClipsAccess";
import { SendClipsToEditorButton } from "@/components/posts/SendClipsToEditorButton";
import { RawClipsArea } from "@/components/posts/RawClipsArea";
import { BatchSendToEditorPanel } from "@/components/posts/composer/BatchSendToEditorPanel";
import { ReadOnlyPostDetail } from "@/components/posts/ReadOnlyPostDetail";
import { PlannerViewerBoard } from "@/components/posts/PlannerViewerBoard";
import type { ViewerPlannerPost } from "@/lib/planner/viewer-post";

type StateKey = "single" | "several" | "pool" | "editor" | "editor-board";

const NAMED = {
  orgs: [],
  sendClips: {
    allowed: true,
    hasAssignedEditor: true,
    poolEligible: false,
    editors: [{ userId: "u-miko", name: "mikoamores" }],
    editorName: "mikoamores",
    defaultEditorUserId: "u-miko",
    label: "Send clips to mikoamores",
  },
  autoEditing: { enabled: true },
  remainingPostsToday: null,
};
const POOL = {
  orgs: [],
  sendClips: {
    allowed: true,
    hasAssignedEditor: false,
    poolEligible: true,
    editors: [],
    editorName: null,
    defaultEditorUserId: null,
    label: "Send to Ripple editors",
  },
  autoEditing: { enabled: true },
  remainingPostsToday: null,
};
const BALANCE = {
  metered: true,
  plan: "PRO",
  balanceCredits: 48,
  monthlyAllotmentCredits: 100,
  postCostCredits: 0.5,
  editCostCredits: 4,
  accountStatus: "ACTIVE",
  currentCycleKey: null,
  lowBalance: false,
};

const NOTE =
  "Open on the reveal, not the unboxing.\nKeep it under 20 seconds and cut the part where I fumble the lid.\nTrending audio is fine, low under my voice.";

const POST: ViewerPlannerPost = {
  id: "post-1",
  status: "SCHEDULED",
  creativePhase: "EDITING",
  description: "My morning routine with the new serum",
  script: "Hook: three seconds to glowing skin.",
  scheduledAt: "2026-10-14T15:00:00.000Z",
  campaignId: "camp-1",
  sortOrder: 1,
  editorState: "NOT_STARTED",
  video: null,
  referenceVideoType: null,
  referenceVideoId: null,
  referenceVideoSnapshot: null,
  handOffNote: NOTE,
  latestRevisionNote: "Brighter colour grade on the first shot.",
};

function json(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

function installFetchStub(state: StateKey) {
  if (typeof window === "undefined") return;
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : String(input);
    if (url.includes("/api/creator/editors")) return json(state === "pool" ? POOL : NAMED);
    if (url.includes("/api/credits/balance")) return json(BALANCE);
    if (url.includes("/api/editor/planner")) {
      return json({
        campaigns: [{ id: "camp-1", name: "Glow serum", color: "#3b82f6", brandId: null, brand: null }],
        posts: [{ ...POST, latestRevisionNote: null }],
      });
    }
    return json({});
  }) as typeof window.fetch;
}

function Sample({ label, children }: { readonly label: string; readonly children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-themed bg-[var(--surface)] p-4">
      <p className="mb-3 text-xs font-medium uppercase tracking-wider text-themed-muted">{label}</p>
      {children}
    </section>
  );
}

export function EditorHandOffNotesStates() {
  const params = useSearchParams();
  const raw = params.get("state") as StateKey | null;
  const state: StateKey = raw && ["single", "several", "pool", "editor", "editor-board"].includes(raw) ? raw : "single";
  installFetchStub(state);

  return (
    <ToastProvider>
      <SendClipsAccessProvider>
        <main className="mx-auto max-w-3xl space-y-5 p-4 sm:p-6" data-testid="handoff-notes-harness">
          {state === "single" ? (
            <Sample label="One video, named editor">
              <RawClipsArea>
                <SendClipsToEditorButton
                  postId="harness-post-1"
                  creativePhase="NOT_STARTED"
                  hasVideo
                  size="panel"
                />
              </RawClipsArea>
            </Sample>
          ) : null}
          {state === "several" || state === "pool" ? (
            <Sample label={state === "pool" ? "Several, Ripple editors (one job)" : "Several, named editor (one job per video)"}>
              <BatchSendToEditorPanel onSent={() => {}} onCancel={() => {}} />
            </Sample>
          ) : null}
          {state === "editor-board" ? (
            <PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />
          ) : null}
          {state === "editor" ? (
            <ReadOnlyPostDetail post={POST} open onClose={() => {}} />
          ) : null}
        </main>
      </SendClipsAccessProvider>
    </ToastProvider>
  );
}
