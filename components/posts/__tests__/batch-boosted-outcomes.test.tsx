// @vitest-environment jsdom
/**
 * B8 on the batch path (spec §2.7): every saved row of a batch says what the
 * posting partner did with it, and the summary never says "All N scheduled"
 * while a row is held, refused, blocked, disabled, pending or unconfirmed.
 *
 * Drives the REAL BatchPostPanel (stage files, Continue, Schedule) against a
 * stubbed POST /api/posts that answers each row differently, and renders the
 * two results lists (BatchResultsScreen for the panels, BatchResults for the
 * composer) with notices.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/lib/upload/video-upload", () => ({
  uploadVideoFile: vi.fn(async (file: File) => ({ videoId: `vid-${file.name}` })),
  isUploadCancelled: () => false,
}));
vi.mock("@/components/posts/composer/use-premium-rail-gate", () => ({
  usePremiumRailGate: () => ({ gate: null, loading: false, failed: false, reload: async () => {} }),
}));
vi.mock("@/components/ui/DateTimePicker", () => ({
  DateTimePicker: ({ value }: { value: string }) => <div data-testid="datetime-picker">{value}</div>,
}));
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn() }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toastMock }));

import { BatchPostPanel } from "@/components/posts/composer/BatchPostPanel";
import { BatchPlanPanel } from "@/components/posts/composer/BatchPlanPanel";
import { BatchResults } from "@/components/posts/composer/BatchResults";
import { BatchResultsScreen } from "@/components/posts/composer/BatchResultsScreen";
import { boostedSaveNotice } from "@/components/posts/SwelloSubmissionStatus";

const CAMPAIGNS = [{
  id: "c1", name: "Glow", fulfilment: "BOOSTED" as const,
  connectedAccounts: [{ id: "acc-1", platform: "INSTAGRAM", username: "glow.skin", tokenExpiresAt: null }],
}];

/** By file name: the extra fields POST /api/posts answers beside `id`. */
let answers: Record<string, { status: number; body: Record<string, unknown> }>;
beforeEach(() => {
  vi.clearAllMocks();
  answers = {};
  vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url) === "/api/posts" && init?.method === "POST") {
      const { videoId } = JSON.parse(String(init.body)) as { videoId: string };
      const answer = answers[videoId.replace(/^vid-/, "")] ?? { status: 201, body: {} };
      return new Response(JSON.stringify({ id: `post-${videoId}`, ...answer.body }), { status: answer.status });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  }));
});

async function runBatch(names: string[]) {
  const user = userEvent.setup();
  const view = render(
    <BatchPostPanel
      creditBalance={{ metered: true, plan: "MAX", balanceCredits: 30, monthlyAllotmentCredits: 190, postCostCredits: 0.5, editCostCredits: 4, accountStatus: "ACTIVE", currentCycleKey: null, lowBalance: false }}
      campaigns={CAMPAIGNS}
      onBack={vi.fn()}
      onScheduled={vi.fn()}
      onConnectAccounts={vi.fn()}
      allowance={null}
    />,
  );
  const input = view.container.querySelector('[data-testid="batch-file-input"]') as HTMLInputElement;
  await user.upload(input, names.map(name => new File([new Uint8Array([1])], name, { type: "video/mp4" })));
  await user.click(screen.getByRole("button", { name: /Continue/ }));
  await user.click(screen.getByRole("button", { name: /Schedule \d+ videos?/ }));
  await waitFor(() => expect(screen.getByTestId("batch-summary").textContent).not.toMatch(/ of \d+ done\./));
  return screen.getByTestId("batch-summary").textContent;
}

const rowFor = (name: string) => screen.getAllByRole("listitem").find(li => li.textContent?.includes(name))!;

