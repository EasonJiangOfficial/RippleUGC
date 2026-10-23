// @vitest-environment jsdom
/**
 * NewVideoComposer — the step ORDER as rendered, not just as computed.
 *
 * `__tests__/lib/planner/composer-steps.test.ts` pins the pure machine. This
 * file pins the two things only the component can be wrong about, both from
 * the owner's 2026-08-02 requests:
 *
 *   1. *"the first thing before attaching vids is select campaign"* — the
 *      campaign screen renders BEFORE the uploader (Post) and before the
 *      reference picker (Plan), it blocks until answered, and it is absent
 *      when there is nothing to decide (1 campaign, or none) so neither case
 *      becomes friction or a dead end.
 *   2. *"combine caption and hashtags in the same phase"* — ONE screen with
 *      both fields and ONE Continue, which lands on the platforms step.
 *
 * Plus the dependency that made the reorder worth doing at all: the campaign's
 * default hashtags still seed the box, and still never overwrite typed text.
 */
// ⛳ The caption step title changed 2026-08-27 (owner: *"What does the psot
// say? doesnt amek sense it should say 'choose a caption and hashtags'"*).
// These cases navigate BY that title, so they follow it; what each one
// asserts about the step is unchanged.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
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

const uploadVideoFile = vi.fn(async () => ({ videoId: "vid-1" }));
vi.mock("@/lib/upload/video-upload", () => ({
  uploadVideoFile: (...args: unknown[]) =>
    (uploadVideoFile as unknown as (...a: unknown[]) => unknown)(...args),
  isUploadCancelled: () => false,
}));

// Heavy children the step order does not depend on.
vi.mock("@/components/posts/VideoCoverPicker", () => ({
  VideoCoverPicker: () => <div data-testid="video-cover-picker" />,
}));
vi.mock("@/components/posts/InspirationPickerPanel", () => ({
  InspirationPickerPanel: () => null,
}));
vi.mock("@/components/ui/DateTimePicker", () => ({
  /**
   * ⛳ A FUNCTIONAL STUB, NOT `() => null`.
   *
   * The per-video schedule rows use the real `DateTimePicker` now (owner:
   * *"use the already availble calendar component for individual
   * scheduling"*), so a stub that renders nothing would delete the only
   * control those tests drive. This renders the one thing the composer
   * depends on — a labelled control that reports a value — and the picker's
   * own behaviour is covered by its own tests.
   */
  DateTimePicker: ({
    value,
    onChange,
    triggerAriaLabel,
  }: {
    value: string;
    onChange: (v: string) => void;
    triggerAriaLabel?: string;
  }) => (
    <input
      type="datetime-local"
      data-testid="datetime-picker"
      aria-label={triggerAriaLabel}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));
vi.mock("@/components/posts/TikTokPostSettings", () => ({
  TikTokPostSettings: () => <div data-testid="tiktok-settings" />,
  DEFAULT_TIKTOK_SETTINGS: { privacyLevel: "" },
  isTikTokSettingsValid: () => true,
}));
vi.mock("@/components/posts/YouTubePostSettings", () => ({
  YouTubePostSettings: () => <div data-testid="youtube-settings" />,
  DEFAULT_YOUTUBE_SETTINGS: { title: "" },
}));
vi.mock("@/components/posts/InstagramPostSettings", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/components/posts/InstagramPostSettings")>(),
  InstagramPostSettings: () => <div data-testid="instagram-settings" />,
  DEFAULT_INSTAGRAM_SETTINGS: {},
}));

import { campaignEdgeColors } from "@/lib/campaign-edge-color";
import {
  NewVideoComposer,
  type ComposerCampaign,
} from "@/components/posts/composer/NewVideoComposer";

const GLOW: ComposerCampaign = {
  id: "camp-glow",
  name: "Glow Skincare",
  defaultHashtags: "#glowskincare #grwm",
  connectedAccounts: [
    {
      id: "acc-tiktok",
      platform: "TIKTOK",
      username: "sunnyhaul",
      tokenExpiresAt: null,
    },
  ],
};

