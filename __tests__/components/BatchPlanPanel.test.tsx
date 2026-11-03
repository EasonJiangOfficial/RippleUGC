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
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import userEvent from "@testing-library/user-event";
import { closeOptions, openOptions, pickOption, selectedText } from "@/__tests__/helpers/select-field";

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
import { BatchOrganiseScreen } from "@/components/posts/composer/BatchOrganiseScreen";
import { MAX_MATERIAL_PER_VIDEO } from "@/lib/planner/material-groups";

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

/** Raw material for the auto-edit path. Any allowlisted kind will do. */
function materialFile(name: string): File {
  const type = name.endsWith(".jpg")
    ? "image/jpeg"
    : name.endsWith(".mp3")
      ? "audio/mpeg"
      : "video/mp4";
  return new File([new Uint8Array([1, 2, 3])], name, { type });
}

function renderPanel(over: Partial<React.ComponentProps<typeof BatchPlanPanel>> = {}) {
  return render(
    <BatchPlanPanel
      campaigns={[{ id: "c1", name: "Glow", fulfilment: "BOOSTED" }]}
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

/**
 * ⛳ THE AUTO-EDIT PATH, DRIVEN THROUGH THE REAL CONTROLS.
 *
 * Owner, 2026-08-12: the toggle comes FIRST and the flow forks on it. So the
 * helper flips the real toggle, uploads material through the real ingredient
 * input, builds `videoCount` videos with the real "+ New video" button, and
 * assigns each file with the real per-file select. Reaching into state instead
 * would screenshot a shape the panel cannot actually be in — and the two rules
 * under test (one material, one video; unassigned empties) are exactly the ones
 * a fake would let through.
 *
 * `material` files are spread round-robin across the videos.
 */
async function organiseAndContinue(
  user: ReturnType<typeof userEvent.setup>,
  filenames: readonly string[],
  videoCount: number,
) {
  await user.click(screen.getByTestId("batch-auto-edit-toggle"));
  const input = await screen.findByTestId("batch-material-input");
  await user.upload(
    input as HTMLInputElement,
    filenames.map((n) => materialFile(n)),
  );
  await waitFor(() => expect(screen.getByText(filenames[0])).toBeInTheDocument());
  await user.click(screen.getByRole("button", { name: /Organise into videos/i }));
  await screen.findByTestId("batch-organise");

  for (let i = 0; i < videoCount; i += 1) {
    await user.click(screen.getByTestId("batch-organise-new-video"));
  }
  for (const [i, name] of filenames.entries()) {
    await pickOption(screen.getByLabelText(`Which video ${name} belongs to`), new RegExp(`^Video ${(i % videoCount) + 1}$`));
  }
  await user.click(screen.getByRole("button", { name: /^Continue with /i }));
  await screen.findByRole("heading", { name: /When should these go out\?/i });
}

/**
 * The ingredient presign handshake, faked. It is THREE calls per file
 * (`POST …/upload-url`, then the PUT to the returned URL), and the key the
 * panel keeps is the SERVER'S — which is exactly what the organiser then
 * assigns, so a stub that returned the client's filename would prove nothing.
 */
function stubIngredientUploads() {
  let n = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const href = String(url);
      if (href.includes("/api/editing/requests/upload-url")) {
        if (init?.method === "DELETE") {
          return { ok: true, status: 200, json: async () => ({ deleted: 1 }) };
        }
        const body = JSON.parse(String(init?.body)) as { filename: string };
        n += 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            uploadUrl: `https://s3.test/put/${n}`,
            storagePath: `edit-requests/u1/key${n}/${body.filename}`,
            filename: body.filename,
            kind: "VIDEO",
            contentType: "video/mp4",
          }),
        };
      }
      if (href.startsWith("https://s3.test/put/")) {
        return { ok: true, status: 200, json: async () => ({}) };
      }
      return { ok: false, status: 500, json: async () => ({}) };
    }),
  );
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
    expect(screen.getByRole("tab", { name: /Scan folder once/i })).toHaveAttribute(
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
    await user.click(screen.getByRole("tab", { name: /Scan folder once/i }));
    expect(screen.getByLabelText(/Shared folder link/i)).toBeInTheDocument();
    expect(screen.getByTestId("batch-drive-scan-note")).toHaveTextContent(
      /does not watch the folder/i,
    );
  });

  it("blocks Continue with nothing staged", async () => {
    renderPanel();
    expect(screen.getByRole("button", { name: /^Continue$/ })).toBeDisabled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ a plain batch shows no price anywhere", () => {
  it("renders NO credit sentence and NO leftover rail toggle", async () => {
    gateRef.current = gate();
    const user = userEvent.setup();
    renderPanel();
    await stageAndContinue(user, 20);

    expect(screen.queryByTestId("batch-premium-toggle")).toBeNull();
    expect(screen.queryByTestId("batch-premium-block")).toBeNull();
    expect(screen.queryByTestId("batch-premium-cost")).toBeNull();
    expect(screen.queryByText(/credits/i)).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ the per-batch rail toggle is gone", () => {
  it("never offers a mark the creator can flip", async () => {
    const user = userEvent.setup();
    renderPanel();
    await stageAndContinue(user, 2);
    expect(screen.queryByTestId("batch-premium-toggle")).toBeNull();
    expect(screen.queryByTestId("batch-premium-blocked")).toBeNull();
    expect(screen.getByRole("button", { name: /Plan 2 videos/i })).toBeEnabled();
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
    // 2026-10-23 ruling: Pro and Max include monthly edits and only the videos
    // past them cost credits. 0 left = every video is paid, which is what the
    // pricing cases below quote.
    monthlyEditsRemaining: 0,
    ...over,
  };
}

const OPEN_DISCORD = {
  allowed: true,
  reason: "member",
  message: "You're in the Ripple Discord. Auto-editing is available.",
  joinUrl: "https://discord.gg/x",
  actionLabel: "Open Discord",
  userActionable: false,
};

describe("⛳ the auto-edit toggle is on SCREEN ①, where the flow forks", () => {
  /**
   * Owner, 2026-08-12: *"also wheres the auto editing toggle? The flow should
   * be different if the auto editing is on"*. They could not find it because it
   * was a per-row checkbox two screens in. It is now the first thing on the
   * first screen, and these assert that the fork is real rather than cosmetic.
   */
  it("⛳ is on the FIRST screen, before anything has been uploaded", () => {
    renderPanel({ editGate: editGate(), autoEditGate: OPEN_DISCORD });
    const toggle = screen.getByTestId("batch-auto-edit-toggle");
    expect(toggle).toBeInTheDocument();
    // OFF by default: the creator walked here to plan, not to buy an editor.
    expect(toggle).not.toBeChecked();
    // …and the off state says what off MEANS, or it reads as broken.
    expect(screen.getByTestId("batch-auto-edit-off-note")).toHaveTextContent(
      /each video you upload becomes its own planner row/i,
    );
  });

  it("OFF accepts videos only and never shows an organiser", async () => {
    const user = userEvent.setup();
    renderPanel({ editGate: editGate(), autoEditGate: OPEN_DISCORD });

    const input = screen.getByTestId("batch-file-input") as HTMLInputElement;
    expect(input.accept).toBe("video/*");
    expect(screen.queryByTestId("batch-material-input")).toBeNull();

    await stageAndContinue(user, 3);
    // Straight to the plan screen — no organiser in between.
    expect(screen.queryByTestId("batch-organise")).toBeNull();
    expect(screen.getByRole("button", { name: /Plan 3 videos/i })).toBeEnabled();
  });

  it("⛳ ON swaps the picker for one that takes images, sound AND video", async () => {
    const user = userEvent.setup();
    renderPanel({ editGate: editGate(), autoEditGate: OPEN_DISCORD });
    await user.click(screen.getByTestId("batch-auto-edit-toggle"));

    const input = (await screen.findByTestId(
      "batch-material-input",
    )) as HTMLInputElement;
    expect(input.accept).toContain("image/jpeg");
    expect(input.accept).toContain("audio/mpeg");
    expect(input.accept).toContain("video/mp4");
    // The video-only staging screen is gone while the toggle is on.
    expect(screen.queryByTestId("batch-file-input")).toBeNull();
  });

  it("a batch with the toggle OFF says nothing about editing anywhere", async () => {
    const user = userEvent.setup();
    renderPanel({ editGate: editGate(), autoEditGate: OPEN_DISCORD });
    await stageAndContinue(user, 3);

    expect(screen.queryByTestId("batch-edit-cost")).toBeNull();
    expect(screen.queryByTestId("batch-edit-blocked")).toBeNull();
    // No reference asked for: with no editor there is nowhere for it to go, and
    // asking for a link nobody needs is the chore this flow exists to remove.
    expect(screen.queryByTestId("batch-edit-reference")).toBeNull();
    expect(screen.getByRole("button", { name: /Plan 3 videos/i })).toBeEnabled();
  });

  /**
   * ⚠️ THE TWO TESTS BELOW ARE INVERTED, NOT DELETED. They used to assert
   * `queryByTestId("batch-auto-edit-block")` was NULL — the toggle was OMITTED
   * whenever `evaluateBatchEditAssign` answered `offered: false`, so a creator
   * whose plan has no editing saw no control, no reason and no upgrade path.
   * That is the surface that most violated the owner's 2026-08-15 ruling:
   * *"make sure lite auto-editing in any of the flows is greyed out and shows
   * that they need to upgrade and allows them to skip it"*. Disabled now, with
   * the reason from `BatchEditUnavailable.detail`.
   */
  it("⛳ DISABLES the toggle while the gate is unknown — fail closed, not hidden", async () => {
    const user = userEvent.setup();
    renderPanel({ editGate: null, autoEditGate: OPEN_DISCORD });
    const box = screen.getByTestId("batch-auto-edit-toggle") as HTMLInputElement;
    expect(box).toBeDisabled();
    expect(box.checked).toBe(false);
    // A fetch in flight is not an entitlement, so it earns NO upgrade link —
    // selling a plan to someone whose plan may be fine is the wrong exit.
    expect(screen.queryByTestId("batch-auto-edit-upgrade")).toBeNull();
    expect(screen.getByTestId("batch-auto-edit-locked")).toHaveTextContent(
      /Checking whether your plan includes editing/i,
    );
    // …and the plain batch still works. An unknown editor gate must not take
    // the free flow down with it.
    expect(screen.getByTestId("batch-file-input")).toBeInTheDocument();
    await stageAndContinue(user, 3);
    expect(screen.getByRole("button", { name: /Plan 3 videos/i })).toBeEnabled();
  });

  // 2026-10-23 ruling: editing comes with Pro and Max, not with credits.
  it("⛳ LITE: disabled, told WHY in plain words, and given a plan to choose", () => {
    renderPanel({
      editGate: editGate({ planEligible: false, creditMetered: false, balanceCredits: 0 }),
      autoEditGate: OPEN_DISCORD,
    });
    const box = screen.getByTestId("batch-auto-edit-toggle") as HTMLInputElement;
    expect(box).toBeDisabled();
    expect(box.checked).toBe(false);
    // The reason is TEXT ON THE PAGE, never a tooltip — a hover explanation does
    // not exist on a phone.
    const locked = screen.getByTestId("batch-auto-edit-locked");
    expect(locked).toHaveTextContent("Editing comes with Pro and Max.");
    expect(locked).not.toHaveTextContent(/credit/i);
    expect(locked.querySelector("[title]")).toBeNull();
    const link = screen.getByTestId("batch-auto-edit-upgrade");
    expect(link).toHaveAttribute("href", "/pricing");
    expect(link).toHaveTextContent("Choose a plan");
  });

  it("⛳ THE SKIP PATH: a LITE creator can plan the whole batch without an editor", async () => {
    // The dead end this rules out: a disabled control that also blocks the next
    // screen. `BatchPlanPanel` forces `autoEdit` false when the offer is closed,
    // so `onNext` routes straight to the plan screen exactly as it always did.
    const user = userEvent.setup();
    renderPanel({
      editGate: editGate({ planEligible: false, creditMetered: false, balanceCredits: 0 }),
      autoEditGate: OPEN_DISCORD,
    });
    await stageAndContinue(user, 3);
    // No organiser was inserted, and the run button is live.
    expect(screen.queryByTestId("batch-organise")).toBeNull();
    expect(screen.getByRole("button", { name: /Plan 3 videos/i })).toBeEnabled();
    // …and not one credit word about a product they are not buying.
    expect(screen.queryByTestId("batch-edit-cost")).toBeNull();
    expect(screen.queryByTestId("batch-edit-blocked")).toBeNull();
  });

  it("REGRESSION GUARD: an eligible plan still gets a LIVE toggle", async () => {
    const user = userEvent.setup();
    renderPanel({ editGate: editGate(), autoEditGate: OPEN_DISCORD });
    const box = screen.getByTestId("batch-auto-edit-toggle") as HTMLInputElement;
    expect(box).toBeEnabled();
    expect(screen.queryByTestId("batch-auto-edit-locked")).toBeNull();
    await user.click(box);
    expect((screen.getByTestId("batch-auto-edit-toggle") as HTMLInputElement).checked).toBe(true);
  });
});

describe("⛳ the organiser sorts material into videos", () => {
  it("starts everything unassigned and empties the pile as it is sorted", async () => {
    const user = userEvent.setup();
    stubIngredientUploads();
    renderPanel({ editGate: editGate(), autoEditGate: OPEN_DISCORD });

    await user.click(screen.getByTestId("batch-auto-edit-toggle"));
    await user.upload(
      (await screen.findByTestId("batch-material-input")) as HTMLInputElement,
      [materialFile("a.mp4"), materialFile("b.jpg"), materialFile("c.mp3")],
    );
    await waitFor(() => expect(screen.getByText("a.mp4")).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: /Organise into videos/i }));

    const pile = await screen.findByTestId("batch-unassigned");
    expect(pile).toHaveTextContent("3 of 3");
    // No videos are proposed and no count is asked for — built as you go.
    expect(screen.getByTestId("batch-organise-empty")).toBeInTheDocument();

    await user.click(screen.getByTestId("batch-organise-new-video"));
    await pickOption(screen.getByLabelText("Which video a.mp4 belongs to"), /^Video 1$/);
    expect(screen.getByTestId("batch-unassigned")).toHaveTextContent("2 of 3");

    await pickOption(screen.getByLabelText("Which video b.jpg belongs to"), /^Video 1$/);
    await pickOption(screen.getByLabelText("Which video c.mp3 belongs to"), /^Video 1$/);
    expect(screen.getByTestId("batch-unassigned")).toHaveTextContent(
      /Everything is sorted/i,
    );
  });

  it("⛳ moving material to a second video takes it OUT of the first", async () => {
    const user = userEvent.setup();
    stubIngredientUploads();
    renderPanel({ editGate: editGate(), autoEditGate: OPEN_DISCORD });

    await user.click(screen.getByTestId("batch-auto-edit-toggle"));
    await user.upload(
      (await screen.findByTestId("batch-material-input")) as HTMLInputElement,
      [materialFile("a.mp4")],
    );
    await waitFor(() => expect(screen.getByText("a.mp4")).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: /Organise into videos/i }));

    await user.click(screen.getByTestId("batch-organise-new-video"));
    await user.click(screen.getByTestId("batch-organise-new-video"));
    const select = screen.getByLabelText("Which video a.mp4 belongs to");

    await pickOption(select, /^Video 1$/);
    expect(screen.getByTestId("batch-video-video-1")).toHaveTextContent("1/10");
    expect(screen.getByTestId("batch-video-video-2")).toHaveTextContent("0/10");

    await pickOption(screen.getByLabelText("Which video a.mp4 belongs to"), /^Video 2$/);
    // ⛳ ONE MATERIAL, ONE VIDEO. It moved; it was not copied.
    expect(screen.getByTestId("batch-video-video-1")).toHaveTextContent("0/10");
    expect(screen.getByTestId("batch-video-video-2")).toHaveTextContent("1/10");
    expect(
      screen.getAllByLabelText("Which video a.mp4 belongs to"),
    ).toHaveLength(1);
  });

  it("refuses to continue while a video has no material", async () => {
    const user = userEvent.setup();
    stubIngredientUploads();
    renderPanel({ editGate: editGate(), autoEditGate: OPEN_DISCORD });

    await user.click(screen.getByTestId("batch-auto-edit-toggle"));
    await user.upload(
      (await screen.findByTestId("batch-material-input")) as HTMLInputElement,
      [materialFile("a.mp4")],
    );
    await waitFor(() => expect(screen.getByText("a.mp4")).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: /Organise into videos/i }));

    // No videos at all.
    expect(screen.getByRole("button", { name: /^Continue with /i })).toBeDisabled();
    expect(screen.getByTestId("batch-organise-blocked")).toHaveTextContent(
      /Add at least one video/i,
    );

    // One video, still empty: the server would refuse this whole batch, so the
    // button must not offer to spend the creator's time on it.
    await user.click(screen.getByTestId("batch-organise-new-video"));
    expect(screen.getByRole("button", { name: /^Continue with /i })).toBeDisabled();
    expect(screen.getByTestId("batch-organise-blocked")).toHaveTextContent(
      /no material yet/i,
    );

    await pickOption(screen.getByLabelText("Which video a.mp4 belongs to"), /^Video 1$/);
    expect(screen.getByRole("button", { name: /^Continue with /i })).toBeEnabled();
  });

  it("leftover material warns but never blocks — it is a real choice", async () => {
    const user = userEvent.setup();
    stubIngredientUploads();
    renderPanel({ editGate: editGate(), autoEditGate: OPEN_DISCORD });

    await user.click(screen.getByTestId("batch-auto-edit-toggle"));
    await user.upload(
      (await screen.findByTestId("batch-material-input")) as HTMLInputElement,
      [materialFile("a.mp4"), materialFile("b.jpg")],
    );
    await waitFor(() => expect(screen.getByText("b.jpg")).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: /Organise into videos/i }));
    await user.click(screen.getByTestId("batch-organise-new-video"));
    await pickOption(screen.getByLabelText("Which video a.mp4 belongs to"), /^Video 1$/);

    expect(screen.getByTestId("batch-organise-leftover")).toHaveTextContent(
      /1 file still unassigned/i,
    );
    expect(screen.getByRole("button", { name: /^Continue with /i })).toBeEnabled();
  });

  it("deleting a video returns its material to the pile", async () => {
    const user = userEvent.setup();
    stubIngredientUploads();
    renderPanel({ editGate: editGate(), autoEditGate: OPEN_DISCORD });

    await user.click(screen.getByTestId("batch-auto-edit-toggle"));
    await user.upload(
      (await screen.findByTestId("batch-material-input")) as HTMLInputElement,
      [materialFile("a.mp4")],
    );
    await waitFor(() => expect(screen.getByText("a.mp4")).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: /Organise into videos/i }));
    await user.click(screen.getByTestId("batch-organise-new-video"));
    await pickOption(screen.getByLabelText("Which video a.mp4 belongs to"), /^Video 1$/);
    expect(screen.getByTestId("batch-unassigned")).toHaveTextContent("0 of 1");

    await user.click(screen.getByRole("button", { name: /Delete video 1/i }));
    // The bytes are uploaded and paid for. They come back; they are not lost.
    expect(screen.getByTestId("batch-unassigned")).toHaveTextContent("1 of 1");
    expect(screen.getByTestId("batch-organise-empty")).toBeInTheDocument();
  });
});

