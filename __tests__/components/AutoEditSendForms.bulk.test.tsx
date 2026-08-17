// @vitest-environment jsdom
/**
 * AutoEditSendForms — the BULK path's response handling.
 *
 * Codex stop-gate finding (2026-08): bulk sends could falsely report success
 * and discard retryable uploads. Three defects, all in `BulkSendForm`'s
 * `handleSubmit`:
 *   1. `failed`/per-item `status: "failed"` outcomes were never read — only
 *      `editFailure` gated the toast, so a response with genuine per-item
 *      failures and no `editFailure` markers fell through to success.
 *   2. The success toast counted `readyGroups.length` (what the user
 *      submitted), not what the server actually planned.
 *   3. The form reset unconditionally, discarding uploaded `storagePath`s for
 *      groups that never committed.
 *
 * These tests drive the real form (no shortcuts through internal state) and
 * assert on what a user would see: the toast text and which trays survive.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// ─── Mocks ──────────────────────────────────────────────────────────────────

/** One staged ingredient per uploaded file, keyed by filename so assertions
 *  can tell which tray's assets survived a partial failure. */
vi.mock("@/lib/editor/ingredient-upload-client", () => ({
  stageIngredientFiles: vi.fn(
    async (files: FileList | readonly File[], existing: unknown[]) => {
      const staged = [
        ...(existing as { storagePath: string }[]),
        ...Array.from(files as ArrayLike<File>).map((f) => ({
          storagePath: `storage/${f.name}`,
          filename: f.name,
          kind: "VIDEO",
          sizeBytes: f.size,
        })),
      ];
      return { staged, error: null };
    },
  ),
  discardStagedIngredients: vi.fn(async () => {}),
}));