/** Deliberately has NO default hashtags — that is what proves the re-seed. */
const NORTH: ComposerCampaign = {
  id: "camp-north",
  name: "Northbound Coffee",
  defaultHashtags: null,
  connectedAccounts: [
    {
      id: "acc-ig",
      platform: "INSTAGRAM",
      username: "north.bound",
      tokenExpiresAt: null,
    },
  ],
};

const TWO = [GLOW, NORTH];

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ id: "draft-1" }),
      text: async () => JSON.stringify({ id: "draft-1" }),
    })),
  );
});

function renderComposer(campaigns: ReadonlyArray<ComposerCampaign>) {
  return render(
    <NewVideoComposer
      campaigns={campaigns}
      onCreated={vi.fn()}
      onConnectAccounts={vi.fn()}
    />,
  );
}

const stepHeading = () =>
  screen.getByRole("heading", { level: 2 }).textContent?.trim();

const continueButton = () =>
  screen.getByRole("button", { name: /Continue|Schedule it/ });

/**
 * Post/Plan, then "Just one".
 *
 * The count screen (owner, 2026-08-20: *"when I hit post or plan there should
 * be a single video or batch video option just like v2"*) sits between the root
 * fork and the first step. Every walk in this file is the SINGLE flow, so it
 * answers "Just one" and everything after it is unchanged.
 */
async function choosePath(user: ReturnType<typeof userEvent.setup>, path: "Post" | "Plan") {
  await user.click(screen.getByRole("button", { name: new RegExp(`^${path}`) }));
  await user.click(screen.getByRole("button", { name: /^Just one/ }));
}

/**
 * Press Continue until the screen titled `heading` is showing.
 *
 * DERIVED, NOT COUNTED — 2026-08-03. These walks used to be literal runs of
 * `await user.click(continueButton())` with a `// → caption` comment on each,
 * and adding one Plan-only step broke eight of them at once, none for a reason
 * that had anything to do with what they assert. The flow's length is already
 * data-dependent by design (`stepsForPath` drops the campaign step), so a
 * hard-coded step count was never a property worth pinning HERE; the shape is
 * pinned exactly once, in `__tests__/lib/planner/composer-steps.test.ts`, and in
 * the one test below whose actual subject is the sequence of screens.
 *
 * The cap is a real assertion, not a convenience: it fails loudly if the target
 * screen is unreachable, so a broken flow cannot make a test silently pass by
 * spinning forever or by stopping somewhere else.
 */
async function advanceTo(
  user: ReturnType<typeof userEvent.setup>,
  heading: string,
  maxSteps = 8,
) {
  for (let i = 0; i < maxSteps; i++) {
    if (stepHeading() === heading) return;
    await user.click(continueButton());
  }
  expect({ reached: stepHeading(), wanted: heading }).toEqual({
    reached: heading,
    wanted: heading,
  });
}

/** The same walk, backwards. Same reasoning as `advanceTo`. */
async function backTo(
  user: ReturnType<typeof userEvent.setup>,
  heading: string,
  maxSteps = 8,
) {
  for (let i = 0; i < maxSteps; i++) {
    if (stepHeading() === heading) return;
    await user.click(screen.getByRole("button", { name: /Back/ }));
  }
  expect({ reached: stepHeading(), wanted: heading }).toEqual({
    reached: heading,
    wanted: heading,
  });
}

