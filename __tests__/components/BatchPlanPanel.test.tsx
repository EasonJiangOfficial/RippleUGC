// @vitest-environment jsdom
/**
 * BatchPlanPanel — the surface, and the two things only the component can get
 * wrong: WHAT IT SHOWS ABOUT MONEY, and WHETHER DRIVE IS OPTIONAL.
 *
 * The rules themselves are pinned without a DOM
 * (`__tests__/lib/planner/batch-plan.test.ts` and `…-run.test.ts`). What is
 * asserted here is the wiring: that a plain batch renders no price, that an
 * unaffordable batch renders the shortfall and refuses to start, that the
 * upload source works with no Google involvement at all, and that the day-cap
 * warning appears BEFORE the button rather than after it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { PREMIUM_RAIL_CREDIT_COST, type PremiumRailGate } from "@/lib/plan/premium-rail";

// ─── Mocks ──────────────────────────────────────────────────────────────────

const uploadVideoFile = vi.hoisted(() =>
  vi.fn(async (_file: File) => ({ videoId: "vid-1" })),
);
vi.mock("@/lib/upload/video-upload", () => ({
  uploadVideoFile: (file: File) => uploadVideoFile(file),
  isUploadCancelled: () => false,
}));

const gateRef = vi.hoisted(() => ({ current: null as PremiumRailGate | null }));
vi.mock("@/components/posts/composer/use-premium-rail-gate", () => ({
  usePremiumRailGate: () => ({
    gate: gateRef.current,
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

const toastCalls = vi.hoisted(() => ({ error: [] as string[], warning: [] as string[] }));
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

// ─── Fixtures ───────────────────────────────────────────────────────────────

function gate(over: Partial<PremiumRailGate> = {}): PremiumRailGate {
  return {
    plan: "PRO",
    planEligible: true,
    railAvailable: true,
    creditMetered: true,
    balanceCredits: 1000,
    requiredCredits: PREMIUM_RAIL_CREDIT_COST,
    accountStatus: "ACTIVE",
    ...over,
  };
}

function videoFile(name: string): File {
  return new File([new Uint8Array([1, 2, 3])], name, { type: "video/mp4" });
}

function renderPanel(over: Partial<React.ComponentProps<typeof BatchPlanPanel>> = {}) {
  return render(
    <BatchPlanPanel
      campaigns={[{ id: "c1", name: "Glow" }]}
      onBack={vi.fn()}
      onPlanned={vi.fn()}
      allowance={null}
      {...over}
    />,
  );
}

/** Stage `n` files through the real file input, then move to the plan screen. */
async function stageAndContinue(
  user: ReturnType<typeof userEvent.setup>,
  n: number,
) {
  const input = screen.getByTestId("batch-file-input") as HTMLInputElement;
  await user.upload(
    input,
    Array.from({ length: n }, (_, i) => videoFile(`clip-${i + 1}.mp4`)),
  );
  await user.click(screen.getByRole("button", { name: /^Continue$/ }));
  await screen.findByRole("heading", { name: /When should these go out\?/i });
}

