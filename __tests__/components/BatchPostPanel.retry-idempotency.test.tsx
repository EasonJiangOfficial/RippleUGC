// @vitest-environment jsdom
/**
 * BatchPostPanel — WHAT THE RETRY BUTTON ACTUALLY RE-RUNS.
 *
 * ═══ THE DEFECT (Codex gpt-5.6-sol, 2026-08) ══════════════════════════════
 *   "The panel additionally discards runBatchPost's retryItems, including the
 *    resolved videoId, and reconstructs retries from the original staged files.
 *    That causes another upload and means idempotency keyed only to videoId
 *    would not close the current path."
 *
 * Two consequences, both pinned here:
 *
 *   1. THE RE-UPLOAD. The clip is already a `Video` row. Re-uploading repeats
 *      the (up to 500 MB) transfer and orphans the first object.
 *   2. THE IDENTITY. Because the retry minted a NEW videoId, nothing derived
 *      from the video could recognise the retry as the same operation. The
 *      panel now carries a `batchRunId` that is CONSTANT across retries, which
 *      is what the route matches on.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const uploadVideoFile = vi.hoisted(() => vi.fn(async (_file: File) => ({ videoId: "" })));
vi.mock("@/lib/upload/video-upload", () => ({
  uploadVideoFile: (file: File) => uploadVideoFile(file),
  isUploadCancelled: () => false,
}));

vi.mock("@/components/posts/composer/use-premium-rail-gate", () => ({
  usePremiumRailGate: () => ({
    gate: null,
    loading: false,
    failed: false,
    reload: async () => {},
  }),
}));

vi.mock("@/components/ui/DateTimePicker", () => ({
  DateTimePicker: ({ value }: { value: string }) => (
    <div data-testid="datetime-picker">{value}</div>
  ),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

import { BatchPostPanel } from "@/components/posts/composer/BatchPostPanel";

const CAMPAIGNS = [
  {
    id: "c1",
    name: "Glow",
    fulfilment: "BOOSTED" as const,
    connectedAccounts: [
      { id: "acc-1", platform: "INSTAGRAM", username: "glow.skin", tokenExpiresAt: null },
    ],
  },
];

function videoFile(name: string): File {
  return new File([new Uint8Array([1, 2, 3])], name, { type: "video/mp4" });
}

let fetchMock: ReturnType<typeof vi.fn>;
/** Flips to false once the first attempt has failed, so the retry succeeds. */
const failPost = { current: true };

beforeEach(() => {
  let uploads = 0;
  uploadVideoFile.mockReset();
  uploadVideoFile.mockImplementation(async () => ({ videoId: `vid-${++uploads}` }));
  failPost.current = true;
  fetchMock = vi.fn(async (url: RequestInfo | URL) => {
    if (String(url) === "/api/posts") {
      if (failPost.current) {
        // A response-path failure AFTER the route may have committed — the
        // exact shape Codex flagged. It is now `UNKNOWN_COMMIT`, and retryable.
        throw new TypeError("Failed to fetch");
      }
      return { ok: true, status: 200, json: async () => ({ id: "post-1" }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  });
  vi.stubGlobal("fetch", fetchMock);
});

function renderPanel() {
  return render(
    <BatchPostPanel
      creditBalance={{ metered: true, plan: "MAX", balanceCredits: 30, monthlyAllotmentCredits: 190, postCostCredits: 0.5, editCostCredits: 4, accountStatus: "ACTIVE", currentCycleKey: null, lowBalance: false }}
      campaigns={CAMPAIGNS}
      onBack={vi.fn()}
      onScheduled={vi.fn()}
      onConnectAccounts={vi.fn()}
      allowance={null}
    />,
  );
}

async function stageAndRun(user: ReturnType<typeof userEvent.setup>) {
  const view = renderPanel();
  const input = view.container.querySelector(
    '[data-testid="batch-file-input"]',
  ) as HTMLInputElement;
  await user.upload(input, [videoFile("clip-1.mp4")]);
  await user.click(screen.getByRole("button", { name: /Continue/ }));
  await user.click(screen.getByRole("button", { name: /Schedule \d+ videos?/ }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /Retry \d+ failure/ })).toHaveTextContent("up to 0.5 credits"),
  );
}

const postBodies = () =>
  fetchMock.mock.calls
    .filter((c) => String(c[0]) === "/api/posts")
    .map((c) => JSON.parse(String((c[1] as RequestInit).body)));

// ═══════════════════════════════════════════════════════════════════════════

describe("⛳ a retry reuses what the first attempt resolved", () => {
  it("does NOT re-upload the clip", async () => {
    const user = userEvent.setup();
    await stageAndRun(user);
    expect(uploadVideoFile).toHaveBeenCalledTimes(1);

    failPost.current = false;
    await user.click(screen.getByRole("button", { name: /Retry \d+ failure/ }));

    await waitFor(() => expect(postBodies()).toHaveLength(2));
    // ⛳ THE BUG: the panel used to rebuild the retry from the staged File and
    // upload it all over again, minting a second `Video` row.
    expect(uploadVideoFile).toHaveBeenCalledTimes(1);
  });

  it("sends the SAME videoId the first attempt resolved", async () => {
    const user = userEvent.setup();
    await stageAndRun(user);

    failPost.current = false;
    await user.click(screen.getByRole("button", { name: /Retry \d+ failure/ }));

    await waitFor(() => expect(postBodies()).toHaveLength(2));
    const [first, second] = postBodies();
    expect(second.videoId).toBe(first.videoId);
  });
});

describe("⛳ the logical operation id survives the retry", () => {
  it("both attempts carry the SAME (batchRunId, batchItemRef)", async () => {
    // This is what lets `POST /api/posts` recognise the second request as a
    // replay and hand back the original post instead of scheduling — and
    // charging — a second one. Regenerating either half restores the defect.
    const user = userEvent.setup();
    await stageAndRun(user);

    failPost.current = false;
    await user.click(screen.getByRole("button", { name: /Retry \d+ failure/ }));

    await waitFor(() => expect(postBodies()).toHaveLength(2));
    const [first, second] = postBodies();
    expect(first.batchRunId).toBeTruthy();
    expect(first.batchItemRef).toBeTruthy();
    expect(second.batchRunId).toBe(first.batchRunId);
    expect(second.batchItemRef).toBe(first.batchItemRef);
  });
});
