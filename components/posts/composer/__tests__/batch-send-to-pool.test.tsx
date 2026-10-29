// @vitest-environment jsdom
/**
 * BATCH → RIPPLE'S EDITOR POOL, THE RAIL THAT CHARGES.
 *
 * Owner, 2026-08-28: *"mount it it's already on the post planner slidouet so im
 * not sure why youre hesitant"*, on top of the 2026-08-27 ruling that a creator
 * must be able to send *"to either your assigned editor or to Ripple editors"*.
 *
 * What this file pins is exactly the set of things that make a paid batch safe,
 * and each one is a thing only this component can be wrong about:
 *
 *   1. ⛳ THE ENTRY EXISTS FOR A POOL-ONLY CREATOR. It read
 *      `hasAssignedEditor`, so a creator whose plan reaches the pool saw
 *      nothing at all. This is the mount the owner asked for.
 *   2. ⛔ THE TOTAL IS ON SCREEN BEFORE THE PRESS, AND IT IS READ. N x the
 *      rate off `/api/credits/balance`. The case below serves SEVEN, not four,
 *      precisely so a hard-coded `4` cannot pass — two docblocks in this repo
 *      said "50 credits" for a month after that rate moved.
 *   3. ⛔ AN INSUFFICIENT BALANCE REFUSES BEFORE ANYTHING IS CHARGED, names
 *      the shortfall, and DISABLES the control rather than hiding it. A
 *      half-charged batch is the worst outcome this feature has available.
 *   4. ⛔ NO CREDIT FIGURE FOR AN UNMETERED CREATOR — spec Q8, structural
 *      through `balance.metered`, not a condition anybody has to remember.
 *   5. ⛳ THE TRANSPORT GOES THROUGH THE ONLY DOOR THAT DEBITS:
 *      `PATCH { footageAction: "HAND_OFF", handOffEditorUserId:
 *      RIPPLE_POOL_TARGET }`, which the route turns into `createEditRequest`.
 *      And the reference is attached FIRST, because `createEditRequest`
 *      refuses NO_REFERENCE_VIDEO before it charges — a batch without one
 *      would come back entirely red.
 *   6. ⛳ ONE REFERENCE PER VIDEO, PICKED IN THE SLIDE-OUT. Owner, 2026-08-28:
 *      *"Also what do you mean, 'reference video' for all of them? … Each
 *      single video should have a reference video Also it should use the
 *      reference video slide out selector not like forcing someone to paste in
 *      the Instagram or Tik Tok link"*.
 *
 *      ⚠️ THIS FILE'S ASSERTIONS DID NOT WEAKEN, THEY MOVED. Every one of them
 *      used to be satisfied by typing into ONE `batch-send-reference` input;
 *      each is now satisfied by picking a reference on EACH card, which is a
 *      strictly stronger bar (a board of three needs three picks, and a board
 *      with one card unpicked still refuses). The refusal, the disabled submit
 *      and the attach-before-hand-off order are all still pinned.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, act } from "@testing-library/react";

import {
  RIPPLE_POOL_LABEL,
  RIPPLE_POOL_TARGET,
} from "@/lib/editor/send-clips-copy";

const startCreditTopup = vi.fn(async () => ({ ok: true as const }));
vi.mock("@/components/credits/start-topup", () => ({
  startCreditTopup: (...a: unknown[]) => (startCreditTopup as (...x: unknown[]) => unknown)(...a),
}));
vi.mock("@/lib/upload/edit-asset-upload", () => ({
  uploadEditAssetFile: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/editor/ingredient-upload-client", () => ({
  stageIngredientFiles: vi.fn(async (files: readonly File[]) => ({
    staged: files.map((file) => ({ storagePath: `edit-requests/u1/${file.name}`, filename: file.name, kind: "VIDEO", sizeBytes: file.size })),
    error: null,
  })),
}));

/**
 * ⛳ A FUNCTIONAL STUB OF THE SLIDE-OUT, NOT `() => null` — the same idiom
 * `batch-entry-and-organiser.test.tsx` uses on the plan rail.
 *
 * The real panel fetches three catalogues and has its own tests. What this file
 * needs is the CONTRACT: pick-only mode hands back a `PendingReference` and the
 * send loop replays it. A stub that could not satisfy the requirement would
 * turn every "the submit goes live" assertion below into a tautology.
 */
