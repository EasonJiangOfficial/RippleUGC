// @vitest-environment jsdom
/**
 * A creator sitting on /editing must see a cut the editor just delivered
 * without a full page reload. The planner already polls at 15s; this page
 * used to fetch once on mount and then lie until refresh.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import {
  EDITING_QUEUE_POLL_MS,
  EditingQueueView,
} from "@/components/creator-editing/EditingQueueView";
import { ToastProvider } from "@/lib/toast-context";

vi.mock("@/lib/community/use-impersonation", () => ({
  useImpersonationStatus: () => ({ impersonating: false }),
}));

vi.mock("@/components/posts/ReadOnlyPostDetail", () => ({
  ReadOnlyPostDetail: () => null,
}));

vi.mock("@/components/posts/SendClipsToEditorButton", () => ({
  SendClipsToEditorButton: () => null,
}));

vi.mock("@/components/posts/RawClipsArea", () => ({
  RawClipsArea: () => null,
}));

const awaiting = {
  id: "p1",
  state: "AWAITING_EDITOR",
  status: "SCHEDULED",
  description: "Morning routine",
  scheduledAt: "2026-09-01T10:00:00.000Z",
  campaignName: null,
  editorName: "Sam",
  editorState: "NOT_STARTED",
  editRevisionCount: 0,
  editAssetCount: 1,
  clipCount: 1,
  refCount: 0,
  editStartedAt: null,
  editorDeliveredAt: null,
  videoId: "raw",
  editedVideo: null,
  editedVideoUrl: null,
  campaignLogo: null,
  editClaimDueAt: null,
  editDeliveryDueAt: null,
  paused: false,
  detail: null,
};

const delivered = {
  ...awaiting,
  state: "DELIVERED",
  editorState: "DONE",
  editorDeliveredAt: "2026-09-01T11:00:00.000Z",
  editedVideo: { id: "cut-2", filename: "final-v2.mp4" },
  editedVideoUrl: "https://cdn/final-v2.mp4",
};

function payload(rows: unknown[]) {
  return {
    visible: true,
    editorName: "Sam",
    hasAssignedEditor: true,
    orgs: [],
    rows,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("editing queue live retrieval", () => {
  it("picks up a delivered cut on the poll, not a full reload", async () => {
    let rows: unknown[] = [awaiting];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL) => {
        const u = String(url);
        if (u.includes("/api/creator/editing-queue")) {
          return { ok: true, json: async () => payload(rows) };
        }
        if (u.includes("/deliveries")) {
          return { ok: true, json: async () => ({ files: [] }) };
        }
        return { ok: true, json: async () => ({}) };
      }),
    );

    render(
      <ToastProvider>
        <EditingQueueView />
      </ToastProvider>,
    );
    expect(await screen.findByTestId("editing-job-row")).toBeTruthy();
    expect(screen.queryByTestId("editor-delivery-use")).toBeNull();

    rows = [delivered];
    await act(async () => {
      vi.advanceTimersByTime(EDITING_QUEUE_POLL_MS);
    });
    expect(await screen.findByTestId("editor-delivery-use")).toBeTruthy();
    expect(screen.getByText("final-v2.mp4")).toBeTruthy();
  });

  it("re-reads when the tab becomes visible", async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes("/api/creator/editing-queue")) {
        return { ok: true, json: async () => payload([awaiting]) };
      }
      return { ok: true, json: async () => ({}) };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <ToastProvider>
        <EditingQueueView />
      </ToastProvider>,
    );
    await screen.findByTestId("editing-job-row");
    const before = fetchMock.mock.calls.filter((c) =>
      String(c[0]).includes("/api/creator/editing-queue"),
    ).length;

    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => false,
    });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const after = fetchMock.mock.calls.filter((c) =>
      String(c[0]).includes("/api/creator/editing-queue"),
    ).length;
    expect(after).toBeGreaterThan(before);
  });
});