describe("the campaign is the FIRST step on both paths", () => {
  it("Post opens on the campaign screen, not the uploader", async () => {
    const user = userEvent.setup();
    renderComposer(TWO);
    await choosePath(user, "Post");

    expect(stepHeading()).toBe("Which UGC deal is this for?");
    // The thing it must come BEFORE.
    expect(screen.queryByText("Choose a video file")).toBeNull();
    // Both campaigns are offered, with what each one scopes.
    expect(screen.getByRole("radio", { name: /Glow Skincare/ })).toBeTruthy();
    expect(screen.getByRole("radio", { name: /Northbound Coffee/ })).toBeTruthy();
  });

  it("Plan opens on the campaign screen, not the reference picker", async () => {
    const user = userEvent.setup();
    renderComposer(TWO);
    await choosePath(user, "Plan");

    expect(stepHeading()).toBe("Which UGC deal is this for?");
    expect(screen.queryByText("Choose a reference video")).toBeNull();
  });

  it("blocks until a campaign is chosen, and says why", async () => {
    const user = userEvent.setup();
    renderComposer(TWO);
    await choosePath(user, "Plan");

    expect(continueButton().hasAttribute("disabled")).toBe(true);
    expectRefusalAnnouncedNotShown(continueButton(), "Pick a UGC deal to continue.");

    await user.click(screen.getByRole("radio", { name: /Glow Skincare/ }));
    expect(continueButton().hasAttribute("disabled")).toBe(false);

    await user.click(continueButton());
    // ⚠️ THE DEAL STEP LEADS INTO THE MATERIAL STEPS. `reference` moved behind
    // them on 2026-08-23 so "required when this video goes to an editor" is
    // decidable where it is enforced, and the finished-video step was removed
    // from Plan entirely. This creator has no editor, so `clips` is absent too.
    expect(stepHeading()).toBe("Start from a reference");
  });

  it("the Post path reaches the uploader only AFTER the campaign", async () => {
    const user = userEvent.setup();
    renderComposer(TWO);
    await choosePath(user, "Post");
    await user.click(screen.getByRole("radio", { name: /Northbound Coffee/ }));
    await user.click(continueButton());

    // ⛳ THE REFERENCE STEP SITS BETWEEN THEM SINCE 2026-08-23 — owner: *"the
    // posting flow needs the assign refernce video step before the caption and
    // hashtags step"*, *"for the single psoting flow it should be after the
    // campaign selector step"*. It is optional, so Continue is live.
    expect(stepHeading()).toBe("Start from a reference");
    await user.click(continueButton());

    expect(stepHeading()).toBe("Add your video");
    expect(screen.getByText("Choose a video file")).toBeTruthy();
  });

  it("Back from the campaign step returns to the one-or-many question, then the fork", async () => {
    const user = userEvent.setup();
    renderComposer(TWO);
    await choosePath(user, "Plan");
    // Back is the question the creator ANSWERED to get here, which is now
    // "how many", not "post or plan".
    await user.click(screen.getByRole("button", { name: /Back/ }));
    expect(
      screen.getByRole("heading", { name: "How many are you planning?" }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Back/ }));
    expect(
      screen.getByRole("heading", { name: "What are you making?" }),
    ).toBeTruthy();
  });
});

