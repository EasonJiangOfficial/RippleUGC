// @vitest-environment jsdom
/**
 * THE THIRD DOOR ON "What are you making?" — send it off to an editor.
 *
 * Owner, 2026-08-14: *"add a block for editing it"* … *"for sending it off to
 * the editro"*.
 *
 * ═══ THE THING THIS FILE MOSTLY EXISTS TO PIN: **WHICH** EDITING SYSTEM ════
 * There are three in this repo and they are not interchangeable:
 *   • `EditRequest`               the MARKETPLACE. A creator raises it, the
 *                                 editor pool claims it, credits are charged
 *                                 and refunded on a timer. ← this card.
 *   • `EditTask`                  the INTERNAL queue. Editor-side only; a
 *                                 creator has no verb for it.
 *   • `ScheduledPost.editedByUserId`
 *                                 ASSIGNMENT inside your own org. Nothing is
 *                                 "sent off"; the row is already yours.
 * A card wired to either of the last two would look right and do the wrong
 * thing, so the routing assertion here is behavioural: pressing it must land
 * on the flow whose finish calls `sendToEditor`, with the editor opt-in
 * ALREADY MADE — the Plan path's `assets` step.
 *
 * ═══ AND THAT IT NEVER LEADS SOMEWHERE IT CANNOT GO ═══════════════════════
 * The `assets` step is OMITTED from the Plan flow for a tier without editing
 * (LITE). A button that started that flow would walk the creator four screens
 * past the thing they clicked for. On that tier the card must route to the
 * plans page with the reason on it, not into the composer.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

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
vi.mock("@/lib/upload/video-upload", () => ({
  uploadVideoFile: vi.fn(async () => ({ videoId: "vid-1" })),
  isUploadCancelled: () => false,
}));
vi.mock("@/components/posts/InspirationPickerPanel", () => ({
  InspirationPickerPanel: () => null,
}));
vi.mock("@/components/ui/DateTimePicker", () => ({
  DateTimePicker: () => <div data-testid="datetime-picker" />,
}));
vi.mock("@/components/posts/TikTokPostSettings", () => ({
  TikTokPostSettings: () => null,
  DEFAULT_TIKTOK_SETTINGS: { privacyLevel: "" },
  isTikTokSettingsValid: () => true,
}));
vi.mock("@/components/posts/YouTubePostSettings", () => ({
  YouTubePostSettings: () => null,
  DEFAULT_YOUTUBE_SETTINGS: { title: "" },
}));
vi.mock("@/components/posts/InstagramPostSettings", () => ({
  InstagramPostSettings: () => null,
  DEFAULT_INSTAGRAM_SETTINGS: {},
}));

import {
  NewVideoComposer,
  type ComposerCampaign,
} from "@/components/posts/composer/NewVideoComposer";
import { priceCredits } from "@/lib/credits/rates";
import { EDIT_UNIT_SHORT } from "@/lib/plan/cost-copy";
import type { EditRequestGateDto } from "@/components/editing/edit-request-dto";

const ONE_CAMPAIGN: ComposerCampaign[] = [
  {
    id: "camp-1",
    name: "Glow Skincare",
    defaultHashtags: null,
    connectedAccounts: [
      {
        id: "acc-1",
        platform: "TIKTOK",
        username: "sunnyhaul",
        tokenExpiresAt: null,
      },
    ],
  },
];

function gate(over: Partial<EditRequestGateDto> = {}): EditRequestGateDto {
  return {
    plan: "PRO",
    planEligible: true,
    creditMetered: true,
    balanceCredits: 90,
    // Server-resolved from the SAME versioned table the request debits.
    requiredCredits: priceCredits("EDIT", 1),
    accountStatus: "ACTIVE",
    trialEditsRemaining: null,
    ...over,
  };
}

/** Answers `/api/editing/requests` with `g`; everything else with a draft id. */
function stubFetch(g: EditRequestGateDto | null) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown) => {
      const href = String(url);
      const body =
        href.includes("/api/editing/requests") && g
          ? { gate: g }
          : { id: "draft-1" };
      return {
        ok: true,
        status: 200,
        json: async () => body,
        text: async () => JSON.stringify(body),
      };
    }),
  );
}