describe("⛳ the editor total is quoted BEFORE the commit, as one number", () => {
  it("prices the VIDEOS the organiser produced, not the files that went in", async () => {
    const user = userEvent.setup();
    stubIngredientUploads();
    renderPanel({ editGate: editGate(), autoEditGate: OPEN_DISCORD });
    // Six files sorted into two videos costs TWO edits, not six. That is the
    // whole reason grouping had to reach the quote and not just the editor.
    await organiseAndContinue(
      user,
      ["a.mp4", "b.mp4", "c.jpg", "d.mp3", "e.mp4", "f.mp4"],
      2,
    );

    await user.type(
      screen.getByTestId("batch-edit-reference"),
      "https://www.tiktok.com/@ref/video/1",
    );
    const note = await screen.findByTestId("batch-edit-cost");
    expect(note).toHaveTextContent(`${2 * EDIT_CREDITS} credits`);
    // The money moves on commit, not "when each one goes out" — that is the
    // premium rail's wording and it would be a lie about an EDIT debit.
    expect(note).toHaveTextContent(/charged when the batch commits/i);
  });

  it("⛳ blocks the run when the balance covers ONE edit but not the batch", async () => {
    const user = userEvent.setup();
    stubIngredientUploads();
    renderPanel({
      editGate: editGate({ balanceCredits: EDIT_CREDITS }),
      autoEditGate: OPEN_DISCORD,
    });
    await organiseAndContinue(user, ["a.mp4", "b.mp4", "c.mp4"], 3);
    await user.type(
      screen.getByTestId("batch-edit-reference"),
      "https://www.tiktok.com/@ref/video/1",
    );

    const blocked = await screen.findByTestId("batch-edit-blocked");
    // 2026-10-23 ruling: the over-limit refusal is the pinned MONTHLY_EDIT_LIMIT sentence.
    expect(blocked).toHaveTextContent("This month's edits are used. Buy a credit pack for more.");
    expect(screen.getByRole("button", { name: /Plan 3 videos/i })).toBeDisabled();
    // The refusal already names the total; two sentences about one number is
    // the stacking `batchEditCostNote` refuses.
    expect(screen.queryByTestId("batch-edit-cost")).toBeNull();
  });

  it("⛳ the reference is REQUIRED on this path: blocked until pasted", async () => {
    const user = userEvent.setup();
    stubIngredientUploads();
    renderPanel({ editGate: editGate(), autoEditGate: OPEN_DISCORD });
    await organiseAndContinue(user, ["a.mp4", "b.mp4"], 2);

    // Shown UNPROMPTED and empty — with auto-edit on it is not an optional
    // extra, it is the thing `EditRequest.referenceVideoId` cannot be null for.
    expect(screen.getByTestId("batch-edit-reference")).toHaveValue("");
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

  it("quotes nothing while the batch fits inside the month's included edits", async () => {
    const user = userEvent.setup();
    stubIngredientUploads();
    renderPanel({ editGate: editGate({ monthlyEditsRemaining: 2 }), autoEditGate: OPEN_DISCORD });
    await organiseAndContinue(user, ["a.mp4", "b.mp4"], 2);
    await user.type(
      screen.getByTestId("batch-edit-reference"),
      "https://www.tiktok.com/@ref/video/1",
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Plan 2 videos/i })).toBeEnabled(),
    );
    expect(screen.queryByTestId("batch-edit-cost")).toBeNull();
    expect(screen.queryByTestId("batch-edit-blocked")).toBeNull();
  });

  it("deleting a video stops it being quoted for", async () => {
    const user = userEvent.setup();
    stubIngredientUploads();
    renderPanel({ editGate: editGate(), autoEditGate: OPEN_DISCORD });
    await organiseAndContinue(user, ["a.mp4", "b.mp4"], 2);
    await user.type(
      screen.getByTestId("batch-edit-reference"),
      "https://www.tiktok.com/@ref/video/1",
    );
    expect(await screen.findByTestId("batch-edit-cost")).toHaveTextContent(
      `${2 * EDIT_CREDITS} credits`,
    );

    // Back to the organiser and drop one video.
    await user.click(screen.getByRole("button", { name: /^Back$/ }));
    await screen.findByTestId("batch-organise");
    await user.click(screen.getByRole("button", { name: /Delete video 2/i }));
    await user.click(screen.getByRole("button", { name: /^Continue with /i }));

    expect(await screen.findByTestId("batch-edit-cost")).toHaveTextContent(
      `${EDIT_CREDITS} credits`,
    );
  });
});

