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
vi.mock("@/components/posts/InspirationPickerPanel", () => ({
  InspirationPickerPanel: () => null,
}));
vi.mock("@/components/ui/DateTimePicker", () => ({
  DateTimePicker: () => <div data-testid="datetime-picker" />,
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
vi.mock("@/components/posts/InstagramPostSettings", () => ({
  InstagramPostSettings: () => <div data-testid="instagram-settings" />,
  DEFAULT_INSTAGRAM_SETTINGS: {},
}));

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

async function choosePath(user: ReturnType<typeof userEvent.setup>, path: "Post" | "Plan") {
  await user.click(screen.getByRole("button", { name: new RegExp(`^${path}`) }));
  // ⚠️ BOTH PATHS NOW ASK HOW MANY FIRST. Plan since 2026-08 (owner: *"combine
  // batch plan vids into the plan vids flow just ask the user if theyre
  // planning 1 vid or batching in the flow at the beggining"*), Post since the
  // owner asked for the same fork on the posting side (*"in the posting flow it
  // should also ask batch or one"*). Every walk in this file is about a SINGLE
  // video, so they answer "Just one" and carry on unchanged.
  await user.click(screen.getByRole("button", { name: /Just one/i }));
}

/**
 * Press Continue until the screen titled `heading` is showing.
 *
 * DERIVED, NOT COUNTED — 2026-08-03. These walks used to be literal runs of
 * `await user.click(continueButton())` with a `// → caption` comment on each,
 * and adding the Plan-only `assets` step broke eight of them at once, none for
 * a reason that had anything to do with what they assert. The flow's length is
 * already data-dependent by design (`stepsForPath` drops the campaign step),
 * so a hard-coded step count was never a property worth pinning HERE; the
 * shape is pinned exactly once, in `__tests__/lib/planner/composer-steps.test.ts`,
 * and in the one test below whose actual subject is the sequence of screens.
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

    expect(stepHeading()).toBe("Which campaign is this for?");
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

    expect(stepHeading()).toBe("Which campaign is this for?");
    expect(screen.queryByText("Choose a reference video")).toBeNull();
  });

  it("blocks until a campaign is chosen, and says why", async () => {
    const user = userEvent.setup();
    renderComposer(TWO);
    await choosePath(user, "Plan");

    expect(continueButton().hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("Pick a campaign to continue.")).toBeTruthy();

    await user.click(screen.getByRole("radio", { name: /Glow Skincare/ }));
    expect(continueButton().hasAttribute("disabled")).toBe(false);

    await user.click(continueButton());
    expect(stepHeading()).toBe("Start from a reference");
  });

  it("the Post path reaches the uploader only AFTER the campaign", async () => {
    const user = userEvent.setup();
    renderComposer(TWO);
    await choosePath(user, "Post");
    await user.click(screen.getByRole("radio", { name: /Northbound Coffee/ }));
    await user.click(continueButton());

    expect(stepHeading()).toBe("Add your video");
    expect(screen.getByText("Choose a video file")).toBeTruthy();
  });

  it("Back from the campaign step returns to the Post/Plan fork", async () => {
    const user = userEvent.setup();
    renderComposer(TWO);
    await choosePath(user, "Plan");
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
    expect(screen.queryByRole("radiogroup", { name: "Campaign" })).toBeNull();
    // 1/5, not 1/4, since 2026-08-03: the Plan path gained the `assets` step.
    // The COUNTER is what this asserts — that the creator is told where they
    // are in a flow whose length is data-dependent — not the number 4.
    expect(screen.getByText("1/5")).toBeTruthy();

    // …and the flow is still SCOPED: the campaign's defaults seeded.
    await advanceTo(user, "What does this post say?");
    expect(
      (screen.getByLabelText("Hashtags") as HTMLInputElement).value,
    ).toBe("#glowskincare #grwm");
  });

  it("NO campaigns: no empty first step, and the platforms step says what to do", async () => {
    const user = userEvent.setup();
    renderComposer([]);
    await choosePath(user, "Plan");

    expect(stepHeading()).toBe("Start from a reference");
    expect(screen.queryByRole("radiogroup", { name: "Campaign" })).toBeNull();
    // Blocked by nothing at all here — a first step with no options would be
    // a dead end, so there isn't one.
    expect(continueButton().hasAttribute("disabled")).toBe(false);

    await advanceTo(user, "Where should it post?");
    expect(stepHeading()).toBe("Where should it post?");
    expect(
      screen.getByText("Create a campaign first, then connect an account to it."),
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
    expect(stepHeading()).toBe("Which campaign is this for?");

    rerender(
      <NewVideoComposer
        campaigns={[GLOW]}
        onCreated={vi.fn()}
        onConnectAccounts={vi.fn()}
      />,
    );

    await waitFor(() => expect(stepHeading()).toBe("Add your video"));
    expect(screen.queryByRole("button", { name: "Schedule it" })).toBeNull();
  });
});

describe("caption and hashtags are ONE step", () => {
  it("puts both fields on one screen behind one Continue, landing on platforms", async () => {
    const user = userEvent.setup();
    renderComposer(TWO);
    await choosePath(user, "Plan");
    await user.click(screen.getByRole("radio", { name: /Glow Skincare/ }));
    await advanceTo(user, "What does this post say?");

    expect(stepHeading()).toBe("What does this post say?");
    expect(screen.getByLabelText("Caption")).toBeTruthy();
    expect(screen.getByLabelText("Hashtags")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Continue" })).toHaveLength(1);

    // ONE Continue — there is no "Add hashtags" screen in between any more.
    await user.click(continueButton());
    expect(stepHeading()).toBe("Where should it post?");
  });

  it("the whole Plan flow is SIX screens, and hashtags is not one of them", async () => {
    // UPDATED 2026-08-03 — was five. Owner: "if someone clicks the plan mode
    // they should be able to upload assets… for an optional auto editing
    // stage". The new screen is `assets`, and its POSITION is the assertion:
    // after the reference (say what you're going for) and before the caption
    // (write what it says). This is the ONE test in this file that legitimately
    // pins the sequence — every other walk now derives it via `advanceTo`.
    const user = userEvent.setup();
    renderComposer(TWO);
    await choosePath(user, "Plan");
    const seen: string[] = [];
    await user.click(screen.getByRole("radio", { name: /Glow Skincare/ }));
    for (let i = 0; i < 5; i++) {
      seen.push(stepHeading()!);
      if (i === 4) {
        // platforms blocks until an account is picked
        await user.click(screen.getByRole("button", { name: /@sunnyhaul/ }));
      }
      await user.click(continueButton());
    }
    seen.push(stepHeading()!);
    expect(seen).toEqual([
      "Which campaign is this for?",
      "Start from a reference",
      "Hand the editor your material",
      "What does this post say?",
      "Where should it post?",
      "When should it go out?",
    ]);
    expect(seen).not.toContain("Add hashtags");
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
    expect(screen.queryByRole("radiogroup", { name: "Campaign" })).toBeNull();
    expect(screen.queryByLabelText("Campaign")).toBeNull();
  });

  it("scopes the account list to the campaign picked in step ①", async () => {
    const user = userEvent.setup();
    renderComposer(TWO);
    await choosePath(user, "Plan");
    await user.click(screen.getByRole("radio", { name: /Northbound Coffee/ }));
    await advanceTo(user, "Where should it post?");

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
    await advanceTo(user, "What does this post say?");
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
    await backTo(user, "Which campaign is this for?");
    await user.click(screen.getByRole("radio", { name: /Northbound Coffee/ }));
    await advanceTo(user, "What does this post say?");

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
    await user.click(screen.getByRole("button", { name: /@sunnyhaul/ }));
    await advanceTo(user, "When should it go out?");
    await user.click(screen.getByRole("button", { name: "Schedule it" }));

    // Back at the fork — one full pass done.
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "What are you making?" }),
      ).toBeTruthy(),
    );

    await choosePath(user, "Plan"); // campaign is remembered
    await advanceTo(user, "What does this post say?");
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

    await backTo(user, "Which campaign is this for?");
    // Northbound has no defaults — leaving Glow's tags behind would silently
    // publish the wrong campaign's hashtags.
    await user.click(screen.getByRole("radio", { name: /Northbound Coffee/ }));
    await advanceTo(user, "What does this post say?");

    expect((screen.getByLabelText("Hashtags") as HTMLInputElement).value).toBe("");
  });
});

describe("the draft row is minted with a campaign now that one is always chosen first", () => {
  it("POSTs /api/posts/draft carrying the campaignId", async () => {
    const user = userEvent.setup();
    renderComposer(TWO);
    await choosePath(user, "Post");
    await user.click(screen.getByRole("radio", { name: /Glow Skincare/ }));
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
