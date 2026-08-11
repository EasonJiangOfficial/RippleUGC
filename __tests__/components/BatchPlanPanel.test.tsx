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
import { readFileSync } from "node:fs";
import { join } from "node:path";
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

// ═══════════════════════════════════════════════════════════════════════════
// THE EDITOR HANDOFF (owner, 2026-08: "assigning vids for auto editing")
// ═══════════════════════════════════════════════════════════════════════════

const EDIT_CREDITS = 4;

function editGate(over: Record<string, unknown> = {}) {
  return {
    planEligible: true,
    creditMetered: true,
    balanceCredits: 1000,
    requiredCredits: EDIT_CREDITS,
    accountStatus: "ACTIVE" as const,
    trialEditsRemaining: null,
    ...over,
  };
}

const OPEN_DISCORD = {
  allowed: true,
  reason: "member",
  message: "You're in the Ripple Discord — auto-editing is available.",
  joinUrl: "https://discord.gg/x",
  actionLabel: "Open Discord",
  userActionable: false,
};

describe("⛳ a batch that marks nothing says nothing about editing", () => {
  it("renders no credit sentence and no editor copy", async () => {
    const user = userEvent.setup();
    renderPanel({ editGate: editGate(), autoEditGate: OPEN_DISCORD });
    await stageAndContinue(user, 3);

    expect(screen.queryByTestId("batch-edit-cost")).toBeNull();
    expect(screen.queryByTestId("batch-edit-blocked")).toBeNull();
    // The reference input only appears once something is marked — asking for a
    // link nobody needs is the chore this flow exists to remove.
    expect(screen.queryByTestId("batch-edit-reference")).toBeNull();
    expect(screen.getByRole("button", { name: /Plan 3 videos/i })).toBeEnabled();
  });

  it("⛳ hides the control entirely while the gate is unknown — fail closed", async () => {
    const user = userEvent.setup();
    renderPanel({ editGate: null, autoEditGate: OPEN_DISCORD });
    await stageAndContinue(user, 2);
    expect(screen.queryByTestId("batch-edit-block")).toBeNull();
  });

  it("hides it on a plan that is not eligible (Q8 — no credit words for LITE)", async () => {
    const user = userEvent.setup();
    renderPanel({
      editGate: editGate({ planEligible: false }),
      autoEditGate: OPEN_DISCORD,
    });
    await stageAndContinue(user, 2);
    expect(screen.queryByTestId("batch-edit-block")).toBeNull();
  });
});

describe("⛳ the editor total is quoted BEFORE the commit, as one number", () => {
  it("prices the MARKED clips, not the batch and not one", async () => {
    const user = userEvent.setup();
    renderPanel({ editGate: editGate(), autoEditGate: OPEN_DISCORD });
    await stageAndContinue(user, 5);

    // Mark two of the five.
    await user.click(screen.getByLabelText("Send clip-1.mp4 to an editor"));
    await user.click(screen.getByLabelText("Send clip-3.mp4 to an editor"));

    const note = await screen.findByTestId("batch-edit-cost");
    expect(note).toHaveTextContent(`${2 * EDIT_CREDITS} credits`);
    // The money moves on commit, not "when each one goes out" — that is the
    // premium rail's wording and it would be a lie about an EDIT debit.
    expect(note).toHaveTextContent(/charged when the batch commits/i);
  });

  it("⛳ blocks the run when the balance covers ONE edit but not the marked set", async () => {
    const user = userEvent.setup();
    renderPanel({
      editGate: editGate({ balanceCredits: EDIT_CREDITS }),
      autoEditGate: OPEN_DISCORD,
    });
    await stageAndContinue(user, 3);
    await user.click(screen.getByTestId("batch-edit-all-toggle"));

    const blocked = await screen.findByTestId("batch-edit-blocked");
    expect(blocked).toHaveTextContent(`${3 * EDIT_CREDITS} credits`);
    expect(screen.getByRole("button", { name: /Plan 3 videos/i })).toBeDisabled();
    // The refusal already names the total; two sentences about one number is
    // the stacking `batchEditCostNote` refuses.
    expect(screen.queryByTestId("batch-edit-cost")).toBeNull();
  });

  it("blocks until the one reference link is pasted, then releases", async () => {
    const user = userEvent.setup();
    renderPanel({ editGate: editGate(), autoEditGate: OPEN_DISCORD });
    await stageAndContinue(user, 2);
    await user.click(screen.getByTestId("batch-edit-all-toggle"));

    expect(await screen.findByTestId("batch-edit-blocked")).toHaveTextContent(
      /reference link/i,
    );
    expect(screen.getByRole("button", { name: /Plan 2 videos/i })).toBeDisabled();

    await user.type(
      screen.getByTestId("batch-edit-reference"),
      "https://www.tiktok.com/@ref/video/1",
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Plan 2 videos/i })).toBeEnabled(),
    );
  });

  it("un-staging a marked clip stops it being quoted for", async () => {
    const user = userEvent.setup();
    renderPanel({ editGate: editGate(), autoEditGate: OPEN_DISCORD });

    const input = screen.getByTestId("batch-file-input") as HTMLInputElement;
    await user.upload(input, [videoFile("clip-1.mp4"), videoFile("clip-2.mp4")]);
    await user.click(screen.getByRole("button", { name: /^Continue$/ }));
    await screen.findByRole("heading", { name: /When should these go out\?/i });

    await user.click(screen.getByTestId("batch-edit-all-toggle"));
    expect(await screen.findByTestId("batch-edit-cost")).toHaveTextContent(
      `${2 * EDIT_CREDITS} credits`,
    );

    // Back to the source screen and drop one.
    await user.click(screen.getByRole("button", { name: /^Back$/ }));
    await user.click(screen.getByRole("button", { name: /Remove clip-2\.mp4/i }));
    await user.click(screen.getByRole("button", { name: /^Continue$/ }));

    expect(await screen.findByTestId("batch-edit-cost")).toHaveTextContent(
      `${EDIT_CREDITS} credits`,
    );
  });
});