describe("neither the one-campaign nor the no-campaign creator is trapped", () => {
  it("ONE campaign: no campaign screen at all, and it is auto-applied", async () => {
    const user = userEvent.setup();
    renderComposer([GLOW]);
    await choosePath(user, "Plan");

    // Straight to the real first decision — a step with a single option is
    // friction, not a decision.
    expect(stepHeading()).toBe("Start from a reference");
    expect(screen.queryByRole("radiogroup", { name: "UGC Deal" })).toBeNull();
    // ⚠️ 1/5 SINCE 2026-08-23, not 1/4. The Plan path gained an optional
    // finished-video step, so the rail and the counter had to move with it on
    // EVERY branch. Pinned exactly, because a stale counter is the defect.
    expect(screen.getByText("1/4")).toBeTruthy();

    // …and the flow is still SCOPED: the campaign's defaults seeded.
    await user.click(continueButton()); // → caption
    expect(
      (screen.getByLabelText("Hashtags") as HTMLInputElement).value,
    ).toBe("#glowskincare #grwm");
  });

  it("NO campaigns: no empty first step, and the platforms step says what to do", async () => {
    const user = userEvent.setup();
    renderComposer([]);
    await choosePath(user, "Plan");

    expect(stepHeading()).toBe("Start from a reference");
    expect(screen.queryByRole("radiogroup", { name: "UGC Deal" })).toBeNull();
    // Blocked by nothing at all here — a first step with no options would be
    // a dead end, so there isn't one.
    expect(continueButton().hasAttribute("disabled")).toBe(false);

    await advanceTo(user, "Where should it post?");
    expect(stepHeading()).toBe("Where should it post?");
    expect(
      screen.getByText("Create a UGC deal first, then connect an account to it."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Connect an account" })).toBeTruthy();
  });

  it("a campaigns refetch that removes the step we are ON snaps back instead of submitting", async () => {
    // `campaigns` comes from a fetch. If it shrinks to one while the creator
    // stands on the campaign step, that step leaves the flow — and an orphaned
    // step has no next step, which would turn Continue into "Schedule it".
    const user = userEvent.setup();
    const { rerender } = renderComposer(TWO);
    await choosePath(user, "Post");
    expect(stepHeading()).toBe("Which UGC deal is this for?");

    rerender(
      <NewVideoComposer
        campaigns={[GLOW]}
        onCreated={vi.fn()}
        onConnectAccounts={vi.fn()}
      />,
    );

    // Dropping the campaign step leaves `reference` as the new first step, so
    // that is where the snap-back lands.
    await waitFor(() => expect(stepHeading()).toBe("Start from a reference"));
    expect(screen.queryByRole("button", { name: "Schedule it" })).toBeNull();
  });
});

describe("caption and hashtags are ONE step", () => {
  it("puts both fields on one screen behind one Continue, landing on platforms", async () => {
    const user = userEvent.setup();
    renderComposer(TWO);
    await choosePath(user, "Plan");
    await user.click(screen.getByRole("radio", { name: /Glow Skincare/ }));
    await advanceTo(user, "Choose a caption and hashtags");

    expect(stepHeading()).toBe("Choose a caption and hashtags");
    expect(screen.getByLabelText("Caption")).toBeTruthy();
    expect(screen.getByLabelText("Hashtags")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Continue" })).toHaveLength(1);

    // ONE Continue — there is no "Add hashtags" screen in between any more.
    await user.click(continueButton());
    expect(stepHeading()).toBe("Where should it post?");
  });

  /**
   * ⚠️ FIVE SCREENS FOR THIS CREATOR, and the count is data-dependent by
   * design. The editor-facing material step (`clips`) is dropped for anyone
   * with no assigned editor — this creator has none — so it is correctly
   * absent from the list below. V2's `assets` step, which was unconditional,
   * does not exist any more: production replaced it with `clips` and the
   * standing rule is "no assignment, no clips surface of any kind".
   *
   * The list is still EXACT: what this test guards is that hashtags never gets
   * a screen of its own, and that nothing else has quietly appeared either.
   */
  it("the whole Plan flow is five screens, and hashtags is not one of them", async () => {
    const user = userEvent.setup();
    renderComposer(TWO);
    await choosePath(user, "Plan");
    const seen: string[] = [];
    await user.click(screen.getByRole("radio", { name: /Glow Skincare/ }));
    for (let i = 0; i < 4; i++) {
      seen.push(stepHeading()!);
      // The platforms step's one account is pre-selected on arrival
      // (opt-out default, 2026-08-10) — Continue is enabled without a click.
      await user.click(continueButton());
    }
    seen.push(stepHeading()!);
    expect(seen).toEqual([
      "Which UGC deal is this for?",
      "Start from a reference",
      "Choose a caption and hashtags",
      "Where should it post?",
      "When should it go out?",
    ]);
    expect(seen).not.toContain("Add hashtags");
    // The rail agrees with the walk on every branch.
    expect(screen.getByText("5/5")).toBeTruthy();
  });

  it("the Post path did NOT gain the assets step — it already has the video", async () => {
    // Scope check, not a style check. Ingredients brief an edit that has not
    // happened; the Post path's `video` step IS the finished cut. Walking the
    // whole Post flow and never seeing that heading is what proves it.
    const user = userEvent.setup();
    renderComposer(TWO);
    await choosePath(user, "Post");
    await user.click(screen.getByRole("radio", { name: /Glow Skincare/ }));
    const seen: string[] = [];
    for (let i = 0; i < 5; i++) {
      seen.push(stepHeading()!);
      if (stepHeading() === "Add your video") break;
      await user.click(continueButton());
    }
    expect(seen).not.toContain("Hand the editor your material");
    // The uploader is where the assets step would have been.
    expect(seen).toContain("Add your video");
  });
});

describe("the platforms step keeps the accounts and loses the campaign control", () => {
  it("lists the chosen campaign's accounts and offers no campaign picker", async () => {
    const user = userEvent.setup();
    renderComposer(TWO);
    await choosePath(user, "Plan");
    await user.click(screen.getByRole("radio", { name: /Glow Skincare/ }));
    await advanceTo(user, "Where should it post?");

    expect(stepHeading()).toBe("Where should it post?");
    expect(screen.getByRole("button", { name: /@sunnyhaul/ })).toBeTruthy();
    // The control that used to live here.
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "UGC Deal" })).toBeNull();
    expect(screen.queryByLabelText("UGC Deal")).toBeNull();
  });

  it("scopes the account list to the campaign picked in step ①", async () => {
    const user = userEvent.setup();
    renderComposer(TWO);
    await choosePath(user, "Plan");
    await user.click(screen.getByRole("radio", { name: /Northbound Coffee/ }));
    await user.click(continueButton()); // → reference
    await user.click(continueButton()); // → caption
    await user.click(continueButton()); // → platforms

    expect(screen.getByRole("button", { name: /@north\.bound/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /@sunnyhaul/ })).toBeNull();
  });
});