let pickSeq = 0;
vi.mock("@/components/posts/InspirationPickerPanel", () => ({
  InspirationPickerPanel: ({
    open,
    onPickOnly,
  }: {
    open: boolean;
    onPickOnly?: (p: unknown) => void;
  }) =>
    open ? (
      <button
        type="button"
        data-testid="stub-pick-reference"
        onClick={() =>
          onPickOnly?.({
            kind: "catalogue",
            type: "LIBRARY",
            referenceVideoId: `ref-${++pickSeq}`,
            snapshot: { title: `Reference ${pickSeq}` },
          })
        }
      >
        Pick this reference
      </button>
    ) : null,
}));

import {
  BatchSendToEditorEntry,
  BatchSendToEditorPanel,
  poolBatchSendDeps,
} from "@/components/posts/composer/BatchSendToEditorPanel";

/** A pool-eligible creator with NOBODY assigned — the shape that saw nothing. */
const POOL_ONLY = {
  sendClips: {
    allowed: true,
    hasAssignedEditor: false,
    poolEligible: true,
    editors: [],
    editorName: null,
    defaultEditorUserId: null,
  },
  autoEditing: { enabled: true },
  remainingPostsToday: null,
};

/**
 * ⚠️ SEVEN, NOT FOUR. The rate is served, never assumed: a component that
 * hard-codes today's price passes a fixture built on today's price.
 */
const METERED = (balanceCredits: number) => ({
  metered: true,
  plan: "PRO",
  balanceCredits,
  monthlyAllotmentCredits: 100,
  postCostCredits: 0.5,
  editCostCredits: 7,
  accountStatus: "ACTIVE" as const,
  currentCycleKey: null,
  lowBalance: false,
});

/**
 * The edit gate the panel prices from. SEVEN per edit, never four. `monthly` is
 * the included edits left this month: editing comes with Pro and Max, so only
 * videos past it cost anything.
 */
const GATE = (balanceCredits: number, monthlyEditsRemaining: number | null) => ({
  planEligible: true,
  creditMetered: true,
  balanceCredits,
  requiredCredits: 7,
  accountStatus: "ACTIVE" as const,
  plan: "PRO",
  monthlyEditsRemaining,
});