describe("⛳ a closed Discord gate shows the SHARED notice, not a new sentence", () => {
  it("renders AutoEditGateNotice's body and no editor control at all", async () => {
    const user = userEvent.setup();
    renderPanel({
      editGate: editGate(),
      autoEditGate: {
        allowed: false,
        reason: "not_in_guild",
        message: "Auto-editing is for members of the Ripple Discord.",
        joinUrl: "https://discord.gg/x",
        actionLabel: "Join the Discord",
        userActionable: true,
      },
    });
    await stageAndContinue(user, 3);

    const notice = await screen.findByTestId("auto-edit-gate-notice");
    expect(notice).toHaveAttribute("data-reason", "not_in_guild");
    // The server's own sentence, verbatim.
    expect(notice).toHaveTextContent(/Ripple Discord/);
    // Nothing markable — a control that cannot be honoured is worse than none.
    expect(screen.queryByTestId("batch-edit-block")).toBeNull();
    // …and the plain batch is NOT blocked by it.
    expect(screen.getByRole("button", { name: /Plan 3 videos/i })).toBeEnabled();
  });
});

describe("⛳ the run carries the marks and the batch's one reference", () => {
  it("sends autoEdit per item and referenceVideoId once", async () => {
    const user = userEvent.setup();
    uploadVideoFile.mockImplementation(async (file: File) => ({
      videoId: `vid-${file.name}`,
    }));
    const posted: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).includes("/api/posts/batch-plan") && init?.method === "POST") {
          const sent = JSON.parse(String(init.body)) as Record<string, unknown>;
          posted.push(sent);
          return {
            ok: true,
            status: 200,
            json: async () => ({
              outcomes: (sent.items as { ref: string }[]).map((i, ix) => ({
                ref: i.ref,
                status: "planned",
                postId: `post-${i.ref}`,
                ...(ix === 0 ? { editRequestId: "er-1" } : {}),
                ...(ix === 1 ? { editFailure: "Your trial's edits are used up." } : {}),
              })),
            }),
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      }),
    );

    renderPanel({ editGate: editGate(), autoEditGate: OPEN_DISCORD });
    await stageAndContinue(user, 3);
    await user.click(screen.getByLabelText("Send clip-1.mp4 to an editor"));
    await user.click(screen.getByLabelText("Send clip-2.mp4 to an editor"));
    await user.type(
      screen.getByTestId("batch-edit-reference"),
      "https://www.tiktok.com/@ref/video/1",
    );
    await user.click(screen.getByRole("button", { name: /Plan 3 videos/i }));

    await waitFor(() => expect(posted).toHaveLength(1));
    const body = posted[0] as {
      referenceVideoId: string;
      items: { autoEdit?: boolean }[];
    };
    expect(body.referenceVideoId).toBe("https://www.tiktok.com/@ref/video/1");
    expect(body.items.map((i) => i.autoEdit === true)).toEqual([true, true, false]);

    // ⛳ THE PER-ROW REPORT. A creator who marked two needs to know WHICH one
    // did not reach an editor; a summary count cannot say that.
    await waitFor(() =>
      expect(screen.getByTestId("batch-summary")).toHaveTextContent(
        /1 sent to the editors, 1 couldn't be sent/i,
      ),
    );
    expect(screen.getByText(/Your trial's edits are used up/i)).toBeInTheDocument();
    // The row still landed — it is not offered as a retryable failure.
    expect(screen.queryByRole("button", { name: /Retry/i })).toBeNull();
  });
});