beforeEach(() => {
  vi.clearAllMocks();
  gateRef.current = null;
  toastCalls.error.length = 0;
  toastCalls.warning.length = 0;
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ direct upload works with NO Drive involvement", () => {
  it("offers Upload FIRST and selected by default", async () => {
    renderPanel();
    const upload = screen.getByRole("tab", { name: /Upload files/i });
    expect(upload).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: /Google Drive folder/i })).toHaveAttribute(
      "aria-selected",
      "false",
    );
  });

  it("stages files and reaches the plan screen without touching a Drive endpoint", async () => {
    // The epic removed Drive as a REQUIREMENT; the deleted BatchDriveModal made
    // the folder scan step one of a linear flow, so this is the regression.
    const user = userEvent.setup();
    renderPanel();
    await stageAndContinue(user, 3);

    const fetchMock = globalThis.fetch as unknown as { mock: { calls: unknown[][] } };
    for (const call of fetchMock.mock.calls) {
      expect(String(call[0])).not.toContain("drive");
    }
  });

  it("still OFFERS Drive as a peer source", async () => {
    // Kept, deliberately: an editor who delivers into a Drive folder is a real
    // creator, and this is the door for them.
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole("tab", { name: /Google Drive folder/i }));
    expect(
      screen.getByLabelText(/Google Drive folder link/i),
    ).toBeInTheDocument();
  });

  it("blocks Continue with nothing staged", async () => {
    renderPanel();
    expect(screen.getByRole("button", { name: /^Continue$/ })).toBeDisabled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ a plain batch shows no price anywhere", () => {
  it("renders NO credit sentence with the premium mark off", async () => {
    gateRef.current = gate();
    const user = userEvent.setup();
    renderPanel();
    await stageAndContinue(user, 20);

    expect(screen.getByTestId("batch-premium-block")).toBeInTheDocument();
    expect(screen.queryByTestId("batch-premium-cost")).toBeNull();
    expect(screen.queryByText(/credits/i)).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ the premium total is quoted BEFORE the commit, as one number", () => {
  it("shows N x per-post as a single total the moment the mark is on", async () => {
    gateRef.current = gate({ balanceCredits: 1000 });
    const user = userEvent.setup();
    renderPanel();
    await stageAndContinue(user, 20);

    await user.click(screen.getByTestId("batch-premium-toggle"));

    const cost = await screen.findByTestId("batch-premium-cost");
    expect(cost).toHaveTextContent(String(PREMIUM_RAIL_CREDIT_COST * 20));
    // And it is on screen while the button is still unpressed.
    expect(
      screen.getByRole("button", { name: /Plan 20 videos/i }),
    ).toBeInTheDocument();
  });

  it("⛳ blocks the run when the balance covers ONE post but not the batch", async () => {
    // The single-post affordability gate would have let this through.
    gateRef.current = gate({ balanceCredits: PREMIUM_RAIL_CREDIT_COST });
    const user = userEvent.setup();
    renderPanel();
    await stageAndContinue(user, 20);
    await user.click(screen.getByTestId("batch-premium-toggle"));

    // The refusal names the TOTAL, so "top up" is an actionable amount…
    expect(await screen.findByTestId("batch-premium-blocked")).toHaveTextContent(
      String(PREMIUM_RAIL_CREDIT_COST * 20),
    );
    // …and it is not stacked on a second sentence about the same number.
    expect(screen.queryByTestId("batch-premium-cost")).toBeNull();

    // The button is disabled, with the reason on screen rather than fired as a
    // toast on press.
    const go = screen.getByRole("button", { name: /Plan 20 videos/i });
    expect(go).toBeDisabled();
    await user.click(go);
    expect(uploadVideoFile).not.toHaveBeenCalled();
  });

  it("⛳ the block is DERIVED from the offer, not a static prop", async () => {
    // Un-marking premium makes the batch free again, so the button must come
    // back. A hard-coded `disabled` would strand a creator who did exactly what
    // the refusal told them to do ("…or unmark some").
    gateRef.current = gate({ balanceCredits: PREMIUM_RAIL_CREDIT_COST });
    const user = userEvent.setup();
    renderPanel();
    await stageAndContinue(user, 20);

    const go = screen.getByRole("button", { name: /Plan 20 videos/i });
    expect(go).toBeEnabled();

    await user.click(screen.getByTestId("batch-premium-toggle"));
    expect(go).toBeDisabled();

    await user.click(screen.getByTestId("batch-premium-toggle"));
    expect(go).toBeEnabled();
    expect(screen.queryByTestId("batch-premium-blocked")).toBeNull();
  });

  it("hides the mark entirely when the rail is not offerable", async () => {
    // `resolvePublishRouting` would silently downgrade — a control here would
    // be a switch that appears to buy something and does not.
    gateRef.current = gate({ railAvailable: false });
    const user = userEvent.setup();
    renderPanel();
    await stageAndContinue(user, 2);
    expect(screen.queryByTestId("batch-premium-block")).toBeNull();
  });

  it("hides the mark while the gate is still unknown", async () => {
    gateRef.current = null;
    const user = userEvent.setup();
    renderPanel();
    await stageAndContinue(user, 2);
    expect(screen.queryByTestId("batch-premium-block")).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ the day cap is warned about BEFORE the button", () => {
  it("names how many will not land today", async () => {
    const user = userEvent.setup();
    renderPanel({ allowance: { limit: 40, remaining: 3 } });
    await stageAndContinue(user, 5);

    const warning = screen.getByTestId("batch-cap-warning");
    expect(warning).toHaveTextContent("40");
    expect(warning).toHaveTextContent("3");
    expect(warning.textContent).toMatch(/last 2 won't be planned today/i);
  });

  it("says nothing when the whole batch fits", async () => {
    const user = userEvent.setup();
    renderPanel({ allowance: { limit: 40, remaining: 40 } });
    await stageAndContinue(user, 5);
    expect(screen.queryByTestId("batch-cap-warning")).toBeNull();
  });

  it("⛳ an uncapped plan (remaining null) is never warned", async () => {
    // A `?? 0` read of the JSON null would warn an ADMIN that none of their
    // batch will land.
    const user = userEvent.setup();
    renderPanel({ allowance: { limit: null, remaining: null } });
    await stageAndContinue(user, 30);
    expect(screen.queryByTestId("batch-cap-warning")).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ a partial failure keeps the successes and offers a scoped retry", () => {
  it("reports per item and offers to retry only the failures", async () => {
    const user = userEvent.setup();
    uploadVideoFile.mockImplementation(async (file: File) => {
      if (file.name === "clip-2.mp4") throw new Error("connection reset");
      return { videoId: `vid-${file.name}` };
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).includes("/api/posts/batch-plan") && init?.method === "POST") {
          const sent = JSON.parse(String(init.body)) as { items: { ref: string }[] };
          return {
            ok: true,
            status: 200,
            json: async () => ({
              outcomes: sent.items.map((i) => ({
                ref: i.ref,
                status: "planned",
                postId: `post-${i.ref}`,
              })),
            }),
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      }),
    );

    const onPlanned = vi.fn();
    renderPanel({ onPlanned });
    await stageAndContinue(user, 3);
    await user.click(screen.getByRole("button", { name: /Plan 3 videos/i }));

    await waitFor(() =>
      expect(screen.getByTestId("batch-summary")).toHaveTextContent(
        "2 of 3 planned, 1 failed",
      ),
    );
    expect(screen.getByText(/connection reset/i)).toBeInTheDocument();
    // Exactly one retryable failure — not three.
    expect(
      screen.getByRole("button", { name: /Retry 1 failure/i }),
    ).toBeInTheDocument();
    expect(onPlanned).toHaveBeenCalled();
  });

  it("⛳ offers NO retry when the only failure is the day cap", async () => {
    // It would re-fail until midnight; a button guaranteed to do nothing is
    // worse than no button.
    const user = userEvent.setup();
    uploadVideoFile.mockImplementation(async () => ({ videoId: "vid-1" }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).includes("/api/posts/batch-plan") && init?.method === "POST") {
          const sent = JSON.parse(String(init.body)) as { items: { ref: string }[] };
          return {
            ok: true,
            status: 200,
            json: async () => ({
              outcomes: sent.items.map((i) => ({
                ref: i.ref,
                status: "failed",
                phase: "plan",
                code: "DAY_CAP_REACHED",
                message: "Daily post limit reached (40/day).",
              })),
            }),
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      }),
    );

    renderPanel();
    await stageAndContinue(user, 2);
    await user.click(screen.getByRole("button", { name: /Plan 2 videos/i }));

    await waitFor(() =>
      expect(screen.getByTestId("batch-summary")).toHaveTextContent(
        /None planned/i,
      ),
    );
    expect(screen.queryByTestId("batch-retry")).toBeNull();
  });
});