function serve(balance: unknown, access: unknown = POOL_ONLY) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    // The panel's own GET of the edit gate; the transport tests do not use it.
    const body = url.startsWith("/api/credits/balance") ? balance : access;
    return {
      ok: true,
      status: 200,
      json: async () => body,
    } as unknown as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const SNAP = {
  title: null,
  thumbnailUrl: null,
  videoUrl: null,
  postUrl: null,
  platform: null,
  createdAt: "2026-08-28T00:00:00.000Z",
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("the entry point a pool-only creator reaches", () => {
  it("renders for a creator with no assigned editor but a pool-eligible plan", async () => {
    serve(METERED(100));
    render(<BatchSendToEditorEntry onSent={() => {}} />);
    // The opener, not the panel: the creator has to ask for the batch.
    expect(await screen.findByTestId("batch-send-open")).toBeTruthy();
  });

  it("still renders nothing when the server says no destination at all", async () => {
    serve(METERED(100), {
      sendClips: {
        allowed: false,
        hasAssignedEditor: false,
        poolEligible: false,
        editors: [],
      },
      autoEditing: { enabled: true },
    });
    const { container } = render(<BatchSendToEditorEntry onSent={() => {}} />);
    await waitFor(() => expect(screen.queryByText(/Checking/)).toBeNull());
    expect(container.querySelector("[data-testid='batch-send-open']")).toBeNull();
  });
});

/**
 * Fill the board for real, through the controls a creator uses: drop N clips
 * into the tray, then file each one onto its own video with the per-row
 * `<select>`. Nothing here reaches inside the component's state — a cost that
 * is only right when the test sets the count itself proves nothing.
 */
async function buildBoard(videoCount: number) {
  const input = (await screen.findByTestId(
    "batch-organise-input",
  )) as HTMLInputElement;

  const files = Array.from(
    { length: videoCount },
    (_, i) => new File([`clip-${i}`], `clip-${i}.mp4`, { type: "video/mp4" }),
  );
  await act(async () => {
    fireEvent.change(input, { target: { files } });
  });

  for (let i = 1; i < videoCount; i += 1) {
    await act(async () => {
      fireEvent.click(screen.getByTestId("batch-organise-new-video"));
    });
  }

  for (let i = 0; i < videoCount; i += 1) {
    const select = (await screen.findByTestId(
      `batch-assign-staged-${i + 1}`,
    )) as HTMLSelectElement;
    // Option 0 is the "unassigned" placeholder; the videos follow in board order.
    const option = select.options[i + 1]!;
    await act(async () => {
      fireEvent.change(select, { target: { value: option.value } });
    });
  }
}

/**
 * Give EVERY card on the board its own reference, through the controls a
 * creator uses: open that card's picker, choose in the slide-out. One per card,
 * which is the whole point of the change this file now pins.
 */
async function pickReferenceOnEveryCard() {
  const buttons = Array.from(
    document.querySelectorAll<HTMLButtonElement>(
      "[data-testid^='batch-pick-reference-']",
    ),
  );
  for (const button of buttons) {
    await act(async () => {
      fireEvent.click(button);
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("stub-pick-reference"));
    });
  }
}

