// @vitest-environment jsdom
/**
 * The composer's per-platform settings gate lives on the step that OWNS the
 * control it names.
 *
 * Owner, 2026-08-09, with a screenshot of two stacked identical error toasts:
 * *"for planning flow im getting this bug ... on the slideout this isnt a
 * problem"* —
 *
 *   "TikTok @writingwitheason: pick who can view this post under Advanced
 *    settings."
 *
 * `<TikTokPostSettings>` renders inside the Advanced-settings disclosure on
 * the PLATFORMS step. The check that produced that sentence ran in
 * `handleFinish`, which only fires on the SCHEDULE step — the last one. It
 * called `setAdvancedOpen(true)` on a disclosure the user had already walked
 * past, so the instruction was unfollowable and pressing the button again
 * simply queued the same sentence a second time. `PlannerSlideout` is a
 * single form, so the identical check is correct there; this composer's step
 * machine is what moved the control away from its validation.
 *
 * What this file pins:
 *   1. an incomplete TikTok account blocks LEAVING the platforms step, with
 *      the picker on screen;
 *   2. the schedule step cannot be reached while it is incomplete, and
 *      nothing is submitted;
 *   3. YouTube — the other platform with a required field — is gated the same
 *      way instead of failing late as a generic server 400;
 *   4. the late guard in `handleFinish` still exists but now sends the user
 *      BACK to platforms rather than stranding them;
 *   5. a repeated press does not stack a second identical toast — and the
 *      suppression is not a permanent mute.
 *
 * Nothing here defaults a TikTok privacy level. TikTok's content-sharing
 * guidelines require an explicit choice and the reviewer checks it against
 * the literal CSG text; making the error go away by inventing a value would
 * be lying to their API.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const hoisted = vi.hoisted(() => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  },
  /** null = use the real validator. Set to force the late-guard path. */
  tiktokValidOverride: null as boolean | null,
}));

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

// The actions object must keep a stable identity — the real provider
// guarantees it, and the composer lists it in dependency arrays.
vi.mock("@/lib/toast-context", () => ({ useToast: () => hoisted.toast }));

vi.mock("@/components/posts/InspirationPickerPanel", () => ({
  InspirationPickerPanel: () => null,
}));

// A writable stand-in for the date control, so a PAST time can be typed.
vi.mock("@/components/ui/DateTimePicker", () => ({
  DateTimePicker: ({
    value,
    onChange,
  }: {
    value: string;
    onChange: (v: string) => void;
  }) => (
    <input
      aria-label="Schedule"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));

// Only the COMPONENT is stubbed. `isTikTokSettingsValid` and
// `DEFAULT_TIKTOK_SETTINGS` stay real — the gate has to be exercised against
// the rules it actually ships with, not against a `() => true`.
vi.mock("@/components/posts/TikTokPostSettings", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/posts/TikTokPostSettings")>();
  return {
    ...actual,
    isTikTokSettingsValid: (s: import("@/components/posts/TikTokPostSettings").TikTokSettings) =>
      hoisted.tiktokValidOverride === null
        ? actual.isTikTokSettingsValid(s)
        : hoisted.tiktokValidOverride,
    TikTokPostSettings: ({
      username,
      onChange,
    }: {
      username: string;
      onChange: (
        next: import("@/components/posts/TikTokPostSettings").TikTokSettings,
      ) => void;
    }) => (
      <div data-testid="tiktok-settings">
        <span>TikTok settings for @{username}</span>
        {/* creator_info answered and Public is offered — the zero-click case. */}
        <button
          type="button"
          onClick={() =>
            onChange({
              ...actual.DEFAULT_TIKTOK_SETTINGS,
              privacyLevelOptions: ["PUBLIC_TO_EVERYONE"],
            })
          }
        >
          options loaded
        </button>
        {/* A restricted account: Public is NOT offered, so the component's
            clamp wipes the pre-filled value and the user MUST choose. This is
            the state that produced the owner's toast. */}
        <button
          type="button"
          onClick={() =>
            onChange({
              ...actual.DEFAULT_TIKTOK_SETTINGS,
              privacyLevel: "",
              privacyLevelOptions: ["MUTUAL_FOLLOW_FRIENDS"],
            })
          }
        >
          options loaded, privacy cleared
        </button>
        <button
          type="button"
          onClick={() =>
            onChange({
              ...actual.DEFAULT_TIKTOK_SETTINGS,
              privacyLevel: "MUTUAL_FOLLOW_FRIENDS",
              privacyLevelOptions: ["MUTUAL_FOLLOW_FRIENDS"],
            })
          }
        >
          pick friends
        </button>
      </div>
    ),
  };
});

// Same treatment: the real `isYouTubeSettingsValid` + defaults, stub UI.
vi.mock("@/components/posts/YouTubePostSettings", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/posts/YouTubePostSettings")>();
  return {
    ...actual,
    YouTubePostSettings: ({ username }: { username: string }) => (
      <div data-testid="youtube-settings">YouTube settings for @{username}</div>
    ),
  };
});

