// @vitest-environment jsdom
/**
 * A READY_TO_SEND row on /editing is staged clips, often with no videoId.
 * The send button is NOT inside ClipsHandoffPanel, so panelHasAssets is
 * false. Passing only `Boolean(row.videoId)` greys the button on the exact
 * row the page labelled "Ready to send".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { EditingQueueView } from "@/components/creator-editing/EditingQueueView";
import { ToastProvider } from "@/lib/toast-context";

vi.mock("@/lib/community/use-impersonation", () => ({
  useImpersonationStatus: () => ({ impersonating: false }),
}));

vi.mock("@/components/posts/ReadOnlyPostDetail", () => ({
  ReadOnlyPostDetail: () => null,
}));

const CLIPS_ONLY = {
  id: "p-clips",
  state: "READY_TO_SEND",
  status: "SCHEDULED",
  description: "Kitchen b-roll",
  scheduledAt: "2026-09-01T10:00:00.000Z",
  campaignName: null,
  editorName: "Sam",
  editorState: "NOT_STARTED",
  editRevisionCount: 0,
  editAssetCount: 3,
  clipCount: 3,
  refCount: 0,
  editStartedAt: null,
  editorDeliveredAt: null,
  videoId: null,
  referenceVideoId: "reference-1",
  editedVideo: null,
  editedVideoUrl: null,
  campaignLogo: null,
  editClaimDueAt: null,
  editDeliveryDueAt: null,
  paused: false,
  detail: null,
};

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL) => {
      const u = String(url);
      if (u.includes("/api/creator/editing-queue")) {
        return {
          ok: true,
          json: async () => ({
            visible: true,
            editorName: "Sam",
            hasAssignedEditor: true,
            orgs: [],
            rows: [CLIPS_ONLY],
          }),
        };
      }
      if (u.includes("/api/creator/editors")) {
        return {
          ok: true,
          json: async () => ({
            orgs: [],
            sendClips: {
              allowed: true,
              hasAssignedEditor: true,
              editorName: "Sam",
              label: "Send clips to Sam",
              editors: [{ userId: "e1", name: "Sam" }],
              defaultEditorUserId: "e1",
            },
            autoEditing: { enabled: true },
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    }),
  );
});

afterEach(() => vi.unstubAllGlobals());

describe("clips-only READY_TO_SEND on /editing", () => {
  it("lets the creator send without a finished videoId", async () => {
    render(
      <ToastProvider>
        <EditingQueueView />
      </ToastProvider>,
    );
    /**
     * ⚠️ SCOPED TO THE QUEUE, and it has to be as of 2026-08-28. The submit
     * panel above the queue is now EXPANDED on arrival (owner: *"It should just
     * be expanded in the first place"*), so it mounts its OWN
     * `SendClipsToEditorButton` with the same accessible name. An unscoped
     * query matches two controls and the assertion below would be about
     * whichever came first. The claim this file makes is about the ROW.
     */
    const queue = await screen.findByTestId("editing-jobs");
    const button = await within(queue).findByRole("button", {
      name: "Send clips to Sam",
    });
    expect(button).toBeTruthy();
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });
});