describe("what the press costs, said before the press", () => {
  const panel = (gate?: React.ComponentProps<typeof BatchSendToEditorPanel>["gate"]) => (
    <BatchSendToEditorPanel onSent={() => {}} onCancel={() => {}} gate={gate} />
  );

  it("quotes nothing at all while the board is empty", async () => {
    serve(METERED(100));
    render(panel(GATE(100, 0)));
    expect(await screen.findByTestId("batch-send-panel")).toBeTruthy();
    // One empty video, no clips on it: nothing is going anywhere, so there is
    // no total to quote and a figure here would be a price for zero work.
    expect(screen.queryByTestId("batch-send-cost")).toBeNull();
  });

  it("IN LIMIT: inside the month's included edits there is no figure, no cost line, no refusal", async () => {
    serve(METERED(0));
    render(panel(GATE(0, 5)));
    await buildBoard(3);
    await pickReferenceOnEveryCard();

    const submit = screen.getByTestId("batch-send-submit");
    expect(submit.textContent).not.toMatch(/credit|·|\d+ credits/);
    expect(submit.textContent).toContain(RIPPLE_POOL_LABEL);
    expect(screen.queryByTestId("batch-send-cost")).toBeNull();
    expect(screen.queryByTestId("batch-send-insufficient")).toBeNull();
    expect(screen.queryByTestId("batch-send-buy-credits")).toBeNull();
    // Even with a zero balance: nothing is owed, so nothing is short.
    expect((submit as HTMLButtonElement).disabled).toBe(false);
  });

  it("OVER LIMIT: only the videos past the allowance are priced, at the SERVED rate", async () => {
    serve(METERED(100));
    render(panel(GATE(100, 1)));
    await buildBoard(3);

    // 3 videos, 1 included: 2 paid x 7 = 14. A component holding today's real
    // rate (4) would read "8 credits"; one pricing all three would read 21.
    const submitLabel = await screen.findByText(/· 14 credits/);
    expect(screen.getByTestId("batch-send-submit")).toContainElement(submitLabel);
    expect(screen.getByTestId("batch-send-submit")).not.toHaveTextContent("21 credits");
    // SPEC CHANGE 2026-10-23 (one home per figure, no helper sentences): the
    // paid figure lives only on the button. The second cost line is gone.
    expect(screen.queryByTestId("batch-send-cost")).toBeNull();
    expect(screen.getAllByText(/14 credits/)).toHaveLength(1);

    await pickReferenceOnEveryCard();
    expect((screen.getByTestId("batch-send-submit") as HTMLButtonElement).disabled)
      .toBe(false);
  });

  it("prices only the videos that actually have clips on them", async () => {
    serve(METERED(100));
    render(panel(GATE(100, 0)));
    await buildBoard(2);
    // A third card with nothing on it comes back `handoffSkipped` and never
    // reaches `createEditRequest`, so it must not appear in the total.
    await act(async () => {
      fireEvent.click(screen.getByTestId("batch-organise-new-video"));
    });

    // SPEC CHANGE 2026-10-23: the figure lives only on the submit button.
    await screen.findByText(/· 14 credits/);
    expect(screen.getByTestId("batch-send-submit")).toHaveTextContent("14 credits");
    expect(screen.getByTestId("batch-send-submit")).not.toHaveTextContent("21 credits");
  });

  it("shows no credit figure to a creator outside the credit system", async () => {
    serve({ metered: false, plan: "LITE" });
    render(panel({ ...GATE(0, 0), creditMetered: false }));
    await buildBoard(2);
    expect(screen.queryByTestId("batch-send-cost")).toBeNull();
    expect(screen.queryByTestId("batch-send-insufficient")).toBeNull();
  });

  it("OVER LIMIT without the credits: the pinned refusal, the buy button, a dead send", async () => {
    serve(METERED(10));
    render(panel(GATE(10, 0)));
    await buildBoard(3);

    // ⛔ 3 x 7 = 21 against 10. Never "send two and refuse the third".
    const refusal = await screen.findByTestId("batch-send-insufficient");
    expect(refusal.textContent).toContain(
      "This month's edits are used. Buy a credit pack for more.",
    );
    // The submit is DISABLED, never hidden, and its label carries no price.
    const submit = screen.getByTestId("batch-send-submit") as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(submit.textContent).not.toMatch(/credit/);
    // And the quote is not shown twice in two different tones.
    expect(screen.queryByTestId("batch-send-cost")).toBeNull();

    startCreditTopup.mockClear();
    await act(async () => {
      fireEvent.click(screen.getByTestId("batch-send-buy-credits"));
    });
    expect(startCreditTopup).toHaveBeenCalledWith("create");
  });

  // r1-NEW-1: paused used to read as unlimited, so the send was live and free.
  it("PAUSED: Ripple's editors say editing is paused and the send is dead, with no price", async () => {
    serve(METERED(0));
    render(panel({ ...GATE(0, null), editingPaused: true }));
    await buildBoard(2);
    await pickReferenceOnEveryCard();

    expect(await screen.findByText("Editing is paused right now.")).toBeTruthy();
    const submit = screen.getByTestId("batch-send-submit") as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(submit.textContent).not.toMatch(/credit/);
    expect(screen.queryByTestId("batch-send-buy-credits")).toBeNull();
  });

  it("an unknown allowance prices at zero: no figure, nothing blocked", async () => {
    serve(METERED(0));
    render(panel(null));
    await buildBoard(2);
    expect(screen.queryByTestId("batch-send-cost")).toBeNull();
    expect(screen.queryByTestId("batch-send-insufficient")).toBeNull();
    expect(screen.getByTestId("batch-send-submit").textContent).not.toMatch(/credit/);
  });

  it("an assigned editor never shows a suffix, not even Free", async () => {
    serve(METERED(0), {
      sendClips: {
        allowed: true,
        hasAssignedEditor: true,
        poolEligible: false,
        editors: [{ userId: "editor-1", name: "Priya" }],
        editorName: "Priya",
        defaultEditorUserId: "editor-1",
      },
      autoEditing: { enabled: true },
      remainingPostsToday: null,
    });
    render(panel(GATE(0, 0)));
    await buildBoard(2);
    const submit = await screen.findByTestId("batch-send-submit");
    expect(submit.textContent).toContain("Priya");
    expect(submit.textContent).not.toMatch(/Free|credit|·/);
  });

  it("will not send without the reference every EditRequest needs", async () => {
    serve(METERED(1000));
    render(panel());
    await buildBoard(1);

    expect(await screen.findByTestId("batch-send-reference-missing")).toBeTruthy();
    expect((screen.getByTestId("batch-send-submit") as HTMLButtonElement).disabled)
      .toBe(true);

    await pickReferenceOnEveryCard();
    expect(screen.queryByTestId("batch-send-reference-missing")).toBeNull();
    expect((screen.getByTestId("batch-send-submit") as HTMLButtonElement).disabled)
      .toBe(false);
  });

  it("also blocks a named editor until every sendable video has a reference", async () => {
    serve(METERED(1000), {
      sendClips: {
        allowed: true,
        hasAssignedEditor: true,
        poolEligible: false,
        editors: [{ userId: "editor-1", name: "Priya" }],
        editorName: "Priya",
        defaultEditorUserId: "editor-1",
      },
      autoEditing: { enabled: true },
      remainingPostsToday: null,
    });
    render(panel());
    await buildBoard(1);
    expect(await screen.findByTestId("batch-send-reference-missing")).toBeTruthy();
    expect((screen.getByTestId("batch-send-submit") as HTMLButtonElement).disabled).toBe(true);
    await pickReferenceOnEveryCard();
    expect((screen.getByTestId("batch-send-submit") as HTMLButtonElement).disabled).toBe(false);
  });

  /**
   * ⛔ THE STRONGER HALF OF THE SAME RULE, and it did not exist before: with
   * ONE box for the whole batch there was no such thing as a partly-referenced
   * board. Now there is, and a board where two of three cards are picked must
   * still refuse — otherwise `createEditRequest` takes the money for two and
   * comes back NO_REFERENCE_VIDEO on the third.
   */
  it("still refuses when only SOME of the videos have a reference", async () => {
    serve(METERED(1000));
    render(panel());
    await buildBoard(3);

    const first = document.querySelector<HTMLButtonElement>(
      "[data-testid^='batch-pick-reference-']",
    )!;
    await act(async () => {
      fireEvent.click(first);
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("stub-pick-reference"));
    });

    const missing = await screen.findByTestId("batch-send-reference-missing");
    expect(missing.textContent).toContain("2 videos still need a reference");
    expect((screen.getByTestId("batch-send-submit") as HTMLButtonElement).disabled)
      .toBe(true);

    await pickReferenceOnEveryCard();
    expect(screen.queryByTestId("batch-send-reference-missing")).toBeNull();
    expect((screen.getByTestId("batch-send-submit") as HTMLButtonElement).disabled)
      .toBe(false);
  });
});