describe("campaign default hashtags still seed, and still never overwrite typing", () => {
  async function toCaptionStep(
    user: ReturnType<typeof userEvent.setup>,
    campaignName: RegExp,
  ) {
    await choosePath(user, "Plan");
    await user.click(screen.getByRole("radio", { name: campaignName }));
    await advanceTo(user, "Choose a caption and hashtags");
  }

  it("seeds from the campaign chosen in step ①", async () => {
    const user = userEvent.setup();
    renderComposer(TWO);
    await toCaptionStep(user, /Glow Skincare/);
    expect(
      (screen.getByLabelText("Hashtags") as HTMLInputElement).value,
    ).toBe("#glowskincare #grwm");
  });

  it("NEVER overwrites hashtags the user typed, even when the campaign changes", async () => {
    const user = userEvent.setup();
    renderComposer(TWO);
    await toCaptionStep(user, /Glow Skincare/);

    const box = screen.getByLabelText("Hashtags") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "#mine #only" } });

    // Back to step ① and switch campaigns — the seeding effect re-runs.
    await backTo(user, "Which UGC deal is this for?");
    await user.click(screen.getByRole("radio", { name: /Northbound Coffee/ }));
    await user.click(continueButton()); // → reference
    await user.click(continueButton()); // → caption

    expect(
      (screen.getByLabelText("Hashtags") as HTMLInputElement).value,
    ).toBe("#mine #only");
  });

  it("seeds the NEXT post of the session too, after a successful schedule", async () => {
    // `campaignId` deliberately survives the reset, so the seeding effect
    // cannot re-fire (its only dep is the campaign, which did not change).
    // Blanking the box on reset is what used to make post #2 publish with no
    // hashtags at all.
    const user = userEvent.setup();
    renderComposer(TWO);
    await choosePath(user, "Plan");
    await user.click(screen.getByRole("radio", { name: /Glow Skincare/ }));
    await advanceTo(user, "Where should it post?");
    // Already selected on arrival — no click needed.
    await advanceTo(user, "When should it go out?");
    await user.click(screen.getByRole("button", { name: "Schedule it" }));

    // Back at the fork — one full pass done.
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "What are you making?" }),
      ).toBeTruthy(),
    );

    await choosePath(user, "Plan"); // campaign is remembered
    await advanceTo(user, "Choose a caption and hashtags");
    expect(
      (screen.getByLabelText("Hashtags") as HTMLInputElement).value,
    ).toBe("#glowskincare #grwm");
  });

  it("re-seeds an UNTOUCHED box when the campaign changes — including down to empty", async () => {
    const user = userEvent.setup();
    renderComposer(TWO);
    await toCaptionStep(user, /Glow Skincare/);
    expect(
      (screen.getByLabelText("Hashtags") as HTMLInputElement).value,
    ).toBe("#glowskincare #grwm");

    await user.click(screen.getByRole("button", { name: /Back/ })); // → reference
    await user.click(screen.getByRole("button", { name: /Back/ })); // → campaign
    // Northbound has no defaults — leaving Glow's tags behind would silently
    // publish the wrong campaign's hashtags.
    await user.click(screen.getByRole("radio", { name: /Northbound Coffee/ }));
    await user.click(continueButton()); // → reference
    await user.click(continueButton()); // → caption

    expect((screen.getByLabelText("Hashtags") as HTMLInputElement).value).toBe("");
  });
});