vi.mock("@/components/posts/InstagramPostSettings", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/posts/InstagramPostSettings")>();
  return {
    ...actual,
    InstagramPostSettings: () => <div data-testid="instagram-settings" />,
  };
});

import {
  NewVideoComposer,
  type ComposerCampaign,
} from "@/components/posts/composer/NewVideoComposer";

const TIKTOK_ONLY: ComposerCampaign = {
  id: "camp-1",
  name: "Glow Skincare",
  defaultHashtags: null,
  connectedAccounts: [
    {
      id: "acc-tiktok",
      platform: "TIKTOK",
      username: "writingwitheason",
      tokenExpiresAt: null,
    },
  ],
};

const WITH_YOUTUBE: ComposerCampaign = {
  ...TIKTOK_ONLY,
  connectedAccounts: [
    ...TIKTOK_ONLY.connectedAccounts,
    {
      id: "acc-yt",
      platform: "YOUTUBE",
      username: "easonshorts",
      tokenExpiresAt: null,
    },
  ],
};

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  hoisted.tiktokValidOverride = null;
  fetchMock = vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ id: "draft-1" }),
    text: async () => JSON.stringify({ id: "draft-1" }),
  }));
  vi.stubGlobal("fetch", fetchMock);
});

function renderComposer(campaign: ComposerCampaign) {
  return render(
    <NewVideoComposer
      campaigns={[campaign]}
      onCreated={vi.fn()}
      onConnectAccounts={vi.fn()}
    />,
  );
}

const heading = () =>
  screen.getByRole("heading", { level: 2 }).textContent?.trim();
const advanceButton = () =>
  screen.getByRole("button", { name: /Continue|Schedule it/ });

/**
 * Walk forward to the step whose <h2> reads `title`, pressing Continue.
 *
 * ⚠️ DELIBERATELY NOT A FIXED NUMBER OF CLICKS. The Plan flow's length is
 * data-dependent by design — `stepsForPath` adds and drops steps — and its own
 * docblock says callers must never hard-code the length. A fixed click count
 * here made every case in this file fail on the WALK, one step short of the
 * platform gate they exist to pin.
 *
 * Stops early if Continue is disabled, so a step that legitimately BLOCKS still
 * fails the assertion below rather than silently spinning — the blocked-step
 * cases in this file depend on that.
 */
async function advanceTo(
  user: ReturnType<typeof userEvent.setup>,
  title: string,
) {
  for (let i = 0; i < 8 && heading() !== title; i++) {
    const btn = advanceButton();
    if (btn.hasAttribute("disabled")) break;
    await user.click(btn);
  }
  expect(heading()).toBe(title);
}

/**
 * Plan path, single deal: reference → caption → platforms.
 *
 * ⚠️ ONE STEP LONGER SINCE 2026-08-23. The Plan path gained an optional
 * finished-video step (owner: *"have two separate steps … Both of them should
 * be there though and both of them should be optional"*). It never blocks, so
 * the walk just passes through it.
 */
async function toPlatforms(
  user: ReturnType<typeof userEvent.setup>,
  campaign: ComposerCampaign,
) {
  renderComposer(campaign);
  await user.click(screen.getByRole("button", { name: /^Plan/ }));
  // The count screen: this walk is the SINGLE flow.
  await user.click(screen.getByRole("button", { name: /^Just one/ }));
  await user.click(advanceButton()); // reference → caption
  await user.click(advanceButton()); // caption → platforms
  expect(heading()).toBe("Where should it post?");
}

const patchCalls = () =>
  fetchMock.mock.calls.filter(
    (c) => (c[1] as RequestInit | undefined)?.method === "PATCH",
  );