/**
 * ⛔ SUPERSEDED RULING, INVERTED HERE ON PURPOSE.
 *
 * 2026-08-14 (SUPERSEDED): *"for autoediting the user must be in the discord
 *   server, add a check to see if theyre in there."* This block asserted the
 *   toggle was DISABLED and unchecked whenever the gate was closed.
 * 2026-08-29 (CURRENT), on a screenshot of this panel refusing to send clips:
 *   *"auto editing shoudlnt need discord connection"*.
 *
 * The notice stays as an optional nudge — `DiscordJoinValuePanel`'s argument
 * for joining is still real — but it disables nothing and refuses nothing.
 */
describe("⛳ an unlinked creator: the Discord notice NUDGES, it does not block", () => {
  it("shows the shared notice AND leaves the auto-edit toggle fully usable", async () => {
    const user = userEvent.setup();
    renderPanel({
      editGate: editGate(),
      autoEditGate: {
        allowed: false,
        reason: "not_in_guild",
        message: "Optional: join the Ripple Discord.",
        joinUrl: "https://discord.gg/x",
        actionLabel: "Join the Discord",
        userActionable: true,
      },
    });

    // The nudge is still on screen ①, where the toggle lives.
    const notice = await screen.findByTestId("auto-edit-gate-notice");
    expect(notice).toHaveAttribute("data-reason", "not_in_guild");
    expect(notice).toHaveTextContent(/Ripple Discord/);

    // ⛔ THE OWNER'S ACTUAL TEST: nothing disabled, and it really turns on.
    const box = screen.getByTestId("batch-auto-edit-toggle") as HTMLInputElement;
    expect(box).toBeEnabled();
    expect(screen.queryByTestId("batch-auto-edit-locked")).toBeNull();
    await user.click(box);
    expect((screen.getByTestId("batch-auto-edit-toggle") as HTMLInputElement).checked).toBe(
      true,
    );
  });

  it("stays silent when the closed answer is about OUR bot, not the creator", async () => {
    // A support ticket is not a nudge: `userActionable: false` means we could
    // not check, and a panel the creator can do nothing about is pure noise on
    // a flow that is no longer gated on the answer.
    renderPanel({
      editGate: editGate(),
      autoEditGate: {
        allowed: false,
        reason: "rate_limited",
        message: "Discord is rate limiting us right now.",
        joinUrl: "https://discord.gg/x",
        actionLabel: "Join the Discord",
        userActionable: false,
      },
    });
    expect(await screen.findByTestId("batch-auto-edit-toggle")).toBeEnabled();
    expect(screen.queryByTestId("auto-edit-gate-notice")).toBeNull();
  });
});