describe("BatchPostPanel: each row is honest", () => {
  it("an all-success batch keeps 'All N scheduled.'", async () => {
    expect(await runBatch(["a.mp4", "b.mp4"])).toBe("All 2 scheduled.");
    expect(screen.queryByTestId(/^batch-boosted-/)).toBeNull();
  });

  it("names every outcome in the summary and never says 'All N scheduled'", async () => {
    answers = {
      "held.mp4": { status: 201, body: { held: true, swello: "RECEIPT_PENDING" } },
      "refused.mp4": { status: 201, body: { swello: "REFUSED", scheduleWarning: "Refused: outside the posting window." } },
      "blocked.mp4": { status: 201, body: { swello: "BLOCKED" } },
    };
    const summary = await runBatch(["ok1.mp4", "ok2.mp4", "held.mp4", "refused.mp4", "blocked.mp4"]);
    expect(summary).toBe("2 scheduled, 1 waiting for approval, 2 not taken by the posting partner.");
    expect(summary).not.toMatch(/All \d+ scheduled/);
  });

  it.each([
    ["held", { held: true, swello: "RECEIPT_PENDING" }, 201, /on hold/i, "1 waiting for approval."],
    ["refused", { swello: "REFUSED", scheduleWarning: "The partner refused this time." }, 201, /refused this time/, "1 not taken by the posting partner."],
    ["blocked", { swello: "BLOCKED" }, 201, /not sent to the posting partner/i, "1 not taken by the posting partner."],
    ["disabled", { swello: "DISABLED" }, 201, /switched off/i, "1 not taken by the posting partner."],
    ["pending", { swello: "PENDING_CONFIRMATION" }, 201, /waiting for them to confirm/i, "1 not confirmed by the posting partner yet."],
    ["unconfirmed", {}, 202, /not confirmed it yet/i, "1 not confirmed by the posting partner yet."],
    ["sent", { held: false, swello: "RECEIPT_PENDING" }, 201, /sent to the posting partner/i, "1 sent to the posting partner."],
  ] as const)("a %s row says so on its own line, without a green check", async (name, body, status, sentence, line) => {
    answers = { [`${name}.mp4`]: { status, body } };
    expect(await runBatch([`${name}.mp4`])).toBe(line);
    const row = rowFor(`${name}.mp4`);
    expect(within(row).getByTestId(/^batch-boosted-/).textContent).toMatch(sentence);
    expect(row.querySelector(".text-\\[var\\(--color-success\\)\\]")).toBeNull();
    expect(toastMock.success).not.toHaveBeenCalled();
  });
});