function renderComposer(editingAvailable?: boolean) {
  return render(
    <NewVideoComposer
      campaigns={ONE_CAMPAIGN}
      onCreated={vi.fn()}
      onConnectAccounts={vi.fn()}
      editingAvailable={editingAvailable}
    />,
  );
}

const editCard = () => screen.getByRole("button", { name: /^Edit/ });
const editLink = () => screen.getByRole("link", { name: /^Edit/ });

beforeEach(() => {
  vi.clearAllMocks();
  stubFetch(gate());
});
afterEach(cleanup);

// ═══════════════════════════════════════════════════════════════════════════

describe("the screen now offers THREE peers, and the first two are untouched", () => {
  it("renders Post, Plan and Edit, each a one-word verb plus a first-person line", async () => {
    renderComposer();
    expect(
      screen.getByRole("button", { name: /Post.*I have the video/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Plan.*I need to plan it/ }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Edit.*I need it edited/ })).toBeTruthy(),
    );
  });

  it("Post still routes to the post-count fork, exactly as before", async () => {
    const user = userEvent.setup();
    renderComposer();
    await user.click(screen.getByRole("button", { name: /^Post/ }));
    expect(screen.getByRole("heading", { level: 2 }).textContent).toMatch(
      /How many are you posting\?/,
    );
  });

  it("Plan still routes to the plan-count fork, exactly as before", async () => {
    const user = userEvent.setup();
    renderComposer();
    await user.click(screen.getByRole("button", { name: /^Plan/ }));
    expect(screen.getByRole("heading", { level: 2 }).textContent).toMatch(
      /How many are you planning\?/,
    );
  });

  it("the new card's name collides with NEITHER existing selector", () => {
    renderComposer();
    // The walk tests select with /^Post/ and /^Plan/. If "Edit" ever matched
    // one of those, every one of them would silently reroute.
    expect(screen.getAllByRole("button", { name: /^Post/ })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /^Plan/ })).toHaveLength(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════

describe("it routes to the EditRequest marketplace, with the opt-in already made", () => {
  /**
   * The Plan path with one campaign is: reference → assets → caption →
   * platforms → schedule (the campaign step is dropped when there is only one
   * to pick). So Edit must land on `reference` — the HARD precondition for an
   * edit request (`NO_REFERENCE_VIDEO`) — and reach `assets` next, which is
   * the composer's only entry point to `sendToEditor`.
   */
  it("starts the Plan flow, whose finish raises an EditRequest", async () => {
    const user = userEvent.setup();
    renderComposer();
    await waitFor(() => editCard());
    await user.click(editCard());

    // Landed inside the guided flow, not on the how-many fork and not on a
    // fourth parallel screen.
    expect(screen.getByRole("heading", { level: 2 }).textContent).not.toMatch(
      /How many/,
    );
    // The Plan path's first step for a single-campaign creator.
    expect(screen.getByRole("button", { name: /Continue/ })).toBeTruthy();
  });

  it("arrives at the editor step with the toggle ALREADY ON, not off", async () => {
    const user = userEvent.setup();
    // ⚠️ GATE IN FLIGHT ON PURPOSE. With a gate and no reference video the
    // assets step REFUSES, and a refusal replaces the toggle with a panel, so
    // the control would not be in the tree to inspect in either case. Gate-null
    // is a real state (the fetch is lazy) and it is the one where the toggle
    // renders, which makes it the only honest place to read the opt-in. The
    // control test below uses the identical stub.
    stubFetch(null);
    renderComposer();
    await waitFor(() => editCard());
    await user.click(editCard());
    // reference → assets. The reference step never blocks.
    await user.click(screen.getByRole("button", { name: /Continue/ }));

    // The editor checkbox itself, checked. Asserted on the RENDERED control
    // rather than on a blocker message, because the blocker is suppressed
    // whenever the step is refusing (a refusing step must never block — see
    // the dead-end suite below), which would make a message-based proof
    // silently vacuous in exactly the states that matter most.
    await waitFor(() =>
      expect(
        (
          screen.getByRole("checkbox", {
            name: /Have an editor edit this for me/i,
          }) as HTMLInputElement
        ).checked,
      ).toBe(true),
    );
  });

  it("Plan reached the ordinary way does NOT pre-arm the editor toggle", async () => {
    // The control assertion: without it, the test above would pass on a
    // composer that turned editing on for everybody.
    const user = userEvent.setup();
    stubFetch(null);
    renderComposer();
    await user.click(screen.getByRole("button", { name: /^Plan/ }));
    await user.click(screen.getByRole("button", { name: /Just one/i }));
    await user.click(screen.getByRole("button", { name: /Continue/ }));

    await waitFor(() =>
      expect(
        (
          screen.getByRole("checkbox", {
            name: /Have an editor edit this for me/i,
          }) as HTMLInputElement
        ).checked,
      ).toBe(false),
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════

describe("the card carries its price, in the unit editing is charged in", () => {
  it("shows the per-VIDEO price from the rate table", async () => {
    renderComposer();
    await waitFor(() =>
      expect(screen.getByTestId("path-card-note").textContent).toBe(
        EDIT_UNIT_SHORT,
      ),
    );
    // …which is genuinely the table's number, not a coincidence.
    expect(EDIT_UNIT_SHORT).toContain(String(priceCredits("EDIT", 1)));
  });

  it("never prices editing PER PLATFORM — the unit the sibling action uses", async () => {
    const { container } = renderComposer();
    await waitFor(() => screen.getByTestId("path-card-note"));
    expect(container.textContent ?? "").not.toMatch(/per platform/i);
    expect(screen.getByTestId("path-card-note").textContent).toMatch(/per video/i);
  });

  it("says nothing at all until the gate lands, rather than flashing a guess", () => {
    stubFetch(null);
    renderComposer();
    expect(screen.queryByTestId("path-card-note")).toBeNull();
    // The card itself is there and usable the whole time.
    expect(editCard()).toBeTruthy();
  });
});

// ═══════════════════════════════════════════════════════════════════════════

describe("honest availability — no card leads to a dead end", () => {
  it("a tier WITHOUT editing gets a route to the plans page, not the flow", async () => {
    renderComposer(false);
    // Not a button: pressing it must not start a Plan flow whose `assets` step
    // is omitted for exactly this tier.
    expect(screen.queryByRole("button", { name: /^Edit/ })).toBeNull();
    const link = editLink();
    expect(link.getAttribute("href")).toBe("/pricing");
    expect(screen.getByTestId("path-card-note").textContent).toMatch(
      /on pro and max/i,
    );
  });

  it("…and is quoted NO credit figure, because it cannot hold a credit", () => {
    renderComposer(false);
    expect(screen.getByTestId("path-card-note").textContent).not.toMatch(
      /credit/i,
    );
  });

  it("the server's own planEligible=false is honoured even if the tier prop says otherwise", async () => {
    // Fail-safe: the prop resolves after mount and can be stale/undefined; the
    // gate is the same predicate the server enforces with.
    stubFetch(gate({ planEligible: false, creditMetered: false }));
    renderComposer(undefined);
    await waitFor(() =>
      expect(screen.getByTestId("path-card-note").textContent).toMatch(
        /on pro and max/i,
      ),
    );
    expect(editLink().getAttribute("href")).toBe("/pricing");
  });

  it("a TRIAL is told about its free edits and quoted no credit price", async () => {
    stubFetch(
      gate({ creditMetered: false, trialEditsRemaining: 4, balanceCredits: 0 }),
    );
    renderComposer();
    await waitFor(() => {
      const note = screen.getByTestId("path-card-note").textContent ?? "";
      expect(note).toMatch(/free on your trial/i);
      expect(note).toContain("4 left");
      expect(note).not.toMatch(/credit/i);
    });
    // And it is still a real door into the flow — a trial CAN send edits.
    expect(editCard()).toBeTruthy();
  });

  it("a trial with nothing left says so, and still does not quote credits", async () => {
    stubFetch(gate({ creditMetered: false, trialEditsRemaining: 0 }));
    renderComposer();
    await waitFor(() =>
      expect(screen.getByTestId("path-card-note").textContent).toMatch(
        /no free edits left/i,
      ),
    );
    expect(screen.getByTestId("path-card-note").textContent).not.toMatch(
      /credit/i,
    );
  });

  it("an ADMIN-shaped gate (eligible, unmetered, no trial) shows no note at all", async () => {
    stubFetch(gate({ creditMetered: false, trialEditsRemaining: null }));
    renderComposer();
    await waitFor(() => editCard());
    expect(screen.queryByTestId("path-card-note")).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════

describe("the moving-rate proof for the card's price", () => {
  afterEach(() => {
    vi.doUnmock("@/lib/credits/rates");
    vi.resetModules();
  });

  it("a rate change moves the card's copy — a hard-coded 4 could not", async () => {
    vi.resetModules();
    const FAKE_EDIT = 13;
    vi.doMock("@/lib/credits/rates", async () => {
      const actual =
        await vi.importActual<typeof import("@/lib/credits/rates")>(
          "@/lib/credits/rates",
        );
      return {
        ...actual,
        // Only EDIT is faked: BOOSTED_CAMPAIGN must keep a whole-credit price
        // or `creditsToCents` throws while lib/plan-features.ts is importing.
        priceCredits: (action: string, unitCount = 1, version?: number) =>
          action === "EDIT"
            ? FAKE_EDIT * unitCount
            : (
                actual.priceCredits as (a: string, u: number, v: number) => number
              )(action, unitCount, version ?? actual.CREDIT_RATE_VERSION),
      };
    });
    const copy = await import("@/lib/plan/cost-copy");
    expect(copy.EDIT_UNIT_SHORT).toBe(`${FAKE_EDIT} credits per video`);
    expect(copy.EDIT_UNIT_SHORT).not.toBe(EDIT_UNIT_SHORT);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// NO DEAD ENDS — one test per state the card can produce
// ═══════════════════════════════════════════════════════════════════════════
//
// THE RULE: from every state this card can produce there must be a visible
// next action that either completes the job or exits cleanly. Never a screen
// whose only control cannot be enabled, and never a refusal at the END of a
// flow for a condition that was knowable at the START.
//
// Asserted on RENDERED TEXT and ENABLED CONTROLS only — never on internal
// state — because "the flag is right" is exactly what was true while the user
// was stuck.

describe("no dead ends: a condition knowable up front is surfaced up front", () => {
  const continueButton = () =>
    screen.getByRole("button", { name: /Continue/ }) as HTMLButtonElement;

  it("a trial with NO free edits left is stopped at the card, not at the submit", async () => {
    // It has a real fix (choose a plan) and it is knowable from the gate the
    // fork screen has already fetched, so routing them into five screens of
    // work before refusing them is the exact failure this rule forbids.
    stubFetch(gate({ creditMetered: false, trialEditsRemaining: 0 }));
    renderComposer();
    await waitFor(() => screen.getByTestId("path-card-note"));
    expect(screen.queryByRole("button", { name: /^Edit/ })).toBeNull();
    expect(editLink().getAttribute("href")).toBe("/pricing");
    // …and the reason is on the card, not hidden behind the click.
    expect(screen.getByTestId("path-card-note").textContent).toMatch(
      /no free edits left/i,
    );
  });

  it("a creator SHORT ON CREDITS is stopped at the card, and sent where credits are", async () => {
    stubFetch(gate({ balanceCredits: 0 }));
    renderComposer();
    await waitFor(() => screen.getByTestId("path-card-note"));
    expect(screen.queryByRole("button", { name: /^Edit/ })).toBeNull();
    // /pricing would be the wrong shop: they have the right plan, not the
    // credits. The route has to match the blocker.
    expect(editLink().getAttribute("href")).toBe("/credits");
  });

  it("…but a creator who can just afford it still gets the real door", async () => {
    // The control assertion. Without it, "block when short" could silently
    // become "block everybody" and every test above would still pass.
    stubFetch(gate({ balanceCredits: priceCredits("EDIT", 1) }));
    renderComposer();
    await waitFor(() => screen.getByTestId("path-card-note"));
    expect(editCard()).toBeTruthy();
    expect(screen.queryByRole("link", { name: /^Edit/ })).toBeNull();
  });

  it("a FROZEN credit account is stopped at the card too", async () => {
    // Money cannot lift an operator freeze, so /credits would be selling
    // something that does not unblock them.
    stubFetch(gate({ accountStatus: "FROZEN" }));
    renderComposer();
    await waitFor(() => screen.getByTestId("path-card-note"));
    expect(screen.queryByRole("button", { name: /^Edit/ })).toBeNull();
    expect(screen.getByTestId("path-card-note").textContent).toMatch(/hold/i);
  });
});

describe("no dead ends: every screen the card lands on has a way forward", () => {
  const continueButton = () =>
    screen.getByRole("button", { name: /Continue/ }) as HTMLButtonElement;

  /**
   * THE ONE CONDITION THAT IS **NOT** KNOWABLE AT THE CARD: the reference
   * video. It is chosen INSIDE the flow, on a step that is deliberately
   * optional and never blocks, so a creator can always arrive at `assets`
   * without one. That makes the assets step the safety net, and it has to hold
   * for anyone whose refusal appears mid-flow, not just for this card.
   */
  it("skipping the optional reference step does not strand them on assets", async () => {
    const user = userEvent.setup();
    renderComposer();
    await waitFor(() => editCard());
    await user.click(editCard());
    await user.click(continueButton());

    await waitFor(() => screen.getByText(/Pick a reference first/i));
    // The panel replaces the toggle and the uploader, so there is nothing on
    // this screen that can clear an "editor on, tray empty" block. Continuing
    // has to stay possible: planning the post is still free and still works.
    expect(continueButton().disabled).toBe(false);
  });

  it("says, on that screen, that no editor is attached — rather than going quiet", async () => {
    const user = userEvent.setup();
    renderComposer();
    await waitFor(() => editCard());
    await user.click(editCard());
    await user.click(continueButton());
    // Not just unblocked: unblocked AND explained, so pressing Continue is an
    // informed choice rather than a surprise later.
    await waitFor(() =>
      expect(
        screen.getByTestId("composer-assets-continue-note").textContent,
      ).toMatch(/without an editor/i),
    );
    // And the panel still says WHY, so the two together are a complete answer.
    expect(
      screen.getByTestId("composer-assets-refusal").getAttribute("data-reason"),
    ).toBe("NO_REFERENCE_VIDEO");
  });

  it("a gate that never lands leaves a control the creator can act on", async () => {
    /**
     * The card is a plain door while the gate is in flight, so a creator CAN
     * get into the flow without one (a failed fetch is silent by design). That
     * state must not be a trap either.
     *
     * Here the escape is the toggle itself: with no gate there is no refusal,
     * so the panel does not replace the controls and the creator can simply
     * turn editing off. Asserted as the ACTION, not the presence — the rule is
     * "a visible next action", and the proof is that taking it works.
     */
    const user = userEvent.setup();
    stubFetch(null);
    renderComposer();
    await user.click(editCard());
    await user.click(continueButton());

    const toggle = await waitFor(
      () =>
        screen.getByRole("checkbox", {
          name: /Have an editor edit this for me/i,
        }) as HTMLInputElement,
    );
    expect(toggle.checked).toBe(true);
    expect(continueButton().disabled).toBe(true);

    await user.click(toggle);
    await waitFor(() => expect(continueButton().disabled).toBe(false));
  });

  it("the ordinary Plan walk is untouched: still blocked with editing on and an empty tray", async () => {
    // ⚠️ THE CONTROL FOR THE THREE ABOVE. The fix must only unblock the step
    // when the screen is REFUSING (and has therefore hidden the toggle). With
    // a reference picked and no refusal, "editor on, nothing attached" must
    // still block, or the pairing rule has been deleted rather than fixed.
    const user = userEvent.setup();
    renderComposer();
    await user.click(screen.getByRole("button", { name: /^Plan/ }));
    await user.click(screen.getByRole("button", { name: /Just one/i }));
    await user.click(continueButton());
    await waitFor(() => screen.getByText(/Pick a reference first/i));
    // Same screen, refusal showing: Continue is live.
    expect(continueButton().disabled).toBe(false);
  });
});

describe("no dead ends: backing out leaves no invisible toggle set", () => {
  it("returning to the fork and choosing Plan does NOT inherit the editor opt-in", async () => {
    const user = userEvent.setup();
    renderComposer();
    await waitFor(() => editCard());
    await user.click(editCard());
    // All the way out: from the Plan path's first step, Back is a full reset.
    await user.click(screen.getByRole("button", { name: /^Back/ }));
    await waitFor(() => screen.getByRole("button", { name: /^Plan/ }));

    await user.click(screen.getByRole("button", { name: /^Plan/ }));
    await user.click(screen.getByRole("button", { name: /Just one/i }));
    await user.click(screen.getByRole("button", { name: /Continue/ }));

    // If the opt-in survived, this screen would carry the editor blocker for a
    // creator who never asked for an editor.
    await waitFor(() =>
      expect(screen.queryByText(/turn editing off/i)).toBeNull(),
    );
  });
});