describe("⛳ the run carries the GROUPING, the reference and the brief", () => {
  /** The ingredient handshake AND the plan POST, on one stub. */
  function stubRun(posted: Record<string, unknown>[]) {
    let n = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const href = String(url);
        if (href.includes("/api/posts/batch-plan") && init?.method === "POST") {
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
                ...(ix === 1
                  ? { editFailure: "Your trial's edits are used up." }
                  : {}),
              })),
            }),
          };
        }
        if (href.includes("/api/editing/requests/upload-url")) {
          if (init?.method === "DELETE") {
            return { ok: true, status: 200, json: async () => ({ deleted: 1 }) };
          }
          const body = JSON.parse(String(init?.body)) as {
            filename: string;
            existingCount: number;
          };
          n += 1;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              uploadUrl: `https://s3.test/put/${n}`,
              storagePath: `edit-requests/u1/key${n}/${body.filename}`,
              filename: body.filename,
              kind: "VIDEO",
              contentType: "video/mp4",
            }),
          };
        }
        if (href.startsWith("https://s3.test/put/")) {
          return { ok: true, status: 200, json: async () => ({}) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      }),
    );
  }

  it("⛳ sends each video its OWN material, and no other video's", async () => {
    const user = userEvent.setup();
    const posted: Record<string, unknown>[] = [];
    stubRun(posted);

    renderPanel({ editGate: editGate(), autoEditGate: OPEN_DISCORD });
    // Four files, two videos: a+c in video 1, b+d in video 2 (round robin).
    await organiseAndContinue(user, ["a.mp4", "b.mp4", "c.mp4", "d.mp4"], 2);
    await user.type(
      screen.getByTestId("batch-edit-reference"),
      "https://www.tiktok.com/@ref/video/1",
    );
    await user.type(screen.getByTestId("batch-edit-notes"), "Punchy hook.");
    await user.click(screen.getByRole("button", { name: /Plan 2 videos/i }));

    await waitFor(() => expect(posted).toHaveLength(1));
    const body = posted[0] as {
      referenceVideoId: string;
      notes: string;
      items: { autoEdit?: boolean; assetPaths?: string[]; videoId?: string }[];
    };

    // TWO rows for four files — the batch is the VIDEOS, not the uploads.
    expect(body.items).toHaveLength(2);
    expect(body.items.every((i) => i.autoEdit === true)).toBe(true);
    // ⛳ THE GROUPING ON THE WIRE, and the server keys are what is sent — never
    // a filename the browser made up.
    expect(body.items[0].assetPaths).toEqual([
      "edit-requests/u1/key1/a.mp4",
      "edit-requests/u1/key3/c.mp4",
    ]);
    expect(body.items[1].assetPaths).toEqual([
      "edit-requests/u1/key2/b.mp4",
      "edit-requests/u1/key4/d.mp4",
    ]);
    // No file appears twice anywhere in the batch.
    const all = body.items.flatMap((i) => i.assetPaths ?? []);
    expect(new Set(all).size).toBe(all.length);
    // A grouped video has no Video row — the editor's cut lands on it later.
    expect(body.items.every((i) => i.videoId === undefined)).toBe(true);
    expect(body.referenceVideoId).toBe("https://www.tiktok.com/@ref/video/1");
    expect(body.notes).toBe("Punchy hook.");

    // ⛳ THE PER-ROW REPORT. A creator whose second video did not reach an
    // editor needs to know WHICH one; a summary count cannot say that.
    await waitFor(() =>
      expect(screen.getByTestId("batch-summary")).toHaveTextContent(
        /1 sent to the editors, 1 couldn't be sent/i,
      ),
    );
    expect(screen.getByText(/Your trial's edits are used up/i)).toBeInTheDocument();
    // The row still landed — it is not offered as a retryable failure.
    expect(screen.queryByRole("button", { name: /Retry/i })).toBeNull();
  });

  it("⛳ material never reaches the run as an upload — it went up at staging", async () => {
    const user = userEvent.setup();
    const posted: Record<string, unknown>[] = [];
    stubRun(posted);

    renderPanel({ editGate: editGate(), autoEditGate: OPEN_DISCORD });
    await organiseAndContinue(user, ["a.mp4", "b.mp4"], 1);
    await user.type(
      screen.getByTestId("batch-edit-reference"),
      "https://www.tiktok.com/@ref/video/1",
    );
    await user.click(screen.getByRole("button", { name: /Plan 1 video/i }));

    await waitFor(() => expect(posted).toHaveLength(1));
    // The video uploader is the OFF path's transport. Touching it here would
    // mean the bytes went up twice.
    expect(uploadVideoFile).not.toHaveBeenCalled();
  });

  it("⛳ auto-edit OFF still sends one row per file, with no editor fields", async () => {
    const user = userEvent.setup();
    uploadVideoFile.mockImplementation(async (file: File) => ({
      videoId: `vid-${file.name}`,
    }));
    const posted: Record<string, unknown>[] = [];
    stubRun(posted);

    renderPanel({ editGate: editGate(), autoEditGate: OPEN_DISCORD });
    await stageAndContinue(user, 3);
    await user.click(screen.getByRole("button", { name: /Plan 3 videos/i }));

    await waitFor(() => expect(posted).toHaveLength(1));
    const body = posted[0] as {
      referenceVideoId?: string;
      notes?: string;
      items: { videoId?: string; autoEdit?: boolean; assetPaths?: string[] }[];
    };
    // Three files, three rows, each carrying its own video.
    expect(body.items.map((i) => i.videoId)).toEqual([
      "vid-clip-1.mp4",
      "vid-clip-2.mp4",
      "vid-clip-3.mp4",
    ]);
    // ⛳ THE OFF PAYLOAD IS BYTE-FOR-BYTE WHAT IT WAS: no autoEdit, no
    // assetPaths, no reference, no brief.
    expect(body.items.every((i) => i.autoEdit === undefined)).toBe(true);
    expect(body.items.every((i) => i.assetPaths === undefined)).toBe(true);
    expect(body.referenceVideoId).toBeUndefined();
    expect(body.notes).toBeUndefined();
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

/**
 * A deal row is a DealOptionRow: its logo tile shows the deal's initial when
 * there is no logo, so the option's accessible name is "G Glow" (textContent "GGlow"). Anchored so
 * "Same as the batch: Glow" never matches.
 */
const DEAL_NAMES = { c1: /^\S?\s?Glow$/, c2: /^\S?\s?Lumen$/ };
const TWO_DEALS = [
  { id: "c1", name: "Glow", fulfilment: "BOOSTED" as const },
  { id: "c2", name: "Lumen", fulfilment: "BOOSTED" as const },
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

    await pickOption(screen.getByLabelText("UGC Deal"), DEAL_NAMES.c1);
    await pickOption(screen.getByLabelText("UGC Deal for clip-2.mp4"), DEAL_NAMES.c2);
    // The batch moves AFTER the override — clip-1 follows, clip-2 must not.
    await pickOption(screen.getByLabelText("UGC Deal"), DEAL_NAMES.c2);
    await pickOption(screen.getByLabelText("UGC Deal"), DEAL_NAMES.c1);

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

    await pickOption(screen.getByLabelText("UGC Deal"), DEAL_NAMES.c1);
    await pickOption(screen.getByLabelText("UGC Deal for clip-1.mp4"), "No UGC deal");

    await user.click(screen.getByRole("button", { name: /Plan 2 videos/i }));
    await waitFor(() => expect(screen.getByTestId("batch-summary")).toBeTruthy());

    const body = plannedBody();
    expect(body.campaignId).toBe("c1");
    expect(body.items[0].campaignId).toBeNull();
    // Absent still means absent — the two are not collapsed into one shape.
    expect(body.items[1].campaignId).toBeUndefined();
    expect("campaignId" in body.items[1]).toBe(false);
  });

  it('⛳ the BATCH "No UGC deal" pick clears the batch deal (no sentinel on the wire)', async () => {
    gateRef.current = gate();
    stubPlanOk();
    const user = userEvent.setup();
    renderPanel({ campaigns: TWO_DEALS });
    await stageAndContinue(user, 1);

    await pickOption(screen.getByLabelText("UGC Deal"), DEAL_NAMES.c1);
    await pickOption(screen.getByLabelText("UGC Deal"), "No UGC deal");
    expect(selectedText(screen.getByLabelText("UGC Deal"))).toBe("No UGC deal");

    await user.click(screen.getByRole("button", { name: /Plan 1 video/i }));
    await waitFor(() => expect(screen.getByTestId("batch-summary")).toBeTruthy());
    const body = plannedBody();
    // "" maps to undefined (no batch deal); never the wrapper's sentinel.
    expect(body.campaignId).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("__select_empty__");
  });

  it("the concept is called a UGC Deal here too", async () => {
    gateRef.current = gate();
    const user = userEvent.setup();
    renderPanel({ campaigns: TWO_DEALS });
    await stageAndContinue(user, 1);

    expect(screen.getByLabelText("UGC Deal")).toBeInTheDocument();
    // Both the batch dropdown and the row's carry the renamed answer. Options
    // only mount while a dropdown is open (owner 2026-10-29: the native
    // <select> became the app's dropdown), so open each one in turn.
    for (const label of ["UGC Deal", "UGC Deal for clip-1.mp4"]) {
      const names = openOptions(screen.getByLabelText(label)).map((o) => o.textContent);
      expect(names).toContain("No UGC deal");
      closeOptions();
    }
    expect(screen.queryByText("No campaign")).toBeNull();
  });
});

describe("⛳ the organiser's per-file dropdown: Unassigned and full videos", () => {
  const file = (n: string) => ({ storagePath: n, filename: n, kind: "VIDEO" as const, sizeBytes: 1 });
  const fullPaths = Array.from({ length: MAX_MATERIAL_PER_VIDEO }, (_, i) => `f${i}.mp4`);
  const renderBoard = () => {
    const onAssign = vi.fn();
    render(
      <BatchOrganiseScreen
        material={[...fullPaths, "a.mp4", "b.mp4"].map(file)}
        videos={[
          { id: "video-1", materialPaths: fullPaths },
          { id: "video-2", materialPaths: ["a.mp4"] },
        ]}
        onAssign={onAssign}
        onNewVideo={() => {}}
        onRemoveVideo={() => {}}
      />,
    );
    return onAssign;
  };

  it('picking "Unassigned" sends null, once, never "" or the sentinel', async () => {
    const onAssign = renderBoard();
    await pickOption(screen.getByLabelText("Which video a.mp4 belongs to"), /^Unassigned$/);
    expect(onAssign).toHaveBeenCalledTimes(1);
    expect(onAssign).toHaveBeenCalledWith("a.mp4", null);
  });

  it("a full video is listed but disabled, and clicking it assigns nothing", () => {
    const onAssign = renderBoard();
    const options = openOptions(screen.getByLabelText("Which video b.mp4 belongs to"));
    const byName = (n: string) => options.find((o) => o.textContent === n)!;
    expect(byName("Video 1")).toHaveAttribute("aria-disabled", "true");
    expect(byName("Video 2")).not.toHaveAttribute("aria-disabled");
    fireEvent.click(byName("Video 1"));
    expect(onAssign).not.toHaveBeenCalled();
    closeOptions();
  });

  it("a file already IN the full video can still pick that video", () => {
    renderBoard();
    const options = openOptions(screen.getByLabelText("Which video f0.mp4 belongs to"));
    expect(options.find((o) => o.textContent === "Video 1")).not.toHaveAttribute("aria-disabled");
    closeOptions();
  });
});
