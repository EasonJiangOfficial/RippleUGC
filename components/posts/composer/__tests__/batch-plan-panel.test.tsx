// @vitest-environment jsdom
/**
 * The batch-plan composer UI — the four things only this component can be
 * wrong about.
 *
 *   1. ⛳ THE WHOLE BATCH IS REFUSED AS ONE THING, BEFORE A BYTE MOVES. 51
 *      staged files produce ONE sentence and a dead Continue, not 51 errors and
 *      not 50 uploads followed by an apology.
 *   2. ⛳ THE DAY CAP SAYS THE SHORTFALL. One message, one number to act on.
 *   3. ⛳ A RETRY REUSES THE SAME `batchRunId`. Minting a fresh one would make
 *      every already-committed row a NEW logical operation and plan a second
 *      copy of it — the exact duplication the `BatchOperation` claim exists to
 *      prevent. This is the single most expensive way this panel can be wrong.
 *   4. ⛳ THE REVIEW STEP SHOWS THE TIMES `spreadSchedule` ACTUALLY RETURNS.
 *      Asserted against the real function, not against a copy of its
 *      arithmetic: a preview that re-derives the spacing is a preview that can
 *      lie about the rows the run creates.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const {
            initial,
            animate,
            exit,
            transition,
            whileTap,
            whileHover,
            variants,
            layout,
            layoutId,
            ...rest
          } = props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    LayoutGroup: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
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

/** The REAL uploader must never be reached from a jsdom test. */
const realUpload = vi.fn();
vi.mock("@/lib/upload/video-upload", () => ({
  uploadVideoFile: (...a: unknown[]) => realUpload(...a),
  isUploadCancelled: () => false,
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

import {
  BatchPlanPanel,
  formatBatchWhen,
} from "@/components/posts/composer/BatchPlanPanel";
import { spreadSchedule } from "@/lib/planner/batch-plan";
import type { BatchRunDeps } from "@/lib/planner/batch-plan-run";

const videoFile = (name: string) => new File(["x"], name, { type: "video/mp4" });

function renderPanel(
  overrides: {
    remainingPostsToday?: number | null;
    runDeps?: Partial<BatchRunDeps>;
  } = {},
) {
  const onPlanned = vi.fn();
  render(
    <BatchPlanPanel
      campaigns={[]}
      gate={{ remainingPostsToday: overrides.remainingPostsToday ?? null }}
      onBack={vi.fn()}
      onPlanned={onPlanned}
      runDeps={overrides.runDeps}
    />,
  );
  return { onPlanned };
}

/** Stage `n` files through the real input, exactly as the browser would. */
function stage(n: number) {
  const input = screen.getByTestId("batch-plan-file-input") as HTMLInputElement;
  fireEvent.change(input, {
    target: { files: Array.from({ length: n }, (_, i) => videoFile(`clip-${i + 1}.mp4`)) },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ the whole batch is refused as ONE thing, before any upload starts", () => {
  it("51 staged files show one sentence, a dead Continue, and upload nothing", () => {
    renderPanel();
    stage(51);

    // All 51 are visibly staged. Silently dropping the 51st would answer a
    // question the creator never asked and hide the rule that refused it.
    expect(screen.getByText("51 videos staged.")).toBeTruthy();

    const refusals = screen.getAllByTestId("batch-plan-blocked");
    expect(refusals).toHaveLength(1);
    expect(refusals[0].textContent).toContain("at most 50");
    expect(refusals[0].textContent).toContain("Take out 1");

    expect(
      (screen.getByTestId("batch-plan-continue") as HTMLButtonElement).disabled,
    ).toBe(true);
    // ⛳ NOT ONE BYTE MOVED.
    expect(realUpload).not.toHaveBeenCalled();
  });

  it("a gate still in flight refuses rather than offering the button", () => {
    render(
      <BatchPlanPanel
        campaigns={[]}
        gate={null}
        onBack={vi.fn()}
        onPlanned={vi.fn()}
      />,
    );
    stage(2);
    expect(screen.getByTestId("batch-plan-blocked").textContent).toContain(
      "Checking how many you can plan today",
    );
    expect(
      (screen.getByTestId("batch-plan-continue") as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ the day cap refuses the batch with a shortfall", () => {
  it("quotes both numbers in ONE message, and says how many to take out", () => {
    renderPanel({ remainingPostsToday: 2 });
    stage(5);

    const refusals = screen.getAllByTestId("batch-plan-blocked");
    expect(refusals).toHaveLength(1);
    const text = refusals[0].textContent ?? "";
    expect(text).toContain("You can post 2 more videos today");
    expect(text).toContain("this batch has 5");
    expect(text).toContain("Take out 3");
    // The quantitative refusal wins outright: no per-item error rows exist.
    expect(screen.queryByTestId("batch-plan-run-screen")).toBeNull();
    expect(realUpload).not.toHaveBeenCalled();
  });

  it("a batch that fits is not refused", () => {
    renderPanel({ remainingPostsToday: 5 });
    stage(5);
    expect(screen.queryByTestId("batch-plan-blocked")).toBeNull();
    expect(
      (screen.getByTestId("batch-plan-continue") as HTMLButtonElement).disabled,
    ).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ the review step shows the times spreadSchedule returns", () => {
  it("every row's time is the one the real function produces", () => {
    renderPanel();
    stage(3);
    fireEvent.click(screen.getByTestId("batch-plan-continue"));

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

    const rows = screen.getByTestId("batch-plan-times").querySelectorAll("li");
    expect(rows).toHaveLength(3);
    rows.forEach((row, i) => {
      expect(row.textContent).toContain(formatBatchWhen(expected[i]));
    });
    // And they are genuinely spread, not three copies of the start time.
    expect(rows[0].textContent).not.toEqual(rows[1].textContent);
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
    fireEvent.click(screen.getByTestId("batch-plan-continue"));
    fireEvent.click(screen.getByTestId("batch-plan-run"));

    const retryButton = await screen.findByTestId("batch-plan-retry");
    expect(retryButton.textContent).toContain("2 that failed");
    // ⛳ ONE MESSAGE, NOT ONE PER ITEM. Phase 2 is a single request, so a
    // refusal gives every item the identical sentence — printing it twice here
    // (fifty times in a real batch) reads as N problems instead of the one
    // thing that happened.
    expect(screen.getAllByText("Internal server error")).toHaveLength(1);
    expect(screen.getByTestId("batch-plan-shared-failure")).toBeTruthy();
    expect(runIds).toHaveLength(1);
    expect(runIds[0]).toMatch(/^run-/);

    fireEvent.click(retryButton);

    await waitFor(() => expect(runIds).toHaveLength(2));
    // ⛳ THE ASSERTION THE WHOLE IDEMPOTENCY CLAIM RESTS ON.
    expect(runIds[1]).toBe(runIds[0]);

    await waitFor(() =>
      expect(screen.getByTestId("batch-plan-summary").textContent).toContain(
        "All 2 are in your planner",
      ),
    );
  });

  it("a fresh press of Plan mints a NEW run id", async () => {
    const runIds: string[] = [];
    const fetchStub = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        batchRunId: string;
        items: { ref: string }[];
      };
      runIds.push(body.batchRunId);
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

    stage(1);
    fireEvent.click(screen.getByTestId("batch-plan-continue"));
    fireEvent.click(screen.getByTestId("batch-plan-run"));
    await waitFor(() => expect(runIds).toHaveLength(1));

    // Back to review, press again: a creator deliberately planning the same
    // staged files again is asking for NEW rows and must get them.
    fireEvent.click(screen.getByRole("button", { name: /Back/ }));
    fireEvent.click(screen.getByTestId("batch-plan-run"));
    await waitFor(() => expect(runIds).toHaveLength(2));
    expect(runIds[1]).not.toBe(runIds[0]);
  });
});