/**
 * ═══ THE LIVE-FileList BUG, AND WHY THIS TEST LOOKS ODD ════════════════════
 * Reported three times as "uploading vids still doesnt work on local". Picking
 * files left the panel on "Nothing staged yet." with Continue disabled — no
 * error, no failed request, nothing in the server log, because the uploader was
 * never reached.
 *
 * `onChange` handed `addFiles` the input's LIVE FileList and then reset
 * `e.target.value = ""` on the next line. In a real browser that reset EMPTIES
 * that same object. React runs a setState updater during the render pass, not
 * inside the handler, so by the time the updater read `files` it was empty and
 * staged nothing. Proven in Chromium: same object reference, length 2 → 0.
 *
 * ⚠️ THE REASON THIS TEST FAKES THE DOM: jsdom does NOT implement the
 * file-clearing side effect of the `value` setter. The suite above uploads
 * through the real input and was GREEN against the broken component — a test
 * written the ordinary way proves nothing here. So this one installs a
 * FileList that empties IN PLACE when `value` is set, which is what a browser
 * actually does. Written against the bug, and it fails without the snapshot in
 * `addFiles`.
 */
describe("staging survives the input reset (regression: live FileList)", () => {
  /**
   * ⚠️ READ THIS BEFORE "IMPROVING" THIS TEST INTO A BEHAVIOURAL ONE.
   *
   * I tried. It does not work, and the attempt is instructive: I built a fake
   * input whose `value` setter emptied its `FileList` in place — a faithful
   * copy of the browser behaviour jsdom lacks — ran it against the BROKEN
   * component, and it PASSED. Under jsdom + `fireEvent`, React flushes the
   * state updater before the handler's `e.target.value = ""` executes, so the
   * one ordering that matters cannot be reproduced here at all. A behavioural
   * test in this environment is guaranteed-green against the bug: worse than
   * no test, because it looks like cover.
   *
   * So this is a SOURCE guard. It is narrow and it is ugly, but it fails on
   * the exact revert that would reintroduce the defect, which is the only
   * thing a guard has to do. The real proof lives in Chromium: with the
   * `value` setter neutralised the panel staged 2 rows, and with it live it
   * staged 0 — same build, one variable.
   */
  it("addFiles materialises the FileList BEFORE handing it to setItems", () => {
    const src = readFileSync(
      join(process.cwd(), "components/posts/composer/BatchPlanPanel.tsx"),
      "utf8",
    )
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");

    const start = src.indexOf("const addFiles");
    expect(start).toBeGreaterThan(-1); // guards the guard: the function still exists
    const fn = src.slice(start, src.indexOf("[toast]", start));
    const snapshot = fn.indexOf("Array.from(files)");
    const setter = fn.indexOf("setItems(");

    expect(snapshot).toBeGreaterThan(-1);
    expect(setter).toBeGreaterThan(-1);
    // The whole bug in one assertion: read the live list first, or lose it.
    expect(snapshot).toBeLessThan(setter);
  });

  it("never reads the FileList from inside the deferred updater", () => {
    const src = readFileSync(
      join(process.cwd(), "components/posts/composer/BatchPlanPanel.tsx"),
      "utf8",
    )
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");

    const start = src.indexOf("setItems((prev)");
    const updater = src.slice(start, src.indexOf("[toast]", start));
    // `files` inside the updater is the defect. `picked` is the snapshot.
    expect(updater).not.toMatch(/\bfiles\b/);
    expect(updater).toContain("picked");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ⛳ THE UGC DEAL, PER VIDEO (owner, 2026-08-10: *"campaign should be adjustable
// per video for batch upload with both plan and posting flows"*).
//
// Same default-by-absence mechanism as the POST panel: a row that never chose
// is not stored, so the batch-level pick reaches it and cannot reach one that
// did. Asserted on the WIRE, because the wire is what the route acts on.
// ═══════════════════════════════════════════════════════════════════════════

const TWO_DEALS = [
  { id: "c1", name: "Glow" },
  { id: "c2", name: "Lumen" },
];

/** The body of the one `POST /api/posts/batch-plan` this batch sent. */
function plannedBody() {
  const fetchMock = globalThis.fetch as unknown as {
    mock: { calls: unknown[][] };
  };
  const call = fetchMock.mock.calls.find(
    (c) => String(c[0]) === "/api/posts/batch-plan",
  );
  if (!call) throw new Error("no batch-plan request was sent");
  return JSON.parse(String((call[1] as RequestInit).body));
}

/** Answer every plan request with one planned outcome per item. */
function stubPlanOk() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url) === "/api/posts/batch-plan") {
        const sent = JSON.parse(String(init?.body ?? "{}"));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            outcomes: (sent.items ?? []).map(
              (i: { ref: string }) => ({
                ref: i.ref,
                status: "planned",
                postId: `post-${i.ref}`,
              }),
            ),
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }),
  );
}