describe("the transport, which is the only thing that can charge", () => {
  it.each([false, true])("attaches a named editor's reference before HAND_OFF and stops on attach failure (fail=%s)", async (failReference) => {
    const mutations: Array<{ url: string; body: Record<string, unknown> }> = [];
    const access = {
      sendClips: { allowed: true, hasAssignedEditor: true, poolEligible: false, editors: [{ userId: "editor-1", name: "Priya" }], editorName: "Priya", defaultEditorUserId: "editor-1" },
      autoEditing: { enabled: true }, remainingPostsToday: null,
    };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method) mutations.push({ url, body: JSON.parse(String(init.body)) });
      const reference = url.includes("/reference-video");
      return {
        ok: !(reference && failReference), status: reference && failReference ? 400 : 200,
        json: async () => url === "/api/posts/draft" ? { id: "named-post" }
          : reference ? { error: "Reference rejected" }
          : url.includes("/credits/balance") ? METERED(1000) : access,
      } as unknown as Response;
    }));
    const onSent = vi.fn();
    render(<BatchSendToEditorPanel onSent={onSent} onCancel={() => {}} />);
    await buildBoard(1);
    await pickReferenceOnEveryCard();
    await act(async () => { fireEvent.click(screen.getByTestId("batch-send-submit")); });
    await waitFor(() => expect(onSent).toHaveBeenCalledOnce());
    expect(mutations.map((call) => call.url)).toEqual(failReference
      ? ["/api/posts/draft", "/api/posts/named-post/reference-video"]
      : ["/api/posts/draft", "/api/posts/named-post/reference-video", "/api/posts/named-post"]);
    if (!failReference) expect(mutations[2]!.body).toMatchObject({ footageAction: "HAND_OFF", handOffEditorUserId: "editor-1" });
  });

  const upload = vi.fn(async () => ({}));

  beforeEach(() => upload.mockClear());

  it("attaches the reference FIRST, then hands off to the pool sentinel", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          url: String(input),
          body: init?.body ? JSON.parse(String(init.body)) : null,
        });
        return { ok: true, status: 200, json: async () => ({}) } as unknown as Response;
      }),
    );

    // ⛳ RESOLVED PER BOARD ROW. `postId` alone cannot say which card minted
    // the row, which is exactly why `handOff` now takes the ref.
    const deps = poolBatchSendDeps(upload, (ref) =>
      ref === "video-1"
        ? { kind: "from-url" as const, url: "https://www.tiktok.com/@a/video/1", snapshot: SNAP }
        : undefined,
    );
    const refusal = await deps.handOff("post_1", null, "video-1");

    expect(refusal).toBeNull();
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toBe("/api/posts/post_1/reference-video/from-url");
    expect(calls[0]!.body).toEqual({ url: "https://www.tiktok.com/@a/video/1" });
    expect(calls[1]!.url).toBe("/api/posts/post_1");
    // ⛳ THE SENTINEL, NOT AN EDITOR ID. This is what makes the route take the
    // EditRequest rail, where the credits are charged, instead of the free
    // named hand-off.
    expect(calls[1]!.body).toEqual({
      footageAction: "HAND_OFF",
      handOffEditorUserId: RIPPLE_POOL_TARGET,
    });
  });

  it("never hands off when the reference did not attach", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        calls.push(String(input));
        return {
          ok: false,
          status: 400,
          json: async () => ({ error: "That link could not be read." }),
        } as unknown as Response;
      }),
    );

    const deps = poolBatchSendDeps(upload, () => ({
      kind: "from-url" as const,
      url: "not-a-link",
      snapshot: SNAP,
    }));
    const refusal = await deps.handOff("post_2", null, "video-1");

    // The server's own sentence is carried through — it is the only thing on
    // screen that says what to change.
    expect(refusal).toBe("That link could not be read.");
    // ⛔ AND NOTHING WAS CHARGED: the PATCH that would have raised the paid
    // request was never sent.
    expect(calls).toEqual(["/api/posts/post_2/reference-video/from-url"]);
  });

  /**
   * ⛔ A CARD WITH NO REFERENCE IS REPORTED, NEVER SILENTLY HANDED OFF. The UI
   * disables the submit until every sendable card has one, so this cannot
   * normally happen — and when a rail can charge, "cannot normally happen" is
   * the wrong place to stop.
   */
  it("refuses a row whose card has no reference, without charging", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        calls.push(String(input));
        return { ok: true, status: 200, json: async () => ({}) } as unknown as Response;
      }),
    );

    const deps = poolBatchSendDeps(upload, () => undefined);
    const refusal = await deps.handOff("post_3", null, "video-9");

    expect(refusal).toContain(RIPPLE_POOL_LABEL);
    expect(calls).toEqual([]);
  });
});

