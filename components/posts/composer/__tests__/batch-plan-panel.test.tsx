// @vitest-environment jsdom
/**
 * BatchPlanPanel — the three things the panel's own suite
 * (`__tests__/components/BatchPlanPanel.test.tsx`, 37 tests, the spec) does
 * NOT cover.
 *
 * ═══ REPOINTED 2026-08-26 ══════════════════════════════════════════════════
 * This file was written against a DRAFT `BatchPlanPanel` that both branches
 * created independently. The draft lost: the panel `NewVideoComposer` actually
 * imports is the other one, and it takes `allowance` / `editGate` /
 * `autoEditGate` rather than a single `gate`, and it exports no
 * `formatBatchWhen`. Every `it(...)` below was diffed against the shipped
 * panel's suite before this rewrite; the ones it already covers were dropped
 * rather than restated, and the ones covered NOWHERE were kept and repointed
 * at the shipped controls. What went where:
 *
 *   · "51 files are refused as ONE thing"      → KEPT, restated. The shipped
 *     panel does not refuse an over-long batch, it TRUNCATES it at
 *     `MAX_BATCH_ITEMS` and says so. Same rule, different (shipped) answer, and
 *     nothing else in the tree asserts the bound through the DOM.
 *   · "a gate still in flight refuses"         → KEPT, restated. The shipped
 *     panel does not refuse on an unknown allowance either; it must not INVENT
 *     "0 left" from one, which is the half of the behaviour that still matters.
 *   · "the day cap says the shortfall"         → DROPPED. Covered by the
 *     shipped suite's "names how many will not land today".
 *   · "a batch that fits is not refused"       → DROPPED. Covered by the
 *     shipped suite's "says nothing when the whole batch fits".
 *   · "the review step shows the times
 *      spreadSchedule returns"                 → KEPT. Covered nowhere else;
 *     the shipped suite never touches the schedule preview.
 *   · "a retry reuses the SAME batchRunId"     → KEPT. The only BEHAVIOUR
 *     assertion of it: `batch-plan-run-id.test.tsx` pins the same property, but
 *     as a source guard that greps the file.
 *   · "a fresh press mints a NEW run id"       → DROPPED as unreachable. The
 *     shipped results screen offers Done (which leaves the flow), not a way
 *     back to the plan screen, so a second press cannot be driven through the
 *     UI at all. `batch-plan-run-id.test.tsx` still guards the minting line.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const uploadVideoFile = vi.hoisted(() =>
  vi.fn(async (_file: File) => ({ videoId: "vid-1" })),
);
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

/** A controllable stand-in, so the start time in these tests is a known value. */
vi.mock("@/components/ui/DateTimePicker", () => ({
  DateTimePicker: ({
    value,
    onChange,
  }: {
    value: string;
    onChange: (v: string) => void;
  }) => (
    <input
      data-testid="start-at"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));

const toastCalls = vi.hoisted(() => ({
  error: [] as string[],
  warning: [] as string[],
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: (m: string) => toastCalls.error.push(m),
    warning: (m: string) => toastCalls.warning.push(m),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

import { BatchPlanPanel } from "@/components/posts/composer/BatchPlanPanel";
import {
  MAX_BATCH_ITEMS,
  spreadSchedule,
} from "@/lib/planner/batch-plan";
import type { BatchRunDeps } from "@/lib/planner/batch-plan-run";

const videoFile = (name: string) =>
  new File([new Uint8Array([1, 2, 3])], name, { type: "video/mp4" });

/** The panel's own `formatWhen` is private; these are its exact options. */
const whenLabel = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

function renderPanel(
  overrides: {
    allowance?: { limit: number | null; remaining: number | null } | null;
    runDeps?: Partial<BatchRunDeps>;
  } = {},
) {
  const onPlanned = vi.fn();
  render(
    <BatchPlanPanel
      campaigns={[{ id: "c1", name: "Glow Skincare" }]}
      allowance={
        overrides.allowance === undefined
          ? { limit: null, remaining: null }
          : overrides.allowance
      }
      editGate={null}
      autoEditGate={null}
      onBack={vi.fn()}
      onPlanned={onPlanned}
      runDeps={overrides.runDeps}
    />,
  );
  return { onPlanned };
}

/** Stage `n` files through the real input, exactly as the browser would. */
function stage(n: number) {
  const input = screen.getByTestId("batch-file-input") as HTMLInputElement;
  fireEvent.change(input, {
    target: {
      files: Array.from({ length: n }, (_, i) => videoFile(`clip-${i + 1}.mp4`)),
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  toastCalls.error.length = 0;
  toastCalls.warning.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ the batch bound is applied to the WHOLE batch, before any upload", () => {
  it(`staging ${MAX_BATCH_ITEMS + 1} files keeps ${MAX_BATCH_ITEMS}, says so once, and uploads nothing`, async () => {
    renderPanel();
    stage(MAX_BATCH_ITEMS + 1);

    // ⛳ ONE SENTENCE FOR THE WHOLE BATCH, never one per dropped file.
    await waitFor(() => expect(toastCalls.warning).toHaveLength(1));
    expect(toastCalls.warning[0]).toContain(String(MAX_BATCH_ITEMS));

    expect(
      screen.getByText(`${MAX_BATCH_ITEMS} videos staged.`),
    ).toBeTruthy();
    expect(
      screen.getByTestId("batch-staged").querySelectorAll("li"),
    ).toHaveLength(MAX_BATCH_ITEMS);
    // ⛳ NOT ONE BYTE MOVED — the bound is applied at staging, not after an
    // upload followed by an apology.
    expect(uploadVideoFile).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ an allowance that has not landed is never read as ZERO", () => {
  it("shows no cap warning and leaves the batch startable", () => {
    // A `?? 0` read of an in-flight allowance would tell a creator with plenty
    // of room that none of their batch will land today.
    renderPanel({ allowance: null });
    stage(2);
    expect(
      (screen.getByTestId("batch-continue") as HTMLButtonElement).disabled,
    ).toBe(false);
    fireEvent.click(screen.getByTestId("batch-continue"));
    expect(screen.queryByTestId("batch-cap-warning")).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ the plan screen shows the times spreadSchedule returns", () => {
  it("every row's time is the one the real function produces", () => {
    renderPanel();
    stage(3);
    fireEvent.click(screen.getByTestId("batch-continue"));

    fireEvent.change(screen.getByTestId("start-at"), {
      target: { value: "2026-09-01T09:00" },
    });
    fireEvent.change(screen.getByLabelText("Hours between each"), {
      target: { value: "6" },
    });

    const expected = spreadSchedule({
      startISO: new Date("2026-09-01T09:00").toISOString(),
      intervalHours: 6,
      count: 3,
    });
    expect(expected).toHaveLength(3);

    const rows = expected.map((_, i) => {
      const row = screen.getByText(`clip-${i + 1}.mp4`).parentElement;
      if (!row) throw new Error(`no row for clip-${i + 1}.mp4`);
      return row.textContent ?? "";
    });
    rows.forEach((text, i) => {
      expect(text).toContain(whenLabel(expected[i]));
    });
    // And they are genuinely spread, not three copies of the start time.
    expect(rows[0]).not.toEqual(rows[1]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ a retry reuses the SAME batchRunId", () => {
  it("never mints a second run id, so a committed row cannot be duplicated", async () => {
    const runIds: string[] = [];
    let call = 0;
    const fetchStub = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        batchRunId: string;
        items: { ref: string }[];
      };
      runIds.push(body.batchRunId);
      call += 1;
      // First attempt: the server REFUSES before committing, so every item
      // fails ROW_FAILED and is retryable. Second attempt: it commits.
      if (call === 1) {
        return {
          ok: false,
          status: 500,
          json: async () => ({ error: "Internal server error" }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 201,
        json: async () => ({
          outcomes: body.items.map((i) => ({
            ref: i.ref,
            status: "planned",
            postId: `post-${i.ref}`,
          })),
        }),
      } as unknown as Response;
    });

    renderPanel({
      runDeps: {
        uploadVideo: async () => ({ videoId: "vid-1" }),
        fetch: fetchStub as unknown as typeof fetch,
        isCancelled: () => false,
      },
    });

    stage(2);
    fireEvent.click(screen.getByTestId("batch-continue"));
    fireEvent.click(screen.getByRole("button", { name: /^Plan 2 videos · Free$/ }));

    const retryButton = await screen.findByTestId("batch-retry");
    expect(retryButton.textContent).toContain("Retry 2 failures");
    // ⛳ ONE MESSAGE, NOT ONE PER ITEM. Phase 2 is a single request, so a
    // refusal gives every item the identical sentence — printing it twice here
    // (fifty times in a real batch) reads as N problems instead of the one
    // thing that happened.
    expect(runIds).toHaveLength(1);
    expect(runIds[0]).toMatch(/^run-/);

    fireEvent.click(retryButton);

    await waitFor(() => expect(runIds).toHaveLength(2));
    // ⛳ THE ASSERTION THE WHOLE IDEMPOTENCY CLAIM RESTS ON.
    expect(runIds[1]).toBe(runIds[0]);

    await waitFor(() =>
      expect(screen.getByTestId("batch-summary").textContent).toContain(
        "All 2 planned",
      ),
    );
  });
});