const toastCalls = vi.hoisted(() => ({
  success: [] as string[],
  warning: [] as string[],
  error: [] as string[],
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: (m: string) => toastCalls.success.push(m),
    warning: (m: string) => toastCalls.warning.push(m),
    error: (m: string) => toastCalls.error.push(m),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

import { AutoEditSendForms } from "@/components/auto-edit/AutoEditSendForms";

// ─── Helpers ────────────────────────────────────────────────────────────────

function materialFile(name: string): File {
  return new File([new Uint8Array([1, 2, 3])], name, { type: "video/mp4" });
}

async function renderBulk(user: ReturnType<typeof userEvent.setup>) {
  const onSent = vi.fn();
  render(<AutoEditSendForms gate={null} onSent={onSent} />);
  await user.click(screen.getByTestId("auto-edit-mode-bulk"));
  return { form: within(screen.getByTestId("auto-edit-bulk-form")), onSent };
}

/** Stage one file into the Nth (0-indexed) bulk tray via the real file input. */
async function stageIntoTray(
  user: ReturnType<typeof userEvent.setup>,
  form: ReturnType<typeof within>,
  index: number,
  filename: string,
) {
  const groups = form.getAllByTestId("auto-edit-bulk-group");
  const input = within(groups[index]).getByLabelText(
    /Add clips, photos or sound/i,
  ) as HTMLInputElement;
  await user.upload(input, materialFile(filename));
}

/** Every fetch call in these tests targets the one bulk endpoint. */
function mockBatchPlanResponse(
  build: (items: Array<{ ref: string }>) => { status: number; body: unknown },
) {
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body ?? "{}"));
    const { status, body } = build(parsed.items);
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => JSON.stringify(body),
    } as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  toastCalls.success = [];
  toastCalls.warning = [];
  toastCalls.error = [];
  vi.unstubAllGlobals();
});

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("BulkSendForm — trusting the server's own accounting", () => {
  it("does NOT show success when the server reports a per-item failure with no editFailure marker", async () => {
    // RED PROOF: before the fix, only `editFailure` gated the warning branch;
    // a `status: "failed"` outcome with no `editFailure` anywhere fell
    // through to `toast.success(...)`. This goes red again if the success
    // branch is ever re-gated on `editFailure` alone instead of the outcome's
    // own `status`.
    const user = userEvent.setup();
    const { form, onSent } = await renderBulk(user);
    await stageIntoTray(user, form, 0, "clip-1.mp4");
    await stageIntoTray(user, form, 1, "clip-2.mp4");
    await user.type(
      form.getByTestId("auto-edit-bulk-reference-url"),
      "https://example.com/ref",
    );

    mockBatchPlanResponse((items) => ({
      status: 200,
      body: {
        outcomes: [
          {
            ref: items[0].ref,
            status: "failed",
            phase: "plan",
            code: "ROW_FAILED",
            message: "Couldn't create this row. Retry it.",
          },
          { ref: items[1].ref, status: "planned", postId: "p2", editRequestId: "e2" },
        ],
        planned: 1,
        failed: 1,
      },
    }));

    await user.click(form.getByTestId("auto-edit-bulk-submit"));

    await waitFor(() => expect(toastCalls.warning.length).toBe(1));
    expect(toastCalls.success).toHaveLength(0);
    expect(toastCalls.warning[0]).toMatch(/1 of 2 planned, 1 failed/i);
  });

  it("does NOT call onSent on a partial failure — the parent tab-switches to Deliveries on onSent and would unmount this form, discarding the survivors", async () => {
    // RED PROOF: before this fix, `onSent()` ran unconditionally after the
    // if/else, so even a response with a genuine per-item failure told
    // `AutoEditPageView` to `setTab("deliveries")` — which unmounts
    // `BulkSendForm` and destroys the very `groups` state the fix above
    // exists to preserve. Confirmed live via the visual harness: the toast
    // was correct but the surviving tray was invisible because the page had
    // already navigated away. Goes red again if `onSent()` is ever hoisted
    // back out of the success-only branch.
    const user = userEvent.setup();
    const { form, onSent } = await renderBulk(user);
    await stageIntoTray(user, form, 0, "clip-1.mp4");
    await stageIntoTray(user, form, 1, "clip-2.mp4");
    await user.type(
      form.getByTestId("auto-edit-bulk-reference-url"),
      "https://example.com/ref",
    );

    mockBatchPlanResponse((items) => ({
      status: 200,
      body: {
        outcomes: [
          {
            ref: items[0].ref,
            status: "failed",
            phase: "plan",
            code: "ROW_FAILED",
            message: "Couldn't create this row. Retry it.",
          },
          { ref: items[1].ref, status: "planned", postId: "p2" },
        ],
        planned: 1,
        failed: 1,
      },
    }));

    await user.click(form.getByTestId("auto-edit-bulk-submit"));
    await waitFor(() => expect(toastCalls.warning.length).toBe(1));
    expect(onSent).not.toHaveBeenCalled();
  });

  it("keeps the failed group's uploaded storagePath in the form instead of wiping it", async () => {
    // RED PROOF: before the fix, `handleSubmit` always ran
    // `setGroups([newGroup(), newGroup()])` on ANY non-`error` response,
    // discarding the failed group's already-uploaded `storagePath` and
    // forcing a full re-upload. Goes red again if the reset is ever made
    // unconditional again.
    const user = userEvent.setup();
    const { form, onSent } = await renderBulk(user);
    await stageIntoTray(user, form, 0, "clip-fails.mp4");
    await stageIntoTray(user, form, 1, "clip-ok.mp4");
    await user.type(
      form.getByTestId("auto-edit-bulk-reference-url"),
      "https://example.com/ref",
    );

    mockBatchPlanResponse((items) => ({
      status: 200,
      body: {
        outcomes: [
          {
            ref: items[0].ref,
            status: "failed",
            phase: "plan",
            code: "ROW_FAILED",
            message: "Couldn't create this row. Retry it.",
          },
          { ref: items[1].ref, status: "planned", postId: "p2" },
        ],
        planned: 1,
        failed: 1,
      },
    }));

    await user.click(form.getByTestId("auto-edit-bulk-submit"));
    await waitFor(() => expect(toastCalls.warning.length).toBe(1));

    // Exactly one tray remains (the succeeded one is gone), and it still
    // shows the file that was uploaded before submit — proof the
    // storagePath survived rather than being wiped by a form reset.
    const remaining = form.getAllByTestId("auto-edit-bulk-group");
    expect(remaining).toHaveLength(1);
    expect(within(remaining[0]).getByText("clip-fails.mp4")).toBeInTheDocument();
    expect(within(remaining[0]).getByTestId("auto-edit-bulk-group-error")).toHaveTextContent(
      "Couldn't create this row. Retry it.",
    );
  });

  it("full success reports the server's planned count, not readyGroups.length", async () => {
    // RED PROOF: before the fix, the success toast read
    // `${readyGroups.length} video(s) sent to the editors` — the count of
    // what was SUBMITTED — never the server's `planned`/outcome count. This
    // test's fetch mock returns fewer outcomes than were submitted (a
    // truncated/malformed response), which the old code would still have
    // reported as "2 video(s) sent" because it never looked at the response
    // body's count at all. Goes red again if the success copy is ever built
    // from `readyGroups.length` again instead of the reconciled outcomes.
    const user = userEvent.setup();
    const { form, onSent } = await renderBulk(user);
    await stageIntoTray(user, form, 0, "clip-1.mp4");
    await stageIntoTray(user, form, 1, "clip-2.mp4");
    await user.type(
      form.getByTestId("auto-edit-bulk-reference-url"),
      "https://example.com/ref",
    );

    mockBatchPlanResponse((items) => ({
      status: 200,
      // Only ONE outcome for TWO submitted items — the server's array is
      // short a row. A count built from `readyGroups.length` would still
      // say "2"; a count built from what the server actually vouched for
      // must not.
      body: {
        outcomes: [{ ref: items[0].ref, status: "planned", postId: "p1" }],
        planned: 1,
        failed: 0,
      },
    }));

    await user.click(form.getByTestId("auto-edit-bulk-submit"));

    await waitFor(() => expect(toastCalls.warning.length).toBe(1));
    expect(toastCalls.success).toHaveLength(0);
    // The unreported second item is treated as an unresolved failure, not
    // folded into a false "2 sent" success.
    expect(toastCalls.warning[0]).toMatch(/1 of 2 planned, 1 failed/i);
    const remaining = form.getAllByTestId("auto-edit-bulk-group");
    expect(remaining).toHaveLength(1);
    expect(within(remaining[0]).getByText("clip-2.mp4")).toBeInTheDocument();
  });

  it("never renders a negative or '0 of N' count when the server omits planned/failed", async () => {
    // RED PROOF: before the fix, the partial-failure toast computed
    // `(body?.planned ?? 0) - editFailures`, which goes negative or reads
    // "0 of N" the moment `planned` is absent from the response while
    // `editFailure`s are still present. This test's response omits
    // `planned`/`failed` entirely; the count shown must come from the
    // per-item `outcomes`, not from that arithmetic. Goes red again if any
    // count is computed from `body.planned`/`body.failed` rather than from
    // reconciling `outcomes` against what was submitted.
    const user = userEvent.setup();
    const { form, onSent } = await renderBulk(user);
    await stageIntoTray(user, form, 0, "clip-1.mp4");
    await stageIntoTray(user, form, 1, "clip-2.mp4");
    await user.type(
      form.getByTestId("auto-edit-bulk-reference-url"),
      "https://example.com/ref",
    );

    mockBatchPlanResponse((items) => ({
      status: 200,
      body: {
        outcomes: [
          {
            ref: items[0].ref,
            status: "planned",
            postId: "p1",
            editFailure: "Editor handoff failed.",
          },
          {
            ref: items[1].ref,
            status: "planned",
            postId: "p2",
            editFailure: "Editor handoff failed.",
          },
        ],
        // planned/failed deliberately omitted
      },
    }));

    await user.click(form.getByTestId("auto-edit-bulk-submit"));

    await waitFor(() => expect(toastCalls.warning.length).toBe(1));
    expect(toastCalls.warning[0]).not.toMatch(/-\d/);
    expect(toastCalls.warning[0]).not.toMatch(/0 of 2/);
    expect(toastCalls.warning[0]).toMatch(/All 2 planned/i);
    expect(toastCalls.warning[0]).toMatch(/None reached the editors, 2 couldn't be sent/i);
    // Retry advice: both rows PLANNED (their edit request failed, not the
    // row) — retry must point at the planner row, and both trays are
    // cleared from THIS form since resubmitting here would mint duplicates.
    expect(toastCalls.warning[0]).toMatch(/retry those from the planner row/i);
    const remaining = form.queryAllByTestId("auto-edit-bulk-group");
    // Both succeeded (as rows) so the form resets to two fresh empty trays.
    expect(remaining).toHaveLength(2);
    expect(within(remaining[0]).queryByText("clip-1.mp4")).not.toBeInTheDocument();
  });

  it("sends each tray's OWN reference link, and the batch default only where a tray gave none", async () => {
    // RED PROOF: before this, `BulkSendForm` held a SINGLE `referenceUrl` and
    // posted it once at the top level — there was no per-tray input to type
    // into at all, so every video in a batch was forced to share one
    // reference. Goes red again if the per-tray field stops reaching `items[]`.
    const user = userEvent.setup();
    const { form } = await renderBulk(user);
    await stageIntoTray(user, form, 0, "clip-1.mp4");
    await stageIntoTray(user, form, 1, "clip-2.mp4");
    await user.type(
      form.getByTestId("auto-edit-bulk-reference-url"),
      "https://example.com/batch-default",
    );
    await user.type(
      form.getByTestId("auto-edit-bulk-group-reference-0"),
      "https://example.com/own-one",
    );
    // Tray 1 deliberately left empty — it must ride the batch default.

    const fetchMock = mockBatchPlanResponse((items) => ({
      status: 200,
      body: {
        outcomes: items.map((i) => ({ ref: i.ref, status: "planned", postId: i.ref })),
        planned: items.length,
        failed: 0,
      },
    }));
    await user.click(form.getByTestId("auto-edit-bulk-submit"));
    await waitFor(() => expect(toastCalls.success.length).toBe(1));

    const sent = JSON.parse(String(fetchMock.mock.calls[0][1]?.body ?? "{}"));
    expect(sent.referenceVideoId).toBe("https://example.com/batch-default");
    expect(sent.items[0].referenceVideoId).toBe("https://example.com/own-one");
    // Absence IS the default: the tray that overrode nothing sends nothing,
    // which is what keeps the payload byte-for-byte the old one.
    expect(sent.items[1].referenceVideoId).toBeUndefined();
  });

  it("submits with NO batch default at all when every staged tray brought its own link", async () => {
    // RED PROOF: the submit gate was `hasReferenceVideo` on the single batch
    // value, so this batch could never be sent however many per-video links
    // were typed. Goes red again if the gate returns to the batch value.
    const user = userEvent.setup();
    const { form } = await renderBulk(user);
    await stageIntoTray(user, form, 0, "clip-1.mp4");
    await stageIntoTray(user, form, 1, "clip-2.mp4");
    await user.type(
      form.getByTestId("auto-edit-bulk-group-reference-0"),
      "https://example.com/own-one",
    );
    await user.type(
      form.getByTestId("auto-edit-bulk-group-reference-1"),
      "https://example.com/own-two",
    );

    const fetchMock = mockBatchPlanResponse((items) => ({
      status: 200,
      body: {
        outcomes: items.map((i) => ({ ref: i.ref, status: "planned", postId: i.ref })),
        planned: items.length,
        failed: 0,
      },
    }));
    expect(form.getByTestId("auto-edit-bulk-submit")).not.toBeDisabled();
    await user.click(form.getByTestId("auto-edit-bulk-submit"));
    await waitFor(() => expect(toastCalls.success.length).toBe(1));

    const sent = JSON.parse(String(fetchMock.mock.calls[0][1]?.body ?? "{}"));
    // The route's schema refuses a blank string, so an unset default is
    // omitted rather than sent as "".
    expect(sent.referenceVideoId).toBeUndefined();
    expect(sent.items.map((i: { referenceVideoId?: string }) => i.referenceVideoId)).toEqual([
      "https://example.com/own-one",
      "https://example.com/own-two",
    ]);
  });

  it("refuses to submit while a staged tray resolves to no reference, and says which tray", async () => {
    const user = userEvent.setup();
    const { form } = await renderBulk(user);
    await stageIntoTray(user, form, 0, "clip-1.mp4");
    await stageIntoTray(user, form, 1, "clip-2.mp4");
    // Only the first tray gets one; no batch default.
    await user.type(
      form.getByTestId("auto-edit-bulk-group-reference-0"),
      "https://example.com/own-one",
    );

    expect(form.getByTestId("auto-edit-bulk-submit")).toBeDisabled();
    expect(
      form.queryByTestId("auto-edit-bulk-group-reference-missing-0"),
    ).not.toBeInTheDocument();
    expect(
      form.getByTestId("auto-edit-bulk-group-reference-missing-1"),
    ).toBeInTheDocument();

    // Setting the batch default releases the tray that has no link of its own.
    await user.type(
      form.getByTestId("auto-edit-bulk-reference-url"),
      "https://example.com/batch-default",
    );
    expect(
      form.queryByTestId("auto-edit-bulk-group-reference-missing-1"),
    ).not.toBeInTheDocument();
    expect(form.getByTestId("auto-edit-bulk-submit")).not.toBeDisabled();
  });

  it("marks the exact trays a server NO_REFERENCE_VIDEO refusal named", async () => {
    const user = userEvent.setup();
    const { form } = await renderBulk(user);
    await stageIntoTray(user, form, 0, "clip-1.mp4");
    await stageIntoTray(user, form, 1, "clip-2.mp4");
    await user.type(
      form.getByTestId("auto-edit-bulk-reference-url"),
      "https://example.com/batch-default",
    );

    mockBatchPlanResponse((items) => ({
      status: 400,
      body: {
        error: "One of these videos has no reference link an editor can open.",
        code: "NO_REFERENCE_VIDEO",
        missingReferenceRefs: [items[1].ref],
      },
    }));
    await user.click(form.getByTestId("auto-edit-bulk-submit"));

    const groups = await waitFor(() => {
      const g = form.getAllByTestId("auto-edit-bulk-group");
      expect(within(g[1]).getByTestId("auto-edit-bulk-group-error")).toBeInTheDocument();
      return g;
    });
    expect(
      within(groups[0]).queryByTestId("auto-edit-bulk-group-error"),
    ).not.toBeInTheDocument();
    // Nothing was planned, so nothing is cleared.
    expect(toastCalls.success).toHaveLength(0);
  });

  it("full success (nothing failed, no editFailure) shows success and resets the form", async () => {
    const user = userEvent.setup();
    const { form, onSent } = await renderBulk(user);
    await stageIntoTray(user, form, 0, "clip-1.mp4");
    await stageIntoTray(user, form, 1, "clip-2.mp4");
    await user.type(
      form.getByTestId("auto-edit-bulk-reference-url"),
      "https://example.com/ref",
    );

    mockBatchPlanResponse((items) => ({
      status: 200,
      body: {
        outcomes: [
          { ref: items[0].ref, status: "planned", postId: "p1", editRequestId: "e1" },
          { ref: items[1].ref, status: "planned", postId: "p2", editRequestId: "e2" },
        ],
        planned: 2,
        failed: 0,
      },
    }));

    await user.click(form.getByTestId("auto-edit-bulk-submit"));

    await waitFor(() => expect(toastCalls.success.length).toBe(1));
    expect(toastCalls.warning).toHaveLength(0);
    expect(toastCalls.success[0]).toMatch(/All 2 planned/i);
    expect((form.getByTestId("auto-edit-bulk-reference-url") as HTMLInputElement).value).toBe(
      "",
    );
    // Full success is the ONE case where the parent should switch to the
    // Deliveries tab and refetch.
    expect(onSent).toHaveBeenCalledTimes(1);
  });
});