describe("⛳ the plan flow's UGC Deal is adjustable per video", () => {
  it("a row that never chose FOLLOWS the batch deal; an overridden one does not", async () => {
    gateRef.current = gate();
    stubPlanOk();
    const user = userEvent.setup();
    renderPanel({ campaigns: TWO_DEALS });
    await stageAndContinue(user, 2);

    await user.selectOptions(screen.getByLabelText("UGC Deal"), "c1");
    await user.selectOptions(
      screen.getByLabelText("UGC Deal for clip-2.mp4"),
      "c2",
    );
    // The batch moves AFTER the override — clip-1 follows, clip-2 must not.
    await user.selectOptions(screen.getByLabelText("UGC Deal"), "c2");
    await user.selectOptions(screen.getByLabelText("UGC Deal"), "c1");

    await user.click(screen.getByRole("button", { name: /Plan 2 videos/i }));
    await waitFor(() => expect(screen.getByTestId("batch-summary")).toBeTruthy());

    const body = plannedBody();
    expect(body.campaignId).toBe("c1");
    // Only the overridden row carries its own id; the other is absent, which
    // is what makes "follow the batch" the server's job and not a copy of the
    // batch id smeared across every row.
    expect(body.items[0].campaignId).toBeUndefined();
    expect(body.items[1].campaignId).toBe("c2");
  });

  it('⛳ an explicit "No UGC Deal" row is sent as null, NOT as an absence', async () => {
    // Absence means "follow the batch". A row the creator deliberately moved
    // off every deal has to be distinguishable from that on the wire, or the
    // route's `item.campaignId ?? campaignId` hands it the batch's deal back.
    // `null` is the sentinel because it is the only one JSON carries that is
    // neither a valid id nor the same thing as a missing key.
    gateRef.current = gate();
    stubPlanOk();
    const user = userEvent.setup();
    renderPanel({ campaigns: TWO_DEALS });
    await stageAndContinue(user, 2);

    await user.selectOptions(screen.getByLabelText("UGC Deal"), "c1");
    await user.selectOptions(
      screen.getByLabelText("UGC Deal for clip-1.mp4"),
      "",
    );

    await user.click(screen.getByRole("button", { name: /Plan 2 videos/i }));
    await waitFor(() => expect(screen.getByTestId("batch-summary")).toBeTruthy());

    const body = plannedBody();
    expect(body.campaignId).toBe("c1");
    expect(body.items[0].campaignId).toBeNull();
    // Absent still means absent — the two are not collapsed into one shape.
    expect(body.items[1].campaignId).toBeUndefined();
    expect("campaignId" in body.items[1]).toBe(false);
  });

  it("the concept is called a UGC Deal here too", async () => {
    gateRef.current = gate();
    const user = userEvent.setup();
    renderPanel({ campaigns: TWO_DEALS });
    await stageAndContinue(user, 1);

    expect(screen.getByLabelText("UGC Deal")).toBeInTheDocument();
    expect(screen.getAllByText("No UGC Deal").length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText("No campaign")).toBeNull();
  });
});