describe("an incomplete TikTok account blocks the step that HAS the picker", () => {
  it("keeps the user on platforms, with the privacy picker on screen", async () => {
    const user = userEvent.setup();
    await toPlatforms(user, TIKTOK_ONLY);

    // The account is already selected on arrival (opt-out default, 2026-08-10)
    // — no click needed to pick it.
    await user.click(screen.getByRole("button", { name: "options loaded, privacy cleared" }));

    // The exact sentence from the owner's screenshot — but now it is rendered
    // on the step whose Advanced-settings disclosure holds the control, and
    // the control is visible while it is being read.
    expect(
      screen.getByText(
        "TikTok @writingwitheason: pick who can view this post under Advanced settings.",
      ),
    ).toBeTruthy();
    expect(screen.getByTestId("tiktok-settings")).toBeTruthy();
    expect(advanceButton().hasAttribute("disabled")).toBe(true);

    // …and pressing it changes nothing: no step change, no submit.
    await user.click(advanceButton());
    expect(heading()).toBe("Where should it post?");
    expect(patchCalls()).toHaveLength(0);
  });

  it("Advanced settings is ALREADY open on arrival — the account starts selected", async () => {
    // `TikTokPostSettings` is what fetches creator_info. The account is
    // pre-selected the moment its campaign is chosen (opt-out default,
    // 2026-08-10), well before the platforms step ever renders, so by the
    // time the step is on screen its settings are already known-incomplete
    // and the disclosure that blocks Continue is already open — there is no
    // "closed, then a click opens it" state left to exercise. A closed
    // disclosure here would block the step on a privacy list that no mounted
    // component was ever going to ask for.
    const user = userEvent.setup();
    await toPlatforms(user, TIKTOK_ONLY);
    expect(screen.getByTestId("tiktok-settings")).toBeTruthy();
  });

  it("blocks on capabilities that have not arrived, and says so honestly", async () => {
    // The account is pre-selected: privacyLevel is pre-filled Public but
    // creator_info has not answered, so there is nothing to validate it
    // against. "Pick a privacy level" would be a lie — the list is empty.
    const user = userEvent.setup();
    await toPlatforms(user, TIKTOK_ONLY);

    expect(advanceButton().hasAttribute("disabled")).toBe(true);
    expect(
      screen.getByText(/still loading this account's TikTok options/),
    ).toBeTruthy();
  });

  it("lets the user through the moment the settings are complete", async () => {
    const user = userEvent.setup();
    await toPlatforms(user, TIKTOK_ONLY);
    await user.click(screen.getByRole("button", { name: "options loaded, privacy cleared" }));
    expect(advanceButton().hasAttribute("disabled")).toBe(true);

    await user.click(screen.getByRole("button", { name: "pick friends" }));
    expect(advanceButton().hasAttribute("disabled")).toBe(false);

    await user.click(advanceButton());
    expect(heading()).toBe("When should it go out?");
  });

  it("never invents a privacy level to unblock itself", async () => {
    // The fix is a gate, not a default. TikTok requires an explicit choice
    // (CSG Point 2b), so an unpicked account must stay blocked rather than
    // quietly publish as Public.
    const user = userEvent.setup();
    await toPlatforms(user, TIKTOK_ONLY);
    await user.click(screen.getByRole("button", { name: "options loaded, privacy cleared" }));

    await user.click(advanceButton());
    await user.click(advanceButton());
    expect(heading()).toBe("Where should it post?");
    expect(patchCalls()).toHaveLength(0);
  });

  it("⛳ deselecting the only account still blocks continuing, with the existing message", async () => {
    // The opt-out default pre-selects every eligible account, but deselecting
    // back down to zero must still be possible and must still block — this is
    // the pre-existing "at least one account" guard, exercised from the new
    // starting point instead of from an empty one. Settings are made valid
    // FIRST so the block below is unambiguously the zero-accounts guard, not
    // the (separately pinned) settings-incomplete one.
    const user = userEvent.setup();
    await toPlatforms(user, TIKTOK_ONLY);
    await user.click(screen.getByRole("button", { name: "options loaded" }));
    expect(advanceButton().hasAttribute("disabled")).toBe(false);

    await user.click(screen.getByRole("button", { name: /@writingwitheason/ }));

    expect(advanceButton().hasAttribute("disabled")).toBe(true);
    expectRefusalAnnouncedNotShown(advanceButton(), "Pick at least one account.");
    await user.click(advanceButton());
    expect(heading()).toBe("Where should it post?");
    expect(patchCalls()).toHaveLength(0);
  });
});

describe("YouTube fails the same way, so it is gated the same way", () => {
  it("blocks on the missing title instead of a late generic server error", async () => {
    // The caption step never blocks, and the composer derives the YouTube
    // title from the caption. An empty caption therefore sent
    // `youtubeSettings.title: ""`, which PATCH /api/posts/[id] rejects
    // (zod: title min(1)) — surfacing on the SCHEDULE step as "Couldn't
    // schedule the post." with no hint that the fix is two steps back.
    // Both accounts are pre-selected by default, so isolate this test to
    // YouTube's gate — TikTok's own (separately pinned above) would otherwise
    // ALSO block, and its message would win.
    hoisted.tiktokValidOverride = true;
    const user = userEvent.setup();
    await toPlatforms(user, WITH_YOUTUBE);

    expect(advanceButton().hasAttribute("disabled")).toBe(true);
    expect(
      screen.getByText("YouTube @easonshorts: add a title under Advanced settings."),
    ).toBeTruthy();
    expect(patchCalls()).toHaveLength(0);
  });

  it("is satisfied by a caption, which is where that title comes from", async () => {
    hoisted.tiktokValidOverride = true;
    const user = userEvent.setup();
    renderComposer(WITH_YOUTUBE);
    await user.click(screen.getByRole("button", { name: /^Plan/ }));
    // The count screen: this walk is the SINGLE flow.
    await user.click(screen.getByRole("button", { name: /^Just one/ }));
    await user.click(advanceButton()); // reference → caption
    fireEvent.change(screen.getByLabelText("Caption"), {
      target: { value: "morning routine" },
    });
    await advanceTo(user, "Where should it post?");

    // Both accounts are already selected on arrival — no click needed.
    expect(advanceButton().hasAttribute("disabled")).toBe(false);
  });
});

describe("the late guard in handleFinish no longer strands anyone", () => {
  it("sends the user BACK to platforms instead of opening an off-screen disclosure", async () => {
    // `canAdvance` should make this unreachable; it is re-checked because a
    // client gate is not a proof. What is pinned here is the RECOVERY.
    const user = userEvent.setup();
    const { rerender } = render(
      <NewVideoComposer
        campaigns={[TIKTOK_ONLY]}
        onCreated={vi.fn()}
        onConnectAccounts={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: /^Plan/ }));
    // The count screen: this walk is the SINGLE flow.
    await user.click(screen.getByRole("button", { name: /^Just one/ }));
    await user.click(advanceButton()); // reference → caption
    await user.click(advanceButton()); // caption → platforms
    // The account is ALREADY selected on arrival (opt-out default,
    // 2026-08-10). Clicking it here would deselect it, unmount its settings
    // panel and take "options loaded" off the screen with it.
    await user.click(screen.getByRole("button", { name: "options loaded" }));
    await user.click(advanceButton());
    expect(heading()).toBe("When should it go out?");

    // The account goes incomplete while the user stands on the last step.
    hoisted.tiktokValidOverride = false;
    rerender(
      <NewVideoComposer
        campaigns={[TIKTOK_ONLY]}
        onCreated={vi.fn()}
        onConnectAccounts={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Schedule it" }));

    // Back on the step that owns the control, with it revealed — not left on
    // the schedule step being told about a disclosure three steps away.
    await waitFor(() => expect(heading()).toBe("Where should it post?"));
    expect(screen.getByTestId("tiktok-settings")).toBeTruthy();
    expect(hoisted.toast.error).toHaveBeenCalledWith(
      expect.stringContaining("TikTok @writingwitheason"),
    );
    expect(patchCalls()).toHaveLength(0);
  });
});

describe("a repeated press does not stack a second identical toast", () => {
  async function toScheduleStep(user: ReturnType<typeof userEvent.setup>) {
    await toPlatforms(user, TIKTOK_ONLY);
    // Already selected on arrival — no click needed.
    await user.click(screen.getByRole("button", { name: "options loaded" }));
    await user.click(advanceButton());
    expect(heading()).toBe("When should it go out?");
  }

  it("toasts a pre-flight verdict once until something it reads changes", async () => {
    // The owner's screenshot is two identical toasts, because the toast layer
    // appends unconditionally (lib/toast-context.tsx) and a pre-flight
    // verdict is a pure function of state the user has not touched.
    const user = userEvent.setup();
    await toScheduleStep(user);

    fireEvent.change(screen.getByLabelText("Schedule"), {
      target: { value: "2020-01-01T10:00" },
    });
    await user.click(screen.getByRole("button", { name: "Schedule it" }));
    await user.click(screen.getByRole("button", { name: "Schedule it" }));

    expect(
      hoisted.toast.error.mock.calls.filter(
        (c) => c[0] === "Pick a schedule time in the future.",
      ),
    ).toHaveLength(1);
  });

  it("is NOT a permanent mute — an edit lets the same verdict speak again", async () => {
    // A dedupe that never resets is just a swallowed error. Editing the very
    // field the check reads has to re-arm it.
    const user = userEvent.setup();
    await toScheduleStep(user);
    const field = screen.getByLabelText("Schedule");

    fireEvent.change(field, { target: { value: "2020-01-01T10:00" } });
    await user.click(screen.getByRole("button", { name: "Schedule it" }));
    fireEvent.change(field, { target: { value: "2020-02-02T10:00" } });
    await user.click(screen.getByRole("button", { name: "Schedule it" }));

    expect(
      hoisted.toast.error.mock.calls.filter(
        (c) => c[0] === "Pick a schedule time in the future.",
      ),
    ).toHaveLength(2);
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