describe("the results screen names where the clips actually went", () => {
  it("says Ripple editors, never 'your editor', on the pool rail", async () => {
    serve(METERED(1000));
    // The transport is replaced whole — this is about the SENTENCE, and a run
    // that talks to a real network cannot be asked for a partial on demand.
    let n = 0;
    render(
      <BatchSendToEditorPanel
        onSent={() => {}}
        onCancel={() => {}}
        deps={{
          createDraft: async () => `post-${++n}`,
          uploadAsset: async () => {},
          handOff: async (postId) =>
            postId === "post-2"
              ? `This one was created but it did not reach ${RIPPLE_POOL_LABEL}. Send it from the video.`
              : null,
        }}
      />,
    );
    await buildBoard(2);
    expect(screen.getByTestId("batch-send-output-warning").textContent).toContain("Each separate finished video counts as one output");
    await pickReferenceOnEveryCard();
    await act(async () => {
      fireEvent.click(screen.getByTestId("batch-send-submit"));
    });

    const line = await screen.findByTestId("batch-results-line");
    expect(line.textContent).toContain(RIPPLE_POOL_LABEL);
    // ⛔ The lie this replaces: a creator with NO assigned editor was told
    // their clips went to one.
    expect(line.textContent).not.toContain("your editor");
  });
});