describe("the draft row is minted with a campaign now that one is always chosen first", () => {
  it.each(["BOOSTED", "NORMAL"] as const)("shows batch covers only on Normal (%s)", async fulfilment => {
    const user = userEvent.setup();
    renderComposer([{ ...GLOW, fulfilment }]);
    await user.click(screen.getByRole("button", { name: /^Post/ }));
    await user.click(screen.getByRole("button", { name: /^Many at once/ }));
    await user.click(continueButton());
    await user.click(continueButton());
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(["x"], "batch-cover.webm", { type: "video/webm" })] },
    });
    await waitFor(() => expect(uploadVideoFile).toHaveBeenCalled());
    await user.click(continueButton());
    expect(stepHeading()).toBe("Choose a caption and hashtags");
    if (fulfilment === "NORMAL") expect(await screen.findByTestId("video-cover-picker")).toBeInTheDocument();
    else expect(screen.queryByTestId("video-cover-picker")).not.toBeInTheDocument();
  });

  it.each(["BOOSTED", "NORMAL"] as const)("shows a finished video's cover only on Normal (%s)", async fulfilment => {
    const user = userEvent.setup();
    renderComposer([{ ...GLOW, fulfilment }]);
    await choosePath(user, "Post");
    await user.click(continueButton()); // reference -> video
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(["x"], "cover.webm", { type: "video/webm" })] },
    });
    await screen.findByText("cover.webm");
    await waitFor(() => expect(uploadVideoFile).toHaveBeenCalled());
    if (fulfilment === "NORMAL") expect(await screen.findByTestId("video-cover-picker")).toBeInTheDocument();
    else expect(screen.queryByTestId("video-cover-picker")).not.toBeInTheDocument();
  });

  it("POSTs /api/posts/draft carrying the campaignId", async () => {
    const user = userEvent.setup();
    renderComposer(TWO);
    await choosePath(user, "Post");
    await user.click(screen.getByRole("radio", { name: /Glow Skincare/ }));
    await user.click(continueButton()); // → reference
    await user.click(continueButton()); // → video

    const input = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    const file = new File(["x"], "grwm.webm", { type: "video/webm" });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => {
      const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } })
        .mock.calls;
      const draft = calls.find((c) => String(c[0]).includes("/api/posts/draft"));
      expect(draft).toBeTruthy();
      expect(String((draft![1] as RequestInit).body)).toContain("camp-glow");
    });
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛳ EACH CAMPAIGN ROW CARRIES ITS OWN IDENTITY.
 *
 * Owner, 2026-08-23, on the "Which UGC deal is this for?" step: *"this is kinda
 * bland, show the camapign lgoo and the color somewhere on each component"*.
 * The campaign already had both in the data and the row rendered neither.
 */