describe("the results lists render a notice only on a landed row", () => {
  const held = boostedSaveNotice(201, { held: true }, "");
  const refused = boostedSaveNotice(201, { swello: "REFUSED" }, "");
  const ok = boostedSaveNotice(201, {}, "");

  it("BatchResults (the composer's list): held and refused rows carry their sentence; a success keeps its check", () => {
    render(
      <BatchResults
        outcomes={[{ ref: "r1", status: "created", postId: "p1" }, { ref: "r2", status: "created", postId: "p2" }, { ref: "r3", status: "created", postId: "p3" }, { ref: "r4", status: "failed", phase: "post", code: "REFUSED", message: "No." }]}
        labels={{ r1: "One", r2: "Two", r3: "Three", r4: "Four" }}
        handsOff={false}
        onRetry={vi.fn()}
        onDone={vi.fn()}
        retrying={false}
        notices={{ r1: ok, r2: held, r3: refused, r4: held }}
        summaryLine="1 scheduled, 1 waiting for approval, 1 not taken by the posting partner, 1 failed."
      />,
    );
    expect(screen.getByTestId("batch-results-line").textContent).toBe("1 scheduled, 1 waiting for approval, 1 not taken by the posting partner, 1 failed.");
    expect(screen.queryByTestId("batch-boosted-r1")).toBeNull();
    expect(screen.getByTestId("batch-boosted-r2").textContent).toMatch(/on hold/i);
    expect(screen.getByTestId("batch-boosted-r3").textContent).toMatch(/did not accept/i);
    // A failed row is reported by its own message, never as a Boosted notice.
    expect(screen.queryByTestId("batch-boosted-r4")).toBeNull();
    expect(screen.getByTestId("batch-result-r1").querySelector(".text-\\[var\\(--color-success\\)\\]")).not.toBeNull();
    expect(screen.getByTestId("batch-result-r2").querySelector(".text-\\[var\\(--color-success\\)\\]")).toBeNull();
  });

  it("BatchResults keeps its own line when no summary is given", () => {
    render(<BatchResults outcomes={[{ ref: "r1", status: "created", postId: "p1" }]} labels={{ r1: "One" }} handsOff={false} onRetry={vi.fn()} onDone={vi.fn()} retrying={false} />);
    expect(screen.getByTestId("batch-results-line").textContent).toBe("All 1 are in your planner.");
  });

  it("BatchResultsScreen (the panels' list): a held row is not a green check", () => {
    render(
      <BatchResultsScreen
        items={[{ ref: "r1", filename: "one.mp4" }, { ref: "r2", filename: "two.mp4" }] as never}
        outcomes={[{ ref: "r1", status: "planned", postId: "p1" }, { ref: "r2", status: "planned", postId: "p2" }] as never}
        progress={{}}
        running={false}
        runningTitle="Running"
        doneTitle="Done"
        summaryLine="1 scheduled, 1 waiting for approval."
        retryable={0}
        onRetry={vi.fn()}
        onStop={vi.fn()}
        onDone={vi.fn()}
        notices={{ r2: held }}
      />,
    );
    expect(screen.queryByTestId("batch-boosted-r1")).toBeNull();
    expect(screen.getByTestId("batch-boosted-r2").textContent).toMatch(/on hold/i);
    expect(screen.getByTestId("batch-row-r1").querySelector(".text-\\[var\\(--color-success\\)\\]")).not.toBeNull();
    expect(screen.getByTestId("batch-row-r2").querySelector(".text-\\[var\\(--color-success\\)\\]")).toBeNull();
  });
});

describe("BatchPlanPanel: a batch-plan row the posting partner answered is honest too", () => {
  async function plan(extra: Record<string, unknown>[]) {
    const fetchStub = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { items: { ref: string }[] };
      return new Response(JSON.stringify({ outcomes: body.items.map((i, n) => ({ ref: i.ref, status: "planned", postId: `post-${n}`, ...extra[n] })) }), { status: 200 });
    });
    render(
      <BatchPlanPanel
        campaigns={[{ id: "c1", name: "Glow Skincare" }]}
        allowance={{ limit: null, remaining: null }}
        editGate={null}
        autoEditGate={null}
        onBack={vi.fn()}
        onPlanned={vi.fn()}
        runDeps={{ uploadVideo: async () => ({ videoId: "vid-1" }), fetch: fetchStub as unknown as typeof fetch, isCancelled: () => false }}
      />,
    );
    fireEvent.change(screen.getByTestId("batch-file-input"), { target: { files: extra.map((_, i) => new File([new Uint8Array([1])], `clip-${i + 1}.mp4`, { type: "video/mp4" })) } });
    fireEvent.click(screen.getByTestId("batch-continue"));
    fireEvent.click(screen.getByRole("button", { name: /^Plan \d+ videos? · Free$/ }));
    await waitFor(() => expect(screen.getByTestId("batch-summary").textContent).not.toMatch(/ of \d+ done\./));
    return screen.getByTestId("batch-summary").textContent;
  }

  it("plain planned rows keep 'All N planned.'", async () => {
    expect(await plan([{}, {}])).toMatch(/^All 2 planned\./);
  });

  it("a held or refused row is named, never folded into 'planned'", async () => {
    expect(await plan([{}, { held: true, swello: "RECEIPT_PENDING" }, { swello: "REFUSED" }])).toBe("1 planned, 1 waiting for approval, 1 not taken by the posting partner.");
    expect(screen.getAllByTestId(/^batch-boosted-/)).toHaveLength(2);
  });
});