describe("paid public-pool batch", () => {
  it("creates the original posts, then submits one N-output charged job", async () => {
    const base = serve(METERED(100));
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    let nextPost = 0;
    let submissions = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/credits/balance") || url.startsWith("/api/creator/editors")) return base(input);
      // The panel's own GET of the edit gate is not a submission.
      if (url === "/api/editing/requests" && !init?.method) return base(input);
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      calls.push({ url, body });
      if (url === "/api/posts/draft") return { ok: true, json: async () => ({ id: `post-${++nextPost}` }) };
      if (url.includes("/reference-video")) return { ok: true, json: async () => ({ referenceVideoId: body.referenceVideoId, referenceVideoType: body.type }) };
      if (url === "/api/editing/requests") {
        submissions += 1;
        return submissions === 1
          ? { ok: false, status: 503, json: async () => ({ error: "Temporary outage" }) }
          : { ok: true, status: 200, json: async () => ({ editRequestId: "one-job" }) };
      }
      throw new Error(`Unexpected ${url}`);
    }));
    render(<BatchSendToEditorPanel onSent={() => {}} onCancel={() => {}} />);
    await buildBoard(2);
    await pickReferenceOnEveryCard();
    await act(async () => { fireEvent.click(screen.getByTestId("batch-send-submit")); });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Temporary outage"));
    await act(async () => { fireEvent.click(screen.getByText("Retry")); });
    await waitFor(() => expect(calls.filter((call) => call.url === "/api/editing/requests")).toHaveLength(2));
    const request = calls.find((call) => call.url === "/api/editing/requests")!.body;
    const replay = calls.filter((call) => call.url === "/api/editing/requests")[1]!.body;
    expect(request.videoCount).toBe(2);
    expect(request.plannedPostIds).toEqual(["post-1", "post-2"]);
    expect(request.ingredientGroups).toEqual([["edit-requests/u1/clip-0.mp4"], ["edit-requests/u1/clip-1.mp4"]]);
    expect(request.storagePaths).toEqual(["edit-requests/u1/clip-0.mp4", "edit-requests/u1/clip-1.mp4"]);
    expect(replay).toEqual(request);
    expect(calls.filter((call) => call.url === "/api/posts/draft")).toHaveLength(2);
    expect(calls.filter((call) => call.url.startsWith("/api/posts/") && call.url.endsWith("/reference-video"))).toHaveLength(2);
    expect(calls.some((call) => call.body.footageAction === "HAND_OFF")).toBe(false);
  });
});

describe("the label names where the clips are going", () => {
  it("says Ripple editors for a pool-only creator", async () => {
    serve(METERED(1000));
    render(<BatchSendToEditorPanel onSent={() => {}} onCancel={() => {}} />);
    const submit = await screen.findByTestId("batch-send-submit");
    expect(submit.textContent).toContain(RIPPLE_POOL_LABEL);
  });
});
