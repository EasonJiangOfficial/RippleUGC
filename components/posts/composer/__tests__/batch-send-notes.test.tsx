// @vitest-environment jsdom
/**
 * Several videos: the note follows the job. A named editor gets one job per
 * video, so one note per video (`handOffNotes` on each PATCH). Ripple's pool
 * gets the whole board as ONE EditRequest, so ONE note (`notes` on the POST).
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, act } from "@testing-library/react";
import { openOptions } from "@/__tests__/helpers/select-field";

vi.mock("@/lib/upload/edit-asset-upload", () => ({
  uploadEditAssetFile: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/editor/ingredient-upload-client", () => ({
  stageIngredientFiles: vi.fn(async (files: readonly File[]) => ({
    staged: files.map((file) => ({ storagePath: `edit-requests/u1/${file.name}`, filename: file.name, kind: "VIDEO", sizeBytes: file.size })),
    error: null,
  })),
}));
let pickSeq = 0;
vi.mock("@/components/posts/InspirationPickerPanel", () => ({
  InspirationPickerPanel: ({ open, onPickOnly }: { open: boolean; onPickOnly?: (p: unknown) => void }) =>
    open ? (
      <button
        type="button"
        data-testid="stub-pick-reference"
        onClick={() => onPickOnly?.({ kind: "catalogue", type: "TREND_VIDEO", referenceVideoId: `ref-${++pickSeq}`, snapshot: { title: `Reference ${pickSeq}` } })}
      >
        Pick
      </button>
    ) : null,
}));

import { BatchSendToEditorPanel } from "@/components/posts/composer/BatchSendToEditorPanel";

const NAMED = {
  sendClips: {
    allowed: true,
    hasAssignedEditor: true,
    poolEligible: false,
    editors: [{ userId: "u-mia", name: "Mia" }],
    editorName: "Mia",
    defaultEditorUserId: "u-mia",
  },
  autoEditing: { enabled: true },
  remainingPostsToday: null,
};
const POOL_ONLY = {
  sendClips: { allowed: true, hasAssignedEditor: false, poolEligible: true, editors: [], editorName: null, defaultEditorUserId: null },
  autoEditing: { enabled: true },
  remainingPostsToday: null,
};
const METERED = { metered: true, plan: "PRO", balanceCredits: 100, monthlyAllotmentCredits: 100, postCostCredits: 0.5, editCostCredits: 4, accountStatus: "ACTIVE", currentCycleKey: null, lowBalance: false };

function serve(access: unknown, poolStatus = 200) {
  const calls: Array<{ url: string; method?: string; body: Record<string, unknown> }> = [];
  let nextPost = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("/api/credits/balance")) return { ok: true, status: 200, json: async () => METERED };
    if (url.startsWith("/api/creator/editors")) return { ok: true, status: 200, json: async () => access };
    // The panel's own GET of the edit gate, not a submission.
    if (url === "/api/editing/requests" && !init?.method) return { ok: true, status: 200, json: async () => ({}) };
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    calls.push({ url, method: init?.method, body });
    if (url === "/api/posts/draft") return { ok: true, json: async () => ({ id: `post-${++nextPost}` }) };
    if (url.includes("/reference-video")) return { ok: true, json: async () => ({ referenceVideoId: body.referenceVideoId, referenceVideoType: body.type }) };
    if (url === "/api/editing/requests") {
      return poolStatus === 200
        ? { ok: true, status: 200, json: async () => ({ editRequestId: "job" }) }
        : { ok: false, status: poolStatus, json: async () => ({ error: "Try again" }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  }));
  return calls;
}

async function buildBoard(videoCount: number) {
  const input = (await screen.findByTestId("batch-organise-input")) as HTMLInputElement;
  const files = Array.from({ length: videoCount }, (_, i) => new File([`clip-${i}`], `clip-${i}.mp4`, { type: "video/mp4" }));
  await act(async () => { fireEvent.change(input, { target: { files } }); });
  for (let i = 1; i < videoCount; i += 1) {
    await act(async () => { fireEvent.click(screen.getByTestId("batch-organise-new-video")); });
  }
  for (let i = 0; i < videoCount; i += 1) {
    const select = await screen.findByTestId(`batch-assign-staged-${i + 1}`);
    // Option 0 is "Unassigned"; the videos follow in board order.
    const option = openOptions(select)[i + 1]!;
    await act(async () => { fireEvent.click(option); });
  }
}

const cardNotes = () =>
  Array.from(document.querySelectorAll<HTMLTextAreaElement>("[data-testid^='batch-video-note-']"))
    .filter((el) => el.tagName === "TEXTAREA");

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("Several, named editor: one note per video", () => {
  it("renders a note on every card and sends each one on its own hand-off", async () => {
    const calls = serve(NAMED);
    render(<BatchSendToEditorPanel onSent={() => {}} onCancel={() => {}} />);
    await buildBoard(2);
    for (const button of Array.from(document.querySelectorAll<HTMLButtonElement>("[data-testid^='batch-pick-reference-']"))) {
      await act(async () => { fireEvent.click(button); });
      await act(async () => { fireEvent.click(screen.getByTestId("stub-pick-reference")); });
    }
    const notes = cardNotes();
    expect(notes).toHaveLength(2);
    expect(screen.queryByTestId("batch-send-pool-note")).toBeNull();
    fireEvent.change(notes[0]!, { target: { value: "  First: open on the reveal.  " } });
    // The second stays blank, so its PATCH carries no note at all.
    await act(async () => { fireEvent.click(screen.getByTestId("batch-send-submit")); });
    await screen.findByTestId("batch-send-results");
    const handoffs = calls.filter((c) => c.body.footageAction === "HAND_OFF");
    expect(handoffs).toHaveLength(2);
    expect(handoffs[0]!.body).toEqual({ footageAction: "HAND_OFF", handOffEditorUserId: "u-mia", handOffNotes: "First: open on the reveal." });
    expect(handoffs[1]!.body).toEqual({ footageAction: "HAND_OFF", handOffEditorUserId: "u-mia" });
  });
});

describe("Several, Ripple's pool: one note for the one job", () => {
  async function poolBoard() {
    await buildBoard(2);
    for (const button of Array.from(document.querySelectorAll<HTMLButtonElement>("[data-testid^='batch-pick-reference-']"))) {
      await act(async () => { fireEvent.click(button); });
      await act(async () => { fireEvent.click(screen.getByTestId("stub-pick-reference")); });
    }
  }

  it("renders one note, no per-card notes, and sends it as the EditRequest notes", async () => {
    const calls = serve(POOL_ONLY);
    render(<BatchSendToEditorPanel onSent={() => {}} onCancel={() => {}} />);
    await poolBoard();
    expect(cardNotes()).toHaveLength(0);
    fireEvent.change(screen.getByTestId("batch-send-pool-note"), { target: { value: "  Same pacing on both.  " } });
    await act(async () => { fireEvent.click(screen.getByTestId("batch-send-submit")); });
    await waitFor(() => expect(calls.some((c) => c.url === "/api/editing/requests")).toBe(true));
    expect(calls.find((c) => c.url === "/api/editing/requests")!.body.notes).toBe("Same pacing on both.");
  });

  it("locks the note after a failed send, so a Retry replays the same body", async () => {
    serve(POOL_ONLY, 503);
    render(<BatchSendToEditorPanel onSent={() => {}} onCancel={() => {}} />);
    await poolBoard();
    const note = screen.getByTestId("batch-send-pool-note") as HTMLTextAreaElement;
    fireEvent.change(note, { target: { value: "Keep the intro." } });
    await act(async () => { fireEvent.click(screen.getByTestId("batch-send-submit")); });
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect((screen.getByTestId("batch-send-pool-note") as HTMLTextAreaElement).disabled).toBe(true);
  });

  it("omits notes from the POST when the note is blank", async () => {
    const calls = serve(POOL_ONLY);
    render(<BatchSendToEditorPanel onSent={() => {}} onCancel={() => {}} />);
    await poolBoard();
    await act(async () => { fireEvent.click(screen.getByTestId("batch-send-submit")); });
    await waitFor(() => expect(calls.some((c) => c.url === "/api/editing/requests")).toBe(true));
    expect("notes" in calls.find((c) => c.url === "/api/editing/requests")!.body).toBe(false);
  });
});