describe("the campaign step shows each campaign's colour and logo", () => {
  const WITH_IDENTITY: ComposerCampaign[] = [
    {
      id: "camp-a",
      name: "Glow Skincare",
      color: "#ff5a5f",
      logoUrl: "https://example.test/glow.png",
      defaultHashtags: "#glow",
      connectedAccounts: [],
    },
    {
      id: "camp-b",
      name: "Northbound Coffee",
      // ⚠️ NEAR-WHITE ON PURPOSE. Rendered raw it vanishes into the light card,
      // which is the exact defect `campaignEdgeColors` was written to fix.
      color: "#fffdfa",
      logoUrl: null,
      defaultHashtags: null,
      connectedAccounts: [],
    },
  ];

  async function toCampaignStep(user: ReturnType<typeof userEvent.setup>) {
    renderComposer(WITH_IDENTITY);
    await choosePath(user, "Plan");
    expect(stepHeading()).toBe("Which UGC deal is this for?");
  }

  it("renders the campaign's logo when it has one", async () => {
    const user = userEvent.setup();
    await toCampaignStep(user);
    const row = screen.getByRole("radio", { name: /Glow Skincare/ });
    const img = row.querySelector("img");
    expect(img?.getAttribute("src")).toBe("https://example.test/glow.png");
  });

  /** No logo is a real state, not a failure: the tile keeps the campaign's own
   *  colour and shows its initial. */
  it("falls back to the initial, never to a broken image", async () => {
    const user = userEvent.setup();
    await toCampaignStep(user);
    const row = screen.getByRole("radio", { name: /Northbound Coffee/ });
    expect(row.querySelector("img")).toBeNull();
    expect(row.textContent).toContain("N");
  });

  /**
   * ⛳ THROUGH THE CLAMP, NEVER RAW. `campaignEdgeColors` moves a colour that
   * cannot clear 3:1 against the card surface; reading `campaign.color`
   * directly would put a near-white campaign's edge back into the light card
   * where nobody can see it. There is a guard test on the helper itself; this
   * one pins that this surface actually calls it.
   */
  it("paints the colour through the contrast clamp, per theme", async () => {
    const user = userEvent.setup();
    await toCampaignStep(user);

    const clamped = campaignEdgeColors("#fffdfa");
    const row = screen.getByRole("radio", { name: /Northbound Coffee/ });
    expect(row.style.getPropertyValue("--campaign-edge")).toBe(clamped.light);
    expect(row.style.getPropertyValue("--campaign-edge-dark")).toBe(clamped.dark);
    // The stored value is NOT what is painted — that is the whole point.
    expect(row.style.getPropertyValue("--campaign-edge")).not.toBe("#fffdfa");

    // A colour that already clears the floor is passed through untouched.
    const strong = campaignEdgeColors("#ff5a5f");
    expect(
      screen
        .getByRole("radio", { name: /Glow Skincare/ })
        .style.getPropertyValue("--campaign-edge"),
    ).toBe(strong.light);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛳ THE CAPTION IS THE HASHTAG FIELD'S SIBLING.
 *
 * Owner, 2026-08-23: *"caption field should be like the hashtag one it should
 * be smaller"*. It was `rows={6}`, so a one-line caption reserved six lines and
 * the two fields did not read as a pair.
 */
describe("the caption field starts small and grows", () => {
  it("starts at one row, like the hashtag input, and is capped rather than endless", async () => {
    const user = userEvent.setup();
    renderComposer([GLOW]);
    await choosePath(user, "Plan");
    // Walk to the caption step by its heading rather than a fixed number of
    // clicks: the flow's LENGTH is data-dependent and nothing may assume it.
    while (stepHeading() !== "Choose a caption and hashtags") {
      await user.click(continueButton());
    }

    const box = screen.getByLabelText("Caption") as HTMLTextAreaElement;
    expect(box.rows).toBe(1);
    // It grows with the text rather than reserving the space up front, so the
    // handle that let a creator drag it is gone.
    expect(box.className).toContain("resize-none");
    expect(box.className).toContain("max-h-52");
    // The two fields share their shape.
    const tags = screen.getByLabelText("Hashtags") as HTMLInputElement;
    for (const cls of ["rounded-xl", "px-4", "py-3", "text-sm"]) {
      expect(box.className).toContain(cls);
      expect(tags.className).toContain(cls);
    }
  });
});

/**
 * ⛳ "IT SHOULD SAVE ON THERE IF THEY EXIT" (owner, 2026-08-31).
 *
 * Verbatim: *"As soon as a person enters the planning stage, once they change
 * anything, including the post name, caption, whatever, it should be added to
 * the post planner. It should save on there if they exit"*.
 *
 * ═══ WHAT WAS BROKEN, AND WHY NO FILTER COULD HAVE FIXED IT ════════════════
 * `caption` and `hashtags` were component state and the ONLY request that
 * carried them was `handleFinish`'s PATCH, on the last screen. Close the
 * composer on the caption step and the text was gone from the browser without
 * ever having reached the server — so the lazily minted row was still
 * `description: ""`, no video, no targets, NOT_STARTED, i.e. an empty daily
 * shell the planner's row X could dismiss and `GET /api/posts` then hid for
 * good. There was nothing on the row for a predicate to recognise.
 *
 * The autosaver (`usePlannerServerDraft`, 500ms, diff-minimal) flushes on
 * unmount, so unmounting IS the exit these cases drive.
 *
 * ⚠️ THE SECOND CASE IS AS LOAD-BEARING AS THE FIRST. Opening the composer and
 * closing it writes NOTHING. Minting on anything the app filled in for the
 * creator — today's date, the auto-selected campaign, the opt-out account
 * selection, the campaign's seeded hashtags — would litter every planner with
 * empty rows forever, which is the exact reverse of this fix.
 */
describe("what the creator types survives closing the composer", () => {
  interface Call {
    readonly url: string;
    readonly method: string;
    readonly body: Record<string, unknown> | null;
  }

  function recordFetch(): Call[] {
    const calls: Call[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({
          url: String(url),
          method: init?.method ?? "GET",
          body:
            typeof init?.body === "string"
              ? (JSON.parse(init.body) as Record<string, unknown>)
              : null,
        });
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: "draft-1" }),
          text: async () => JSON.stringify({ id: "draft-1" }),
        };
      }),
    );
    return calls;
  }

  /** Walk the Plan path to the one screen that owns the caption. */
  async function toCaptionStep(user: ReturnType<typeof userEvent.setup>) {
    await choosePath(user, "Plan");
    while (stepHeading() !== "Choose a caption and hashtags") {
      await user.click(continueButton());
    }
  }

  it("mints the row and PATCHes the caption, without finishing the flow", async () => {
    const user = userEvent.setup();
    const calls = recordFetch();
    const view = renderComposer([GLOW]);

    await toCaptionStep(user);
    await user.type(screen.getByLabelText("Caption"), "serum routine take 3");

    // The row exists the moment there is something a human typed on it.
    await waitFor(() =>
      expect(
        calls.some((c) => c.url.includes("/api/posts/draft") && c.method === "POST"),
      ).toBe(true),
    );

    // Exit. `dispose()` flushes the pending debounce, which is the whole point.
    view.unmount();

    await waitFor(() => {
      const patch = calls.find(
        (c) => c.method === "PATCH" && c.url.includes("/api/posts/draft-1"),
      );
      expect(patch?.body?.description).toBe("serum routine take 3");
    });
  });

  it("saves typed hashtags too, and never the campaign's seeded default", async () => {
    const user = userEvent.setup();
    const calls = recordFetch();
    const view = renderComposer([GLOW]);

    await toCaptionStep(user);
    // GLOW seeds "#glowskincare #grwm" into the box. Untouched, that is the
    // app's value and must not be written anywhere.
    expect((screen.getByLabelText("Hashtags") as HTMLInputElement).value).toBe(
      "#glowskincare #grwm",
    );
    expect(calls.some((c) => c.method !== "GET")).toBe(false);

    await user.type(screen.getByLabelText("Hashtags"), " #serum");
    view.unmount();

    await waitFor(() => {
      const patch = calls.find(
        (c) => c.method === "PATCH" && c.url.includes("/api/posts/draft-1"),
      );
      expect(patch?.body?.hashtags).toBe("#glowskincare #grwm #serum");
    });
  });

  it("⚠️ opening the composer and closing it writes NOTHING", async () => {
    const user = userEvent.setup();
    const calls = recordFetch();
    const view = renderComposer([GLOW]);

    // Every default this screen carries is one the app wrote: the schedule
    // time, the pre-ticked accounts, the auto-selected single campaign and the
    // seeded hashtags. Walking past all of them is not a change.
    await toCaptionStep(user);
    view.unmount();

    await waitFor(() => expect(calls.some((c) => c.method !== "GET")).toBe(false));
  });
});

/**
 * ⛔ 2026-08-31 — THE CONTINUE REFUSAL IS OFF SCREEN, NOT GONE.
 * Owner screenshotted "Upload a video to continue." captioned *"remove this
 * subtext"*, and the whole family of six went with it (lib/planner/
 * composer-steps.ts `blockedReason`). The sentence is still in the DOM as
 * `sr-only`, wired to Continue with `aria-describedby` plus `title` — the
 * original objection (a greyed control with only a tooltip is dead on touch
 * and unread by a screen reader) is still true.
 *
 * Asserted, not merely un-asserted: the words must be PRESENT, HIDDEN, and
 * REFERENCED by the disabled button. That fails both ways — if the visible
 * line comes back, and if someone "cleans up" the hidden span.
 */
function expectRefusalAnnouncedNotShown(button: HTMLElement, text: string) {
  const node = screen.getByTestId("composer-blocked-reason");
  expect(node.textContent).toBe(text);
  expect(node.className).toContain("sr-only");
  expect(button.getAttribute("aria-describedby")).toBe(node.id);
  expect(button.getAttribute("title")).toBe(text);
}
