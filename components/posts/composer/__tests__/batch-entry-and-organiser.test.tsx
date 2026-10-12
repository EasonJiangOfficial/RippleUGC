// @vitest-environment jsdom
/**
 * The single-vs-batch choice at the Post / Plan entry point.
 *
 * Owner, 2026-08-20, with a screenshot of the two-card "What are you making?"
 * screen: *"when I hit post or plan there should be a single video or batch
 * video option just like v2"*. BOTH paths, not one.
 *
 * What this file pins, and why each one is a thing only the component can be
 * wrong about:
 *
 *   1. The count screen exists on BOTH paths. The bug being fixed is that it
 *      existed on neither.
 *   2. "Just one" is TODAY'S FLOW, byte for byte — the same uploader, the same
 *      steps. A batch feature that regresses the single send is a net loss.
 *   3. "Many at once" opens the right screen per path: the organiser on Plan,
 *      the queue on Post.
 *   4. ⛳ THE WHOLE BATCH IS REFUSED AS ONE THING, BEFORE ANYTHING IS CREATED.
 *      One sentence from `lib/planner/batch-handoff.ts`, a disabled Continue,
 *      and NO server call. Never N-1 refusals after a partial success.
 *   5. One clip is never in two videos — the UI wiring of
 *      `lib/planner/material-groups.ts`, whose own rules are pinned in
 *      `__tests__/lib/planner/material-groups.test.ts`.
 */
// ⛳ The caption step title changed 2026-08-27 (owner: *"What does the psot
// say? doesnt amek sense it should say 'choose a caption and hashtags'"*).
// These cases navigate BY that title, so they follow it; what each one
// asserts about the step is unchanged.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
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

const toastError = vi.fn();
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: (...a: unknown[]) => toastError(...a),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

let uploadCount = 0;
vi.mock("@/lib/upload/video-upload", () => ({
  uploadVideoFile: vi.fn(async () => {
    uploadCount += 1;
    return { videoId: `vid-${uploadCount}` };
  }),
  isUploadCancelled: () => false,
}));

const uploadEditAssetFile = vi.fn(async () => ({
  assetId: "a1",
  kind: "VIDEO",
  filename: "f",
  sizeBytes: 1,
}));
vi.mock("@/lib/upload/edit-asset-upload", () => ({
  uploadEditAssetFile: (...a: unknown[]) =>
    (uploadEditAssetFile as unknown as (...x: unknown[]) => unknown)(...a),
  deleteEditAsset: vi.fn(),
  isUploadCancelled: () => false,
}));

/** An assigned editor, so the Plan batch is the hand-off shape. */
const access = {
  status: "ready" as const,
  allowed: true,
  hasAssignedEditor: true,
  editorName: "Mia" as string | null,
  label: "Send clips to Mia",
  editors: [{ userId: "u-mia", name: "Mia" }] as {
    userId: string;
    name: string | null;
  }[],
  defaultEditorUserId: "u-mia" as string | null,
  autoEditingEnabled: true,
  remainingPostsToday: null as number | null,
};
vi.mock("@/components/posts/SendClipsAccess", () => ({
  useSendClipsAccess: () => access,
  SendClipsAccessProvider: ({ children }: { children: React.ReactNode }) =>
    children,
}));
/**
 * ⛔ THE RATE IS A FIXTURE, AND IT IS DELIBERATELY NOT 4.
 *
 * Every credit figure in the UI must be READ from `/api/credits/balance`
 * (`priceCredits("EDIT", 1)`), never typed into a component — two docblocks in
 * this repo said "50 credits" for a month after the rate moved to 30. A test
 * that stubs the real rate cannot tell a read apart from a hardcode, so this
 * stubs a rate the rate table has never used: an assertion on "7 credits"
 * fails the moment somebody types a literal.
 */
const creditBalance = {
  metered: true as boolean,
  plan: "PRO",
  balanceCredits: 40,
  monthlyAllotmentCredits: 60,
  postCostCredits: 0.5,
  editCostCredits: 7,
  accountStatus: "ACTIVE",
  currentCycleKey: "2026-08",
  lowBalance: false,
};
vi.mock("@/components/credits/use-credit-balance", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useCreditBalance: () => ({ balance: creditBalance, refresh: vi.fn() }),
}));

vi.mock("@/components/posts/ClipsHandoffPanel", () => ({
  ClipsHandoffPanel: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="clips-handoff-panel">{children}</div>
  ),
  useHasEditAssets: () => null,
}));
vi.mock("@/components/posts/SendClipsToEditorButton", () => ({
  SendClipsToEditorButton: () => <button type="button">Send clips</button>,
}));
/**
 * ⛳ A FUNCTIONAL STUB, NOT `() => null`.
 *
 * The reference step is now per video and can BLOCK (a video going to an
 * editor must carry a reference), so a walk has to be able to satisfy it. The
 * real panel fetches three catalogues and is exercised by its own tests; what
 * matters here is the contract the composer depends on — pick-only mode hands
 * back a `PendingReference` and the composer replays it against the real row.
 *
 * The stub records the campaignId it was scoped to, which is how the per-video
 * campaign scoping is asserted without rendering the real tabs.
 */
const pickerScopes: (string | null)[] = [];
vi.mock("@/components/posts/InspirationPickerPanel", () => ({
  InspirationPickerPanel: ({
    open,
    campaignId,
    onPickOnly,
  }: {
    open: boolean;
    campaignId: string | null;
    onPickOnly?: (p: unknown) => void;
  }) => {
    if (!open) return null;
    pickerScopes.push(campaignId);
    return (
      <button
        type="button"
        data-testid="stub-pick-reference"
        onClick={() =>
          onPickOnly?.({
            kind: "catalogue",
            type: "LIBRARY",
            referenceVideoId: `ref-for-${campaignId ?? "none"}`,
            snapshot: { title: `Ref ${campaignId ?? "none"}` },
          })
        }
      >
        Pick this reference
      </button>
    );
  },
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
    minLeadMinutes,
  }: {
    value: string;
    onChange: (v: string) => void;
    triggerAriaLabel?: string;
    minLeadMinutes?: number;
  }) => (
    <input
      type="datetime-local"
      data-testid="datetime-picker"
      data-min-lead-minutes={minLeadMinutes}
      aria-label={triggerAriaLabel}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));
vi.mock("@/components/posts/TikTokPostSettings", () => ({
  TikTokPostSettings: ({ onChange }: { onChange: (value: unknown) => void }) => <div data-testid="tiktok-settings"><button onClick={() => onChange({ privacyLevel: "INVALID" })}>Clear privacy</button><button onClick={() => onChange({ privacyLevel: "PUBLIC_TO_EVERYONE" })}>Choose public</button></div>,
  DEFAULT_TIKTOK_SETTINGS: { privacyLevel: "PUBLIC_TO_EVERYONE" },
  isTikTokSettingsValid: (value: { privacyLevel: string }) => value.privacyLevel !== "INVALID",
}));
vi.mock("@/components/posts/YouTubePostSettings", () => ({
  YouTubePostSettings: () => <div data-testid="youtube-settings" />,
  DEFAULT_YOUTUBE_SETTINGS: { title: "" },
  isYouTubeSettingsValid: () => true,
}));
vi.mock("@/components/posts/InstagramPostSettings", () => ({
  InstagramPostSettings: () => <div data-testid="instagram-settings" />,
  DEFAULT_INSTAGRAM_SETTINGS: {},
  shouldShowInstagramSettings: (_platform: string, options: { boosted: boolean }) => !options.boosted,
}));
vi.mock("@/components/posts/VideoCoverPicker", () => ({ VideoCoverPicker: ({ videoId }: { videoId: string }) => <div data-testid={`cover-${videoId}`} /> }));

import {
  NewVideoComposer,
  type ComposerCampaign,
} from "@/components/posts/composer/NewVideoComposer";

const GLOW: ComposerCampaign = {
  id: "camp-glow",
  name: "Glow Skincare",
  defaultHashtags: "#glow",
  connectedAccounts: [
    {
      id: "acc-tiktok",
      platform: "TIKTOK",
      username: "sunnyhaul",
      tokenExpiresAt: null,
    },
  ],
};

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  pickerScopes.length = 0;
  uploadCount = 0;
  access.remainingPostsToday = null;
  // Tests below flip these to prove the no-editor rule, so every test starts
  // from the same assigned-editor baseline rather than from its predecessor.
  access.allowed = true;
  access.hasAssignedEditor = true;
  access.editorName = "Mia";
  access.editors = [{ userId: "u-mia", name: "Mia" }] as typeof access.editors;
  access.defaultEditorUserId = "u-mia";
  creditBalance.metered = true;
  creditBalance.editCostCredits = 7;
  fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
    // `POST /api/posts/batch-plan` answers ONE outcome per submitted item, in
    // the submitted order — not `{ id }`. The Plan batch mints its rows there
    // because that route claims `(userId, flow, batchRunId, ref)`; a mock that
    // answered the draft shape would make the batch look broken here and green
    // nowhere real.
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const json =
      String(url) === "/api/posts/batch-plan"
        ? {
            outcomes: (body.items ?? []).map(
              (i: { ref: string }, n: number) => ({
                ref: i.ref,
                status: "planned",
                postId: `post-${n + 1}`,
              }),
            ),
          }
        : { id: "post-1" };
    return {
      ok: true,
      status: String(url).includes("/api/posts") ? 201 : 200,
      json: async () => json,
      text: async () => JSON.stringify(json),
    };
  });
  vi.stubGlobal("fetch", fetchMock);
});

function renderComposer() {
  return render(
    <NewVideoComposer
      campaigns={[GLOW]}
      onCreated={vi.fn()}
      onConnectAccounts={vi.fn()}
    />,
  );
}

const videoFile = (name: string) =>
  new File(["x"], name, { type: "video/mp4" });

const heading = () =>
  screen.getByRole("heading", { level: 2 }).textContent?.trim();
/**
 * ⛳ RE-EXPRESSED 2026-08-27, NOT WEAKENED. Owner, verbatim: *"I like the
 * single plan flow step of choosign the campagin I like the component you have
 * for that I dont like the batch plan step where you select the deal from a
 * dropdown, the dropdown needs to be custom with the deal name, logo, and
 * boosted status with the deal color aswell, match it to similar to the single
 * video plan flow"*.
 *
 * `composer-videos-deal-<id>` was a native `<select>`, so these tests drove it
 * with `fireEvent.change` and read `.value`. It is a Radix `Select` now — the
 * testid is on a `<button role="combobox">` and the options only mount once it
 * is open. Every assertion below still asserts the SAME FACT (which deal this
 * row is on, and that an unanswered row is on none); only the way the control
 * is operated and read has changed, because the control changed.
 *
 * Driving it exactly the way `planner-slideout-ugc-deal-dropdown.test.tsx`
 * already drives the same primitive: click the trigger, find the option by its
 * accessible name, click it.
 */
async function pickDeal(videoId: string, dealName: string | RegExp) {
  fireEvent.click(screen.getByTestId(`composer-videos-deal-${videoId}`));
  fireEvent.click(await screen.findByRole("option", { name: dealName }));
}

/** What the row's closed picker SAYS it is on. The identity, as a reader sees it. */
const dealOn = (videoId: string) =>
  screen.getByTestId(`composer-videos-deal-${videoId}`).textContent ?? "";

const advance = () =>
  screen.getByRole("button", { name: /Continue|Schedule|Send/ });

/**
 * ⛳ NOBODY IS ASKED HOW MANY ON THE COUNT SCREEN — owner, 2026-08-23:
 * *"adding videos should be a different step entirely along with the editing
 * and finsihed video step"*. The batch opens on the `videos` step with ONE
 * video, and that step's own "+ New video" grows it.
 */
async function enter(
  user: ReturnType<typeof userEvent.setup>,
  path: "Post" | "Plan",
  count: "Just one" | "Many at once",
  planned = 1,
) {
  renderComposer();
  await user.click(screen.getByRole("button", { name: new RegExp(`^${path}`) }));
  await user.click(screen.getByRole("button", { name: new RegExp(`^${count}`) }));
  if (count === "Many at once") {
    for (let i = 1; i < planned; i += 1) {
      await user.click(screen.getByTestId("composer-videos-add"));
    }
  }
}

/**
 * Plan → Many at once → `planned` videos → standing on `reference`.
 *
 * ⛳ REFERENCE IS THE FIRST STEP AFTER THE LIST — owner, 2026-08-23: *"the
 * editing step should be after the set reference vdieo step in the plan flow"*.
 * One Continue either way: with no editor there is no clips step at all, and
 * `reference` is what `videos` leads to in BOTH branches.
 */
async function toReference(
  user: ReturnType<typeof userEvent.setup>,
  planned = 1,
) {
  await enter(user, "Plan", "Many at once", planned);
  await user.click(advance()); // videos -> reference
}

/** …and one step further, standing on `clips`. Editor-only: without one that
 *  step does not exist and this walks past it into `caption`. */
async function toClips(
  user: ReturnType<typeof userEvent.setup>,
  planned = 1,
) {
  await toReference(user, planned);
  await user.click(advance()); // reference -> clips
}

/** Give one planned video a reference, through the composer's own controls. */
async function pickReferenceFor(
  user: ReturnType<typeof userEvent.setup>,
  ref: string,
) {
  await user.click(screen.getByTestId(`composer-pick-reference-${ref}`));
  await user.click(screen.getByTestId("stub-pick-reference"));
}


/** A second UGC deal, so "each video its own" is testable. */
const NORTH: ComposerCampaign = {
  id: "camp-north",
  name: "Northbound Coffee",
  defaultHashtags: "#north",
  connectedAccounts: [
    {
      id: "acc-yt",
      platform: "YOUTUBE",
      username: "north.bound",
      tokenExpiresAt: null,
    },
  ],
};

const renderTwoDeals = () =>
  render(
    <NewVideoComposer
      campaigns={[GLOW, NORTH]}
      onCreated={vi.fn()}
      onConnectAccounts={vi.fn()}
    />,
  );

/** The refs on the videos step, in order. */
const videoRefs = () =>
  screen
    .queryAllByTestId(/^composer-videos-row-/)
    .map((el) => el.getAttribute("data-testid")!.replace("composer-videos-row-", ""));

const plannedItems = () =>
  fetchMock.mock.calls
    .filter((c) => String(c[0]) === "/api/posts/batch-plan")
    .map((c) => JSON.parse(String((c[1] as RequestInit).body)).items[0]);

const patchBodies = () =>
  fetchMock.mock.calls
    .filter((c) => (c[1] as RequestInit)?.method === "PATCH")
    .map((c) => JSON.parse(String((c[1] as RequestInit).body)));

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛳ ONE RULE DECIDES WHICH PATH A STEP BELONGS TO.
 *
 * **Post is for work that is finished. Plan is for work that does not exist
 * yet.** Three owner corrections on 2026-08-23 were all this rule, each a step
 * on the wrong side; a fourth gave the batch's list a step of its own.
 */
describe("the shape of both flows", () => {
  it("a Plan batch walks videos, reference, clips, caption, platforms, schedule", async () => {
    const user = userEvent.setup();
    await enter(user, "Plan", "Many at once");
    const seen: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      seen.push(heading()!);
      await user.click(advance());
    }
    seen.push(heading()!);
    expect(seen).toEqual([
      "Which videos are you making?",
      // ⛳ REFERENCE BEFORE CLIPS — owner, 2026-08-23: *"the editing step
      // should be after the set reference vdieo step in the plan flow"*. You
      // decide what the video is modelled on, THEN hand its footage to the
      // editor who has to cut toward it.
      "Set up each video",
      "Sort your clips into videos",
      "Choose a caption and hashtags",
      "Where should they post?",
      "When should they go out?",
    ]);
    expect(screen.getByText("6/6")).toBeTruthy();
  });

  it("a Post batch walks videos, the file, caption, platforms, schedule", async () => {
    const user = userEvent.setup();
    await enter(user, "Post", "Many at once");
    expect(heading()).toBe("Which videos are you making?");
    await user.click(advance());
    // ⛳ THE REFERENCE STEP IS ON POST TOO SINCE 2026-08-23 — owner: *"the
    // posting flow needs the assign refernce video step … right after add
    // videos in teh batch video posting flwo"*. Six screens now, not five, and
    // the counter is pinned because a stale counter is the defect.
    expect(heading()).toBe("Set up each video");
    expect(screen.getByText("2/6")).toBeTruthy();
    await user.click(advance());
    expect(heading()).toBe("Add each video's file");
    expect(screen.getByText("3/6")).toBeTruthy();
  });

  /**
   * ⛳ *"posting flow shouldnt have the editor step"*. If it is finished there
   * is nothing to cut, so an editor hand-off could only mean "throw away what
   * you made". Checked on the WHOLE walk, not one screen.
   */
  it("Post never shows an editor surface, on any step, batch or single", async () => {
    for (const count of ["Just one", "Many at once"] as const) {
      const user = userEvent.setup();
      const { unmount } = renderComposer();
      await user.click(screen.getByRole("button", { name: /^Post/ }));
      await user.click(screen.getByRole("button", { name: new RegExp(`^${count}`) }));
      for (let i = 0; i < 5; i += 1) {
        expect(heading()).not.toBe("Clips for your editor");
        expect(screen.queryByTestId("batch-organise")).toBeNull();
        expect(screen.queryByTestId("composer-batch-auto-editing")).toBeNull();
        expect(screen.queryByTestId("clips-handoff-panel")).toBeNull();
        expect(document.body.textContent).not.toMatch(/to (my|your) editor/i);
        if (heading() === "When should they go out?") break;
        await user.click(advance());
      }
      unmount();
    }
  });

  /**
   * ⛳ *"this shouldnt be on planning flow otherwise the creator would just
   * choose posting flow"*. A finished cut belongs to Post.
   */
  it("Plan never offers a finished-video step", async () => {
    const user = userEvent.setup();
    await enter(user, "Plan", "Many at once");
    for (let i = 0; i < 6; i += 1) {
      expect(heading()).not.toBe("Videos that are already finished");
      expect(screen.queryByTestId("batch-finished")).toBeNull();
      if (heading() === "When should they go out?") break;
      await user.click(advance());
    }
  });

  it("a creator with NO editor loses the clips step and nothing else", async () => {
    access.allowed = false;
    access.hasAssignedEditor = false;
    access.editorName = null as unknown as string;

    const user = userEvent.setup();
    await enter(user, "Plan", "Many at once");
    expect(heading()).toBe("Which videos are you making?");
    await user.click(advance());
    expect(heading()).toBe("Set up each video");
    expect(screen.getByText("2/5")).toBeTruthy();
    expect(document.body.textContent).not.toContain("Clips for your editor");
    expect(document.body.textContent).not.toMatch(/to (my|your) editor/i);
  });

  /** A single video keeps the UGC-deal step; a list of one asks nothing. */
  it("a single video keeps the deal step and never sees the list", async () => {
    const user = userEvent.setup();
    renderTwoDeals();
    await user.click(screen.getByRole("button", { name: /^Plan/ }));
    await user.click(screen.getByRole("button", { name: /^Just one/ }));
    expect(heading()).toBe("Which UGC deal is this for?");
    expect(screen.queryByTestId("composer-videos-step")).toBeNull();
    expect(advance()).toBeDisabled();
    expectRefusalAnnouncedNotShown(advance(), "Pick a UGC deal to continue.");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛳ THE LIST IS ITS OWN STEP, AND IT OWNS THE UGC DEAL.
 *
 * Owner: *"adding videos should be a different step entirely"* and *"it
 * shouldnt make me select a campaign for the first step becuase each video can
 * be a different ugc deal"*.
 */
describe("the videos step", () => {
  it("single Plan clips has one handoff, no second editing opt-in or uploader", async () => {
    const user = userEvent.setup();
    await enter(user, "Plan", "Just one");
    await user.click(advance());
    expect(screen.getByTestId("composer-clips-step-area")).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: /Have an editor edit this for me/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Add images, clips or sound/i })).toBeNull();
  });
  it("opens holding one video, grows, and shrinks but never to zero", async () => {
    const user = userEvent.setup();
    await enter(user, "Plan", "Many at once", 3);
    expect(videoRefs()).toEqual(["video-1", "video-2", "video-3"]);

    await user.click(screen.getByTestId("composer-videos-remove-video-2"));
    expect(videoRefs()).toEqual(["video-1", "video-3"]);

    await user.click(screen.getByTestId("composer-videos-remove-video-3"));
    expect(videoRefs()).toEqual(["video-1"]);
    expect(screen.queryByTestId("composer-videos-remove-video-1")).toBeNull();
    expect(advance()).not.toBeDisabled();
  });

  it("never blocks, and asks for no batch-wide deal", async () => {
    const user = userEvent.setup();
    await enter(user, "Plan", "Many at once");
    expect(advance()).not.toBeDisabled();
    expect(document.body.textContent).not.toContain("Which UGC deal is this for?");
  });

  /**
   * ⛳ AN UNANSWERED ROW MEANS NO DEAL, NEVER A GUESS. The deal decides which
   * accounts a video may reach, so a wrong one is worse than none.
   */
  it("defaults each video to no deal, and each row sets its own", async () => {
    const user = userEvent.setup();
    renderTwoDeals();
    await user.click(screen.getByRole("button", { name: /^Plan/ }));
    await user.click(screen.getByRole("button", { name: /^Many at once/ }));
    await user.click(screen.getByTestId("composer-videos-add"));

    // Both rows start on the real "no deal" ANSWER, which the control names
    // rather than leaving blank.
    expect(dealOn("video-1")).toContain("No UGC deal");
    expect(dealOn("video-2")).toContain("No UGC deal");

    await pickDeal("video-1", /Glow Skincare/);
    await pickDeal("video-2", /Northbound Coffee/);
    expect(dealOn("video-1")).toContain("Glow Skincare");
    expect(dealOn("video-2")).toContain("Northbound Coffee");
  });

  /** One deal is not a choice, so it is applied rather than asked for. */
  it("applies the only deal there is, per video, without asking", async () => {
    const user = userEvent.setup();
    await enter(user, "Plan", "Many at once");
    expect(dealOn("video-1")).toContain("Glow Skincare");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛳ REMOVING A VIDEO REMOVES ITS BLOCKS EVERYWHERE. Its deal, reference,
 * schedule slot and clips are all keyed by one id, and every downstream step
 * renders one block per entry in the list — so a leftover would be an orphan no
 * screen could show and no creator could delete.
 */
describe("removing a video leaves nothing orphaned", () => {
  it("builds three, removes the middle, adds another, and submits exactly three", async () => {
    const user = userEvent.setup();
    await enter(user, "Plan", "Many at once", 3);

    // Give the middle one a deal and, further on, a reference and a time — the
    // three things that could survive it.
    await pickDeal("video-2", /Glow Skincare/);
    await user.click(advance()); // -> reference
    await pickReferenceFor(user, "video-2");
    await user.click(screen.getByRole("button", { name: /Back/ })); // -> videos

    await user.click(screen.getByTestId("composer-videos-remove-video-2"));
    await user.click(screen.getByTestId("composer-videos-add"));
    expect(videoRefs()).toEqual(["video-1", "video-3", "video-4"]);

    await user.click(advance()); // -> reference
    // ⛳ NO BLOCK FOR THE DELETED VIDEO on the step that renders one per video.
    expect(screen.queryByTestId("composer-video-setup-video-2")).toBeNull();
    expect(screen.getByTestId("composer-video-setup-video-4")).toBeTruthy();

    await user.click(advance()); // -> clips
    await user.click(advance()); // -> caption
    await user.click(advance()); // -> platforms
    await user.click(advance()); // -> schedule
    // …nor on the schedule.
    expect(screen.queryByTestId("composer-batch-time-video-2")).toBeNull();
    expect(screen.getByTestId("composer-batch-time-video-4")).toBeTruthy();
    expect(advance().textContent).toContain("Schedule 3 videos");

    await user.click(advance());
    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());

    const items = plannedItems();
    expect(items).toHaveLength(3);
    expect(items.map((i) => i.ref)).toEqual(["video-1", "video-3", "video-4"]);
    // The removed video's reference never reached the server.
    expect(
      fetchMock.mock.calls.filter((c) => String(c[0]).includes("/reference-video")),
    ).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the clips step: the toggle, the editor, and what OFF keeps", () => {
  it("carries a Send-to-editor toggle, ON by default, naming the editor", async () => {
    const user = userEvent.setup();
    await toClips(user);
    const toggle = screen.getByTestId("composer-batch-auto-editing");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("Send these clips to Mia")).toBeTruthy();
    expect(screen.getByTestId("composer-batch-editor-only").textContent).toBe("Mia");
    expect(advance()).not.toBeDisabled();
  });

  it("offers a picker only when there is a choice, and sends to the one picked", async () => {
    access.editors = [
      { userId: "u-mia", name: "Mia" },
      { userId: "u-theo", name: "Theo" },
    ] as typeof access.editors;
    const user = userEvent.setup();
    // A reference first: this video is going to an editor, and the clips step
    // holds the batch without one.
    await toReference(user);
    await pickReferenceFor(user, "video-1");
    await user.click(advance()); // -> clips
    const picker = screen.getByTestId(
      "composer-batch-editor-picker",
    ) as HTMLSelectElement;
    fireEvent.change(picker, { target: { value: "u-theo" } });

    fireEvent.change(screen.getByTestId("batch-organise-input"), {
      target: { files: [videoFile("a.mp4")] },
    });
    fireEvent.change(screen.getByTestId("batch-assign-staged-1"), {
      target: { value: "video-1" },
    });
    await user.click(advance()); // -> caption
    await user.click(advance()); // -> platforms
    await user.click(advance()); // -> schedule
    await user.click(advance()); // submit
    await waitFor(
      () => expect(screen.getByTestId("batch-results")).toBeTruthy(),
      { timeout: 5000 },
    );

    const handoff = fetchMock.mock.calls.filter((c) =>
      String((c[1] as RequestInit)?.body ?? "").includes("HAND_OFF"),
    );
    expect(handoff).toHaveLength(1);
    expect(
      JSON.parse(String((handoff[0]![1] as RequestInit).body)).handOffEditorUserId,
    ).toBe("u-theo");
  });

  it("carries each video's own editor note on its hand-off, and omits a blank one", async () => {
    const user = userEvent.setup();
    await toReference(user);
    await pickReferenceFor(user, "video-1");
    await user.click(advance()); // -> clips
    fireEvent.change(screen.getByTestId("batch-organise-input"), {
      target: { files: [videoFile("a.mp4")] },
    });
    fireEvent.change(screen.getByTestId("batch-assign-staged-1"), {
      target: { value: "video-1" },
    });
    const note = screen.getByTestId("batch-video-note-video-1");
    expect(screen.getAllByLabelText("Notes for your editor (optional)")).toHaveLength(1);
    await user.type(note, "  Open on the reveal.  ");
    await user.click(advance()); // -> caption
    await user.click(advance()); // -> platforms
    await user.click(advance()); // -> schedule
    await user.click(advance()); // submit
    await waitFor(
      () => expect(screen.getByTestId("batch-results")).toBeTruthy(),
      { timeout: 5000 },
    );
    const handoff = fetchMock.mock.calls.filter((c) =>
      String((c[1] as RequestInit)?.body ?? "").includes("HAND_OFF"),
    );
    expect(handoff).toHaveLength(1);
    expect(
      JSON.parse(String((handoff[0]![1] as RequestInit).body)).handOffNotes,
    ).toBe("Open on the reveal.");
  });

  it("shows the note field only on a card that has clips (a clip-less video is never handed off)", async () => {
    const user = userEvent.setup();
    await toReference(user);
    await pickReferenceFor(user, "video-1");
    await user.click(advance()); // -> clips
    expect(screen.queryByTestId("batch-video-note-video-1")).toBeNull();
    fireEvent.change(screen.getByTestId("batch-organise-input"), {
      target: { files: [videoFile("a.mp4")] },
    });
    fireEvent.change(screen.getByTestId("batch-assign-staged-1"), {
      target: { value: "video-1" },
    });
    expect(screen.getByTestId("batch-video-note-video-1")).toBeTruthy();
  });

  it("sends no handOffNotes key when the note is left blank", async () => {
    const user = userEvent.setup();
    await toReference(user);
    await pickReferenceFor(user, "video-1");
    await user.click(advance()); // -> clips
    fireEvent.change(screen.getByTestId("batch-organise-input"), {
      target: { files: [videoFile("a.mp4")] },
    });
    fireEvent.change(screen.getByTestId("batch-assign-staged-1"), {
      target: { value: "video-1" },
    });
    await user.type(screen.getByTestId("batch-video-note-video-1"), "   ");
    await user.click(advance());
    await user.click(advance());
    await user.click(advance());
    await user.click(advance());
    await waitFor(
      () => expect(screen.getByTestId("batch-results")).toBeTruthy(),
      { timeout: 5000 },
    );
    const handoff = fetchMock.mock.calls.filter((c) =>
      String((c[1] as RequestInit)?.body ?? "").includes("HAND_OFF"),
    );
    expect(handoff).toHaveLength(1);
    expect(
      "handOffNotes" in JSON.parse(String((handoff[0]![1] as RequestInit).body)),
    ).toBe(false);
  });

  /** OFF is not cosmetic and loses no work: the clips still upload and attach. */
  it("OFF still uploads and attaches the clips, and hands nothing off", async () => {
    const user = userEvent.setup();
    await toClips(user);
    await user.click(screen.getByTestId("composer-batch-auto-editing"));
    expect(document.body.textContent).toContain(
      "Off: your clips still upload and stay on these videos in your planner.",
    );
    fireEvent.change(screen.getByTestId("batch-organise-input"), {
      target: { files: [videoFile("a.mp4")] },
    });
    fireEvent.change(screen.getByTestId("batch-assign-staged-1"), {
      target: { value: "video-1" },
    });
    // Nothing is going to an editor, so the clips step never holds the batch.
    expect(advance()).not.toBeDisabled();
    await user.click(advance()); // -> caption
    await user.click(advance()); // -> platforms
    await user.click(advance()); // -> schedule
    await user.click(advance()); // submit
    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());

    expect(uploadEditAssetFile).toHaveBeenCalledTimes(1);
    expect(
      fetchMock.mock.calls.filter((c) =>
        String((c[1] as RequestInit)?.body ?? "").includes("HAND_OFF"),
      ),
    ).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛳ A FAILED CLIP UPLOAD MAY NOT DESTROY THE CAPTION.
 *
 * `runPlanItem` uploads the clips and THEN PATCHes the caption, the hashtags
 * and the accounts onto the row. A `return` inside the upload loop therefore
 * skipped the PATCH entirely: the creator wrote a caption, one clip failed,
 * and the text they typed was gone. What they saw was an upload problem —
 * nothing named the caption, so nothing told them to type it again.
 *
 * ─── THE RULING: the caption is SAVED, not rolled back ──────────────────────
 * Both are defensible in the abstract; here only one is available. The planner
 * row is already committed by the time any clip is uploaded, and this function
 * contractually never returns `failed` after that point (a second `failed`
 * mints a duplicate row for the same clips — see `runPlanItem`'s header). So
 * "roll the whole item back" is not a thing this seam can do. The caption is
 * also the ONLY part of the item that exists nowhere else: the clips are still
 * on disk and the row is in the planner, but the typed text is in this
 * component's state and nothing else. It is saved, and the failure is reported
 * as the sentence on the results screen.
 *
 * The hand-off is still skipped — a video whose clips are incomplete must not
 * be sent to an editor — which is what the early `return` was really for.
 */
describe("a clip that fails to upload", () => {
  it("still saves the caption, and says the clip did not go", async () => {
    const user = userEvent.setup();
    // ⛳ THE REFERENCE IS PICKED FIRST NOW — it is the step in front of clips.
    await toReference(user);
    await pickReferenceFor(user, "video-1");
    await user.click(advance()); // -> clips
    fireEvent.change(screen.getByTestId("batch-organise-input"), {
      target: { files: [videoFile("a.mp4")] },
    });
    fireEvent.change(screen.getByTestId("batch-assign-staged-1"), {
      target: { value: "video-1" },
    });
    await user.click(advance()); // -> caption
    // ⛳ THE VIDEO'S OWN CAPTION BOX — a batch has one per video now, and it
    // arrives PREFILLED from that video's reference. Owner: *"use the attached
    // refernce video to each video for defualt caption"*.
    const box = screen.getByTestId("composer-caption-video-1");
    expect((box as HTMLTextAreaElement).value).toBe("Ref camp-glow");
    // Prefilled, never locked: typing over it wins.
    await user.clear(box);
    await user.type(box, "day 3 of my glow routine");
    await user.click(advance()); // -> platforms
    // ⛳ ALREADY TICKED ON ARRIVAL. Platform selection is opt-OUT (owner,
    // 2026-08-10), so every eligible account of the chosen deal starts
    // selected. Clicking it here would UNtick the only account and the post
    // would go nowhere — which is exactly what this walk used to do.
    await user.click(advance()); // -> schedule

    uploadEditAssetFile.mockRejectedValueOnce(new Error("network died"));
    await user.click(advance()); // submit
    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());

    // ⛳ THE CAPTION REACHED THE SERVER. This is the whole test.
    const captions = patchBodies()
      .map((b) => b.description)
      .filter(Boolean);
    expect(captions).toEqual(["day 3 of my glow routine"]);
    expect(patchBodies().find((b) => b.description)).toMatchObject({
      description: "day 3 of my glow routine",
      hashtags: "#glow",
      postToAccountIds: ["acc-tiktok"],
    });

    // ⛳ AND THE CLIP FAILURE IS STILL REPORTED, BY NAME.
    expect(document.body.textContent).toContain("a.mp4");

    // ⛳ AND NOTHING WAS HANDED TO THE EDITOR — incomplete material must not
    // reach one, which is what the early return was protecting.
    expect(
      fetchMock.mock.calls.filter((c) =>
        String((c[1] as RequestInit)?.body ?? "").includes("HAND_OFF"),
      ),
    ).toHaveLength(0);
  });

  /**
   * The sibling case: several clips, the FIRST fails. The loop must not carry
   * on uploading into a video that is already incomplete, and the caption must
   * still land.
   */
  it("stops after the first failure and still saves the caption", async () => {
    const user = userEvent.setup();
    await toReference(user);
    await pickReferenceFor(user, "video-1");
    await user.click(advance()); // -> clips
    fireEvent.change(screen.getByTestId("batch-organise-input"), {
      target: { files: [videoFile("a.mp4"), videoFile("b.mp4")] },
    });
    fireEvent.change(screen.getByTestId("batch-assign-staged-1"), {
      target: { value: "video-1" },
    });
    fireEvent.change(screen.getByTestId("batch-assign-staged-2"), {
      target: { value: "video-1" },
    });
    await user.click(advance()); // -> caption
    await user.clear(screen.getByTestId("composer-caption-video-1"));
    await user.type(
      screen.getByTestId("composer-caption-video-1"),
      "two clips one caption",
    );
    await user.click(advance()); // -> platforms
    await user.click(advance()); // -> schedule

    uploadEditAssetFile.mockRejectedValueOnce(new Error("network died"));
    await user.click(advance()); // submit
    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());

    expect(uploadEditAssetFile).toHaveBeenCalledTimes(1);
    expect(patchBodies().map((b) => b.description).filter(Boolean)).toEqual([
      "two clips one caption",
    ]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛳ A REFERENCE IS REQUIRED ONLY FOR A VIDEO GOING TO AN EDITOR, and the rule
 * is PER VIDEO — a mixed batch is legitimate and only the hand-offs are held.
 */
describe("the reference requirement", () => {
  it("names only the videos going to an editor, and clears when fixed", async () => {
    const user = userEvent.setup();
    // ⛳ THE GATE MOVED TO `clips` with the 2026-08-23 reorder. It is still the
    // earliest step that can know all three of its inputs — reference now runs
    // FIRST, so it cannot yet tell which videos carry clips.
    await toClips(user, 2);
    fireEvent.change(screen.getByTestId("batch-organise-input"), {
      target: { files: [videoFile("a.mp4")] },
    });
    fireEvent.change(screen.getByTestId("batch-assign-staged-1"), {
      target: { value: "video-1" },
    });

    expect(advance()).toBeDisabled();
    expect(document.body.textContent).toContain(
      "Video 1 is going to your editor, so it needs a reference.",
    );
    // …and it points BACK, because that is where the picker is now.
    expect(document.body.textContent).toContain("Go back a step to pick one");

    // Fix it the way the sentence says: back one step, pick, forward again.
    await user.click(screen.getByRole("button", { name: /Back/ })); // -> reference
    expect(screen.getByTestId("composer-reference-required-video-1")).toBeTruthy();
    expect(screen.queryByTestId("composer-reference-required-video-2")).toBeNull();
    await pickReferenceFor(user, "video-1");
    await user.click(advance()); // -> clips
    expect(advance()).not.toBeDisabled();
  });

  it("never requires one when nothing is going to an editor", async () => {
    const user = userEvent.setup();
    await toReference(user, 2);
    expect(screen.queryByTestId(/^composer-reference-required-/)).toBeNull();
    expect(advance()).not.toBeDisabled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛳ THE OWNER'S ORIGINAL COMPLAINT: videos with nothing attached must still
 * reach the planner, and nothing may block on emptiness.
 */
describe("empty videos still become planner rows", () => {
  it("plans three with nothing attached and no accounts picked", async () => {
    const user = userEvent.setup();
    await enter(user, "Plan", "Many at once", 3);
    // videos -> clips -> reference -> caption -> platforms -> schedule, and
    // NOTHING blocks on the way: that is the guarantee.
    for (let i = 0; i < 5; i += 1) {
      expect(advance()).not.toBeDisabled();
      await user.click(advance());
    }
    expect(heading()).toBe("When should they go out?");
    await user.click(advance()); // submit
    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());

    const items = plannedItems();
    expect(items).toHaveLength(3);
    expect(items.every((i) => i.videoId === undefined)).toBe(true);
    expect(uploadCount).toBe(0);
    expect(uploadEditAssetFile).not.toHaveBeenCalled();

    // ⚠️ ABSENT, NEVER `[]`. `PATCH /api/posts/[id]` types this
    // `.array().min(1).optional()`, so an empty array is a 400 and the caption
    // never saves.
    for (const body of patchBodies()) {
      expect(body.postToAccountIds).not.toEqual([]);
    }
  });

  /** One run, one batchRunId, one ref each — what makes a second press safe. */
  it("claims each row under one run id with distinct refs", async () => {
    const user = userEvent.setup();
    await enter(user, "Plan", "Many at once", 2);
    for (let i = 0; i < 6; i += 1) await user.click(advance());
    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());

    const bodies = fetchMock.mock.calls
      .filter((c) => String(c[0]) === "/api/posts/batch-plan")
      .map((c) => JSON.parse(String((c[1] as RequestInit).body)));
    expect(new Set(bodies.map((b) => b.batchRunId)).size).toBe(1);
    expect(new Set(bodies.map((b) => b.items[0].ref)).size).toBe(2);
    expect(
      fetchMock.mock.calls.filter((c) => String(c[0]) === "/api/posts/draft"),
    ).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛳ EACH VIDEO'S OWN DEAL DECIDES ITS ACCOUNTS AND ITS HASHTAGS. Getting this
 * wrong would look completely fine on screen, which is why it is pinned end to
 * end rather than at the control.
 */
describe("per-video UGC deal, end to end", () => {
  async function twoDealsToReference(user: ReturnType<typeof userEvent.setup>) {
    renderTwoDeals();
    await user.click(screen.getByRole("button", { name: /^Plan/ }));
    await user.click(screen.getByRole("button", { name: /^Many at once/ }));
    await user.click(screen.getByTestId("composer-videos-add"));
    await pickDeal("video-1", /Glow Skincare/);
    await pickDeal("video-2", /Northbound Coffee/);
    await user.click(advance()); // -> reference
  }

  it("scopes each video's reference picker to that video's own deal", async () => {
    const user = userEvent.setup();
    await twoDealsToReference(user);
    await pickReferenceFor(user, "video-1");
    await pickReferenceFor(user, "video-2");
    expect(pickerScopes).toEqual(["camp-glow", "camp-north"]);
  });

  it("stamps each row with its own deal, reference, accounts and hashtags", async () => {
    const user = userEvent.setup();
    await twoDealsToReference(user);
    await pickReferenceFor(user, "video-1");
    await pickReferenceFor(user, "video-2");
    await user.click(advance()); // -> clips
    await user.click(advance()); // -> caption
    // ⛳ EACH VIDEO'S HASHTAGS ARE PREFILLED FROM ITS OWN DEAL, not left blank
    // for the server to resolve. Owner: *"the hashtags are from the campaigns
    // the vids are for"* — and prefilled means visible and editable.
    expect(
      (screen.getByTestId("composer-hashtags-video-1") as HTMLInputElement)
        .value,
    ).toBe("#glow");
    expect(
      (screen.getByTestId("composer-hashtags-video-2") as HTMLInputElement)
        .value,
    ).toBe("#north");
    await user.click(advance()); // -> platforms
    // The union across the deals in use, GROUPED under each deal's name.
    const tiktok = screen.getByRole("button", { name: /@sunnyhaul/ });
    const youtube = screen.getByRole("button", { name: /@north\.bound/ });
    expect(screen.getByTestId("composer-batch-platform-video-1").textContent).toContain("Glow Skincare");
    expect(screen.getByTestId("composer-batch-platform-video-2").textContent).toContain("Northbound Coffee");
    // …and the deal is no longer repeated on the row itself.
    expect(tiktok.textContent).not.toContain("Glow Skincare");
    expect(tiktok).toHaveAttribute("aria-pressed", "true");
    expect(youtube).toHaveAttribute("aria-pressed", "true");
    await user.click(advance()); // -> schedule
    await user.click(advance()); // submit
    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());

    expect(plannedItems().map((i) => i.campaignId)).toEqual([
      "camp-glow",
      "camp-north",
    ]);
    expect(
      fetchMock.mock.calls
        .filter((c) => String(c[0]).includes("/reference-video"))
        .map((c) => JSON.parse(String((c[1] as RequestInit).body)).referenceVideoId),
    ).toEqual(["ref-for-camp-glow", "ref-for-camp-north"]);

    const withTargets = patchBodies().filter((b) => b.postToAccountIds);
    // ⛳ NEITHER VIDEO GOT THE OTHER DEAL'S ACCOUNT.
    expect(withTargets.map((b) => b.postToAccountIds)).toEqual([
      ["acc-tiktok"],
      ["acc-yt"],
    ]);
    expect(withTargets.map((b) => b.hashtags)).toEqual(["#glow", "#north"]);
  });

  /**
   * ⛳ ONE CAPTION AND ONE SET OF HASHTAGS PER VIDEO — owner, 2026-08-23: *"in
   * batch vids in both flows, each video is a differnt caption and hashtags,
   * obviously use the attached refernce video to each video for defualt caption
   * and the hashtags are from the campaigns the vids are for"*.
   *
   * The step used to ask ONCE and its hint said the answer applied *"to every
   * video here"*. This pins the two defaults, that they come from two DIFFERENT
   * sources, that neither is locked, and that what reaches the wire is per row.
   */
  it("gives every video its own caption and hashtags, from its reference and its deal", async () => {
    const user = userEvent.setup();
    await twoDealsToReference(user);
    // Only video 1 gets a reference, so the no-reference case is covered too.
    await pickReferenceFor(user, "video-1");
    await user.click(advance()); // -> clips
    await user.click(advance()); // -> caption

    const caption = (ref: string) =>
      screen.getByTestId(`composer-caption-${ref}`) as HTMLTextAreaElement;
    const tags = (ref: string) =>
      screen.getByTestId(`composer-hashtags-${ref}`) as HTMLInputElement;

    // Caption ← the video's own REFERENCE. No reference, no prefill.
    expect(caption("video-1").value).toBe("Ref camp-glow");
    expect(caption("video-2").value).toBe("");
    // Hashtags ← the video's own UGC DEAL, which is a different source.
    expect(tags("video-1").value).toBe("#glow");
    expect(tags("video-2").value).toBe("#north");
    // Each block says which video it is for, and whose deal.
    expect(screen.getByTestId("composer-copy-video-2").textContent).toContain(
      "Northbound Coffee",
    );

    // ⛳ PREFILLED, NOT LOCKED — and an emptied box stays empty.
    await user.clear(caption("video-1"));
    await user.type(caption("video-1"), "mine, not the reference's");
    await user.clear(tags("video-2"));
    // Leaving and re-entering the step must not re-impose either default.
    await user.click(screen.getByRole("button", { name: /^Back/ }));
    await user.click(advance());
    expect(caption("video-1").value).toBe("mine, not the reference's");
    expect(tags("video-2").value).toBe("");

    await user.click(advance()); // -> platforms
    expect(screen.getByRole("button", { name: /@sunnyhaul/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /@north\.bound/ })).toHaveAttribute("aria-pressed", "true");
    await user.click(advance()); // -> schedule
    await user.click(advance()); // submit
    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());

    // ⛳ AND IT IS PER ROW ON THE WIRE, not one caption stamped on both.
    const bodies = patchBodies().filter((b) => b.postToAccountIds);
    expect(bodies.map((b) => b.description)).toEqual([
      "mine, not the reference's",
      // No caption and no reference: the video's NAME titles the row rather
      // than leaving a batch of identical placeholders.
      "Video 2",
    ]);
    // ⚠️ OMITTED, never null, when the creator cleared it — `POST /api/posts`
    // types this `z.string().optional()` and a null is a 400.
    expect(bodies.map((b) => b.hashtags)).toEqual(["#glow", undefined]);
  });

  /**
   * ⛳ ACCOUNTS GROUPED BY UGC DEAL — owner: *"sort these better by ugc deal"*.
   * The deal is a heading, and the deals this batch is actually on come first.
   */
  it("groups the accounts under their UGC deal, batch deals first", async () => {
    const user = userEvent.setup();
    await twoDealsToReference(user);
    await user.click(advance()); // -> clips
    await user.click(advance()); // -> caption
    await user.click(advance()); // -> platforms

    const groups = screen
      .getAllByTestId(/^composer-batch-platform-/)
      .map((el) => el.textContent);
    expect(groups[0]).toContain("Glow Skincare");
    expect(groups[1]).toContain("Northbound Coffee");
    // Video 1 is on Glow and video 2 on Northbound, in that board order — so
    // that is the order the headings come in.
    expect(
      screen.getByTestId("composer-batch-platform-video-1").compareDocumentPosition(
        screen.getByTestId("composer-batch-platform-video-2"),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  /**
   * ⛳ THE APP'S OWN PICKER — owner: *"im not sure why youre using the google
   * calendar, use the already availble calendar component for individual
   * scheduling"*. The per-video row was the last raw `datetime-local` on the
   * step; the "Start at" field above it had used `DateTimePicker` all along.
   */
  it("schedules each video with the app's DateTimePicker, not a native input", async () => {
    const user = userEvent.setup();
    await toReference(user, 2);
    await user.click(advance()); // -> clips
    await user.click(advance()); // -> caption
    await user.click(advance()); // -> platforms
    await user.click(advance()); // -> schedule

    const row = screen.getByTestId("composer-batch-time-video-1");
    // The stub stands in for the real component; what this pins is that the
    // row renders THAT component rather than a bare <input> of its own.
    expect(row.querySelector('[data-testid="datetime-picker"]')).toBeTruthy();
    expect(
      screen.getByLabelText("Date and time for Video 1"),
    ).toBeTruthy();
  });

  it("gives Normal Post batches the same five-minute approval floor the API enforces", async () => {
    const user = userEvent.setup();
    await enter(user, "Post", "Many at once");
    await user.click(advance()); // videos -> reference
    await user.click(advance()); // reference -> final files
    fireEvent.change(screen.getByTestId("batch-video-input"), {
      target: { files: [videoFile("approval.mp4")] },
    });
    await waitFor(() => expect(screen.getByTestId("batch-queue-when-video-1")).toBeTruthy());
    await user.click(advance()); // -> caption
    await user.click(advance()); // -> platforms
    await user.click(advance()); // -> schedule

    const picker = screen.getByLabelText("Date and time for Video 1");
    expect(picker).toHaveAttribute("data-min-lead-minutes", "5");
    const near = new Date(Date.now() + 2 * 60_000);
    const local = new Date(near.getTime() - near.getTimezoneOffset() * 60_000)
      .toISOString()
      .slice(0, 16);
    fireEvent.change(picker, { target: { value: local } });
    expect(screen.getByTestId("composer-batch-lead-video-1")).toHaveTextContent("5 minutes");
    expect(advance()).toBeDisabled();
  });

  /** With no deal anywhere there is genuinely nothing to offer, and it says
   *  why instead of showing an empty list with a misleading Connect button. */
  it("explains the empty platforms step when no deal has been picked", async () => {
    const user = userEvent.setup();
    renderTwoDeals();
    await user.click(screen.getByRole("button", { name: /^Plan/ }));
    await user.click(screen.getByRole("button", { name: /^Many at once/ }));
    await user.click(advance()); // -> clips
    await user.click(advance()); // -> reference
    await user.click(advance()); // -> caption
    await user.click(advance()); // -> platforms
    expect(screen.getByTestId("composer-batch-platform-video-1").textContent).toContain("No UGC deal");
    expect(document.body.textContent).toContain("No accounts of your own on this UGC deal yet");
    expect(advance()).not.toBeDisabled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛳ ONE DATE AND TIME PER VIDEO. The gap is a bulk FILL, not the rule, and a
 * time set by hand survives a later fill rather than being overwritten.
 */
describe("the schedule step", () => {
  async function toSchedule(
    user: ReturnType<typeof userEvent.setup>,
    planned = 1,
  ) {
    await toReference(user, planned);
    await user.click(advance()); // -> clips
    await user.click(advance()); // -> caption
    await user.click(advance()); // -> platforms
    await user.click(advance()); // -> schedule
    expect(heading()).toBe("When should they go out?");
  }
  const timeInput = (n: number) =>
    screen.getByLabelText(`Date and time for Video ${n}`) as HTMLInputElement;

  it("gives every video its own block with no batch-wide spacing control", async () => {
    const user = userEvent.setup();
    await toSchedule(user, 3);
    for (const n of [1, 2, 3]) expect(timeInput(n).value).toBeTruthy();
    expect(screen.queryByText("Start at")).toBeNull();
    expect(screen.queryByTestId("composer-batch-gap")).toBeNull();
    fireEvent.change(timeInput(2), { target: { value: "2030-01-01T09:00" } });
    expect(timeInput(2).value).toBe("2030-01-01T09:00");
  });

  it("changing one time never silently shifts the others", async () => {
    const user = userEvent.setup();
    await toSchedule(user, 3);
    fireEvent.change(timeInput(2), { target: { value: "2030-01-01T09:00" } });
    const first = timeInput(1).value;
    const third = timeInput(3).value;
    expect(timeInput(2).value).toBe("2030-01-01T09:00");
    expect(timeInput(1).value).toBe(first);
    expect(timeInput(3).value).toBe(third);
  });

  it("hides the gap at one video and says something true about the span", async () => {
    const user = userEvent.setup();
    await toSchedule(user, 1);
    expect(screen.queryByTestId("composer-batch-gap")).toBeNull();
    const line = screen.getByTestId("composer-batch-span").textContent ?? "";
    expect(line).toMatch(/^1 video, going out /);
    expect(line).not.toContain(" to ");
  });

  it("submits the time each block carries, and holds a cleared one", async () => {
    const user = userEvent.setup();
    await toSchedule(user, 2);
    fireEvent.change(timeInput(1), { target: { value: "2030-03-04T10:30" } });
    fireEvent.change(timeInput(2), { target: { value: "" } });
    expect(advance()).toBeDisabled();
    expect(document.body.textContent).toContain(
      "Give every video a date and time.",
    );

    fireEvent.change(timeInput(2), { target: { value: "2030-03-09T18:45" } });
    await user.click(advance());
    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());
    expect(
      plannedItems().map((i) => new Date(i.scheduledAt).getTime()),
    ).toEqual([
      new Date("2030-03-04T10:30").getTime(),
      new Date("2030-03-09T18:45").getTime(),
    ]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛳ NAMING IS ONE IMPLEMENTATION, NOT TWO. `stepsForPath` heads EVERY batch
 * with the `videos` step, Plan and Post alike, so the same input serves both —
 * owner: *"allow naming videos for both batch flows"*, *"planning and
 * posting"*. This is the Plan half; the Post half is asserted below.
 */
describe("the Plan batch names its videos too", () => {
  /**
   * ⛳ THE NAME REACHES EVERY LATER SCREEN — owner, 2026-08-23, with a
   * screenshot of the clips step reading "Video 1..4" after they had renamed
   * all four: *"when I renamed them why doesnt it reflect the names on the next
   * page"*.
   *
   * The name shipped stored on the list step and read nowhere else, because
   * four screens each built their own `Video ${i + 1}`. This walks EVERY
   * remaining step of the Plan batch and asserts the name on each one, then
   * walks Back to the list and asserts it survived the round trip. It fails on
   * the clips step before `videoLabel` exists.
   */
  it("shows the name on every later step, and it survives walking Back", async () => {
    const user = userEvent.setup();
    await enter(user, "Plan", "Many at once", 2);
    await user.type(
      screen.getByTestId("composer-videos-name-video-1"),
      "Coffee morning",
    );

    // ① reference
    await user.click(advance());
    expect(heading()).toBe("Set up each video");
    expect(
      screen.getByTestId("composer-video-setup-video-1").textContent,
    ).toContain("Coffee morning");
    // The unnamed one still reads by position, so nothing is forced.
    expect(
      screen.getByTestId("composer-video-setup-video-2").textContent,
    ).toContain("Video 2");

    // ② clips — THE SCREEN IN THE OWNER'S SCREENSHOT.
    await user.click(advance());
    expect(heading()).toBe("Sort your clips into videos");
    expect(screen.getByTestId("batch-video-video-1").textContent).toContain(
      "Coffee morning",
    );
    expect(screen.getByTestId("batch-video-video-2").textContent).toContain(
      "Video 2",
    );
    // The organiser's own assign dropdown names it too — that is where a clip
    // is filed, so it is the one control that must not say "Video 1".
    expect(screen.getByTestId("batch-video-video-1").textContent).not.toContain(
      "Video 1",
    );

    // ③ caption, ④ platforms, ⑤ schedule
    await user.click(advance());
    await user.click(advance());
    await user.click(advance());
    expect(heading()).toBe("When should they go out?");
    expect(
      screen.getByTestId("composer-batch-time-video-1").textContent,
    ).toContain("Coffee morning");
    expect(
      screen.getByLabelText("Date and time for Coffee morning"),
    ).toBeTruthy();

    // …and all the way Back to the list, where it is still typed in the box.
    for (let i = 0; i < 5; i += 1) {
      await user.click(screen.getByRole("button", { name: /^Back/ }));
    }
    expect(heading()).toBe("Which videos are you making?");
    expect(
      (screen.getByTestId("composer-videos-name-video-1") as HTMLInputElement)
        .value,
    ).toBe("Coffee morning");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛳ POST STILL PUBLISHES A FINISHED VIDEO, and creates no hand-off. This is
 * the path most likely to have been disturbed by the editor-step removal and
 * by the list moving onto its own step.
 */
describe("the Post batch still publishes", () => {
  it("keeps approval and campaign identity on each video instead of the batch", async () => {
    const user = userEvent.setup();
    const lovable: ComposerCampaign = {
      ...NORTH,
      id: "camp-lovable",
      name: "Lovable",
      logoUrl: "https://example.test/lovable.png",
    };
    const phrasly: ComposerCampaign = {
      ...GLOW,
      id: "camp-phrasly",
      name: "Phrasly",
      logoUrl: null,
      fulfilment: "BOOSTED",
      brandId: "brand-phrasly",
      brand: { orgType: "BRAND" },
      requireApproval: true,
      approvalMode: "ON_SITE",
      connectedAccounts: [{ id: "partner-ig", platform: "INSTAGRAM", username: "partner", provider: "PARTNER", tokenExpiresAt: null, swelloInstagramAvailable: true }],
    };
    render(<NewVideoComposer campaigns={[lovable, phrasly]} onCreated={vi.fn()} onConnectAccounts={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: /^Post/ }));
    await user.click(screen.getByRole("button", { name: /^Many at once/ }));
    await user.click(screen.getByTestId("composer-videos-add"));
    await pickDeal("video-1", /Lovable/);
    await pickDeal("video-2", /Phrasly/);
    await user.click(advance());
    await user.click(advance());
    fireEvent.change(screen.getByTestId("batch-video-input"), { target: { files: [videoFile("lovable.mp4"), videoFile("phrasly.mp4")] } });
    await waitFor(() => expect(screen.getByTestId("batch-queue-when-video-2")).toBeTruthy());

    expect(screen.queryByTestId("composer-require-approval")).toBeNull();
    const firstApproval = screen.getByTestId("composer-require-approval-video-1");
    const secondApproval = screen.getByTestId("composer-require-approval-video-2");
    expect(firstApproval).toHaveAttribute("aria-checked", "true");
    expect(secondApproval).toHaveAttribute("aria-checked", "true");
    expect(secondApproval).toBeDisabled();
    await user.click(firstApproval);
    expect(firstApproval).toHaveAttribute("aria-checked", "false");
    expect(secondApproval).toHaveAttribute("aria-checked", "true");

    await user.click(advance());
    const firstCopy = screen.getByTestId("composer-copy-video-1");
    const secondCopy = screen.getByTestId("composer-copy-video-2");
    expect(firstCopy.querySelector('img[src="https://example.test/lovable.png"]')).toBeTruthy();
    expect(firstCopy).not.toHaveTextContent("Boosted");
    expect(secondCopy).toHaveTextContent("Phrasly");
    expect(secondCopy).toHaveTextContent("P");
    expect(secondCopy).toHaveTextContent("Boosted");
    expect(screen.getByTestId("cover-vid-1")).toBeTruthy();
    expect(screen.queryByTestId("cover-vid-2")).toBeNull();

    await user.click(advance()); // -> platforms
    await user.click(within(screen.getByTestId("composer-batch-platform-video-2")).getByRole("radio", { name: /Normal/ }));
    await user.click(screen.getByRole("button", { name: /^Back/ })); // -> caption
    expect(screen.getByTestId("composer-copy-video-2")).not.toHaveTextContent("Boosted");
    expect(screen.getByTestId("cover-vid-2")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^Back/ })); // -> files
    expect(screen.getByTestId("composer-require-approval-video-1")).toHaveAttribute("aria-checked", "false");
    expect(screen.getByTestId("composer-require-approval-video-2")).toHaveAttribute("aria-checked", "true");
  });

  it("changes one video's deal and cover rail without changing its sibling", async () => {
    const user = userEvent.setup();
    const boosted: ComposerCampaign = { ...GLOW, fulfilment: "BOOSTED", connectedAccounts: [{ id: "partner-ig", platform: "INSTAGRAM", username: "partner", provider: "PARTNER", tokenExpiresAt: null, swelloInstagramAvailable: true, swelloFacebookCrosspostAvailable: true }] };
    render(<NewVideoComposer campaigns={[boosted, NORTH]} onCreated={vi.fn()} onConnectAccounts={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: /^Post/ }));
    await user.click(screen.getByRole("button", { name: /^Many at once/ }));
    await user.click(screen.getByTestId("composer-videos-add"));
    await pickDeal("video-1", /Glow Skincare/);
    await pickDeal("video-2", /Glow Skincare/);
    await user.click(advance());
    await user.click(advance());
    fireEvent.change(screen.getByTestId("batch-video-input"), { target: { files: [videoFile("a.mp4"), videoFile("b.mp4")] } });
    await waitFor(() => expect(screen.getByTestId("batch-queue-when-video-2")).toBeTruthy());
    await user.click(advance()); // caption
    expect(screen.queryByTestId("cover-vid-1")).toBeNull();
    expect(screen.queryByTestId("cover-vid-2")).toBeNull();
    await user.click(advance()); // platforms, settings now persisted
    await user.click(within(screen.getByTestId("composer-batch-platform-video-2")).getByRole("button", { name: /^@partner instagram$/i }));
    for (let index = 0; index < 4; index++) await user.click(screen.getByRole("button", { name: /^Back/ }));
    await pickDeal("video-1", /Northbound Coffee/);
    for (let index = 0; index < 3; index++) await user.click(advance());
    expect(screen.getByTestId("cover-vid-1")).toBeTruthy();
    expect(screen.queryByTestId("cover-vid-2")).toBeNull();
    await user.click(advance());
    const first = within(screen.getByTestId("composer-batch-platform-video-1"));
    const second = within(screen.getByTestId("composer-batch-platform-video-2"));
    expect(first.getByRole("button", { name: /north.bound/ })).toHaveAttribute("aria-pressed", "true");
    expect(first.queryByRole("button", { name: /partner/ })).toBeNull();
    expect(second.getByRole("button", { name: /^@partner instagram$/i })).toHaveAttribute("aria-pressed", "false");
    expect(advance()).toBeDisabled();
  });
  it("gates the full platforms navigation on each video's settings and targets", async () => {
    const user = userEvent.setup();
    await enter(user, "Post", "Many at once");
    await user.click(advance());
    await user.click(advance());
    fireEvent.change(screen.getByTestId("batch-video-input"), { target: { files: [videoFile("a.mp4"), videoFile("b.mp4")] } });
    await waitFor(() => expect(screen.getByTestId("batch-queue-when-video-2")).toBeTruthy());
    await user.click(advance());
    await user.click(advance());
    const first = within(screen.getByTestId("composer-batch-platform-video-1"));
    const second = within(screen.getByTestId("composer-batch-platform-video-2"));
    expect(advance()).not.toBeDisabled();
    if (first.getByRole("button", { name: "Advanced settings" }).getAttribute("aria-expanded") !== "true") await user.click(first.getByRole("button", { name: "Advanced settings" }));
    await user.click(first.getByRole("button", { name: "Clear privacy" }));
    expect(advance()).toBeDisabled();
    await user.click(first.getByRole("button", { name: "Choose public" }));
    expect(advance()).not.toBeDisabled();
    await user.click(second.getByRole("button", { name: /sunnyhaul/ }));
    expect(advance()).toBeDisabled();
    expect(first.getByRole("button", { name: /sunnyhaul/ })).toHaveAttribute("aria-pressed", "true");
    await user.click(second.getByRole("button", { name: /sunnyhaul/ }));
    expect(advance()).not.toBeDisabled();
    await user.click(advance());
    expect(screen.getByRole("button", { name: /Schedule 2 videos/ })).toBeTruthy();
  });
  it("drops several files at once, fills the list, and posts one per video", async () => {
    const user = userEvent.setup();
    await enter(user, "Post", "Many at once");
    await user.click(advance()); // videos -> reference
    await user.click(advance()); // reference -> the file step
    fireEvent.change(screen.getByTestId("batch-video-input"), {
      target: { files: [videoFile("a.mp4"), videoFile("b.mp4")] },
    });
    await waitFor(() =>
      expect(screen.getByTestId("batch-queue-when-video-2")).toBeTruthy(),
    );
    await user.click(screen.getByTestId("composer-require-approval-video-1"));

    await user.click(advance()); // -> caption
    await user.click(advance()); // -> platforms
    // Already ticked on arrival — opt-out default, see above.
    await user.click(advance()); // -> schedule
    await user.click(screen.getByRole("button", { name: /Schedule 2 videos/ }));
    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());

    const creates = fetchMock.mock.calls.filter(
      (c) =>
        String(c[0]) === "/api/posts" &&
        (c[1] as RequestInit)?.method === "POST",
    );
    expect(creates).toHaveLength(2);
    const bodies = creates.map((c) =>
      JSON.parse(String((c[1] as RequestInit).body)),
    );
    expect(bodies.map((b) => b.videoId)).toEqual(["vid-1", "vid-2"]);
    // Turning off the first row's approval hold can move only that row to its
    // shorter valid default; the submitted times remain independently keyed.
    expect(new Date(bodies[0].scheduledAt).getTime()).toBeLessThan(
      new Date(bodies[1].scheduledAt).getTime(),
    );
    expect(bodies[0].accountIds).toEqual(["acc-tiktok"]);
    expect(bodies.map((body) => body.creatorRequireApproval)).toEqual([false, true]);
    // ⛳ AND NOTHING WENT TO AN EDITOR.
    expect(
      fetchMock.mock.calls.filter((c) =>
        String((c[1] as RequestInit)?.body ?? "").includes("HAND_OFF"),
      ),
    ).toHaveLength(0);
    expect(uploadEditAssetFile).not.toHaveBeenCalled();
  });

  /**
   * ⛳ THE BUG. Owner, 2026-08-23: *"you can upload final video files to the
   * flow but you cant assign it to the video"* and *"it shouldnt go by order"*.
   *
   * Files landed in drop order and that order WAS the binding. This walks the
   * non-sequential case: two files dropped in one order, bound in the other,
   * and each post has to carry the video the creator chose — not the one the
   * browser happened to hand over first.
   */
  it("binds a file to the video the creator picks, not the one it landed in", async () => {
    const user = userEvent.setup();
    await enter(user, "Post", "Many at once", 2);
    await user.click(advance()); // videos -> reference
    await user.click(advance()); // reference -> the file step
    fireEvent.change(screen.getByTestId("batch-video-input"), {
      target: { files: [videoFile("a.mp4"), videoFile("b.mp4")] },
    });
    // The fast path first: dropped in order, filled in order.
    await waitFor(() =>
      expect(screen.getByTestId("batch-queue-when-video-2")).toBeTruthy(),
    );

    // …now say a.mp4 is actually the SECOND video. The file already there
    // takes a.mp4's old slot rather than being displaced into nothing.
    fireEvent.change(screen.getByTestId("batch-queue-assign-video-1"), {
      target: { value: "video-2" },
    });
    await waitFor(() =>
      expect(
        screen.getByTestId("batch-queue-when-video-2").textContent,
      ).toContain("Video 2"),
    );
    expect(
      (screen.getByTestId("batch-queue-assign-video-2") as HTMLSelectElement)
        .value,
    ).toBe("video-2");

    await user.click(advance()); // -> caption
    await user.click(advance()); // -> platforms
    // Already ticked on arrival — opt-out default, see above.
    await user.click(advance()); // -> schedule
    await user.click(screen.getByRole("button", { name: /Schedule 2 videos/ }));
    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());

    const bodies = fetchMock.mock.calls
      .filter(
        (c) =>
          String(c[0]) === "/api/posts" &&
          (c[1] as RequestInit)?.method === "POST",
      )
      .map((c) => JSON.parse(String((c[1] as RequestInit).body)));
    // Video 1 got b.mp4's upload and Video 2 got a.mp4's — the REVERSE of the
    // drop order, which is the whole point. Order is the default, not the rule.
    expect(bodies.map((b) => b.videoId)).toEqual(["vid-2", "vid-1"]);
  });

  /**
   * ⛳ NAMING, ON BOTH BATCH PATHS — owner: *"when the person adds the video
   * they should be able to name it"*, *"allow naming videos for both batch
   * flows"*. One input on the shared `videos` step, so this asserts the name
   * survives Continue → Back and reaches the screens that list the batch.
   */
  it("names each video once, and every later screen uses that name", async () => {
    const user = userEvent.setup();
    await enter(user, "Post", "Many at once", 2);
    await user.type(screen.getByTestId("composer-videos-name-video-2"), "Hook v2");
    // Blank rows keep the positional fallback — naming never becomes a chore.
    expect(
      (screen.getByTestId("composer-videos-name-video-1") as HTMLInputElement)
        .placeholder,
    ).toBe("Video 1");
    expect(advance()).not.toBeDisabled();

    await user.click(advance()); // -> reference
    await user.click(advance()); // -> the file step
    fireEvent.change(screen.getByTestId("batch-video-input"), {
      target: { files: [videoFile("a.mp4"), videoFile("b.mp4")] },
    });
    await waitFor(() =>
      expect(
        screen.getByTestId("batch-queue-when-video-2").textContent,
      ).toContain("Hook v2"),
    );
    // The assignment picker names it too — that is why naming was asked for.
    expect(
      screen.getByTestId("batch-queue-assign-video-1").textContent,
    ).toContain("Hook v2");

    // Two steps back to the list — the reference step sits between them now.
    await user.click(screen.getByRole("button", { name: /^Back/ }));
    await user.click(screen.getByRole("button", { name: /^Back/ }));
    expect(
      (screen.getByTestId("composer-videos-name-video-2") as HTMLInputElement)
        .value,
    ).toBe("Hook v2");

    await user.click(advance()); // -> reference
    await user.click(advance()); // -> the file step
    await user.click(advance()); // -> caption
    await user.click(advance()); // -> platforms
    // Already ticked on arrival — opt-out default, see above.
    await user.click(advance()); // -> schedule
    await user.click(screen.getByRole("button", { name: /Schedule 2 videos/ }));
    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());

    // With no caption typed, the name is what the planner row will be called:
    // `derivePostTitle` reads `description` first and there is no title column.
    const bodies = fetchMock.mock.calls
      .filter(
        (c) =>
          String(c[0]) === "/api/posts" &&
          (c[1] as RequestInit)?.method === "POST",
      )
      .map((c) => JSON.parse(String((c[1] as RequestInit).body)));
    expect(bodies.map((b) => b.description)).toEqual(["Video 1", "Hook v2"]);
  });

  /**
   * ⛳ THE CAPTION DEFAULT NOW HAS A SOURCE ON POST — measured, not assumed.
   *
   * Per-video captions default from that video's reference. Post batch had no
   * reference step, so on this path the default had nothing to read and every
   * caption opened blank. This is the assertion that the step the owner asked
   * for (2026-08-23) actually reconnects it — and that the ORDER delivers it:
   * `reference` runs BEFORE `caption`, so the prefill is already there when the
   * caption screen opens rather than arriving too late to be used.
   */
  it("seeds each caption from that video's reference on the POST path too", async () => {
    const user = userEvent.setup();
    await enter(user, "Post", "Many at once", 2);
    await user.click(advance()); // videos -> reference
    expect(heading()).toBe("Set up each video");
    await pickReferenceFor(user, "video-1");

    await user.click(advance()); // -> the file step
    // Post cannot walk past its file step empty — every video must carry one.
    fireEvent.change(screen.getByTestId("batch-video-input"), {
      target: { files: [videoFile("a.mp4"), videoFile("b.mp4")] },
    });
    await waitFor(() =>
      expect(screen.getByTestId("batch-queue-when-video-2")).toBeTruthy(),
    );
    await user.click(advance()); // -> caption
    expect(heading()).toBe("Choose a caption and hashtags");

    // Video 1 has a reference, so its caption arrives prefilled from it.
    expect(
      (screen.getByTestId("composer-caption-video-1") as HTMLTextAreaElement)
        .value,
    ).toBe("Ref camp-glow");
    // …and the block says where that came from, so it does not read as
    // something Ripple decided on its own.
    expect(
      screen.getByTestId("composer-copy-video-1").textContent,
    ).toContain("Caption started from this video's reference");

    // Video 2 was left without one — a mixed batch is legitimate, and a video
    // with no reference gets nothing rather than a borrowed caption.
    expect(
      (screen.getByTestId("composer-caption-video-2") as HTMLTextAreaElement)
        .value,
    ).toBe("");
  });

  /** Taking a video off the list takes its file with it — never an orphan. */
  it("removing a video removes the file bound to it", async () => {
    const user = userEvent.setup();
    await enter(user, "Post", "Many at once", 2);
    await user.click(advance()); // -> reference
    await user.click(advance()); // -> the file step
    fireEvent.change(screen.getByTestId("batch-video-input"), {
      target: { files: [videoFile("a.mp4"), videoFile("b.mp4")] },
    });
    await waitFor(() =>
      expect(screen.getByTestId("batch-queue-video-2")).toBeTruthy(),
    );
    // Two steps back to the list now — the reference step sits between them.
    await user.click(screen.getByRole("button", { name: /^Back/ }));
    await user.click(screen.getByRole("button", { name: /^Back/ }));
    await user.click(screen.getByTestId("composer-videos-remove-video-1"));
    await user.click(advance()); // -> reference
    await user.click(advance()); // -> the file step
    expect(screen.queryByTestId("batch-queue-video-1")).toBeNull();
    expect(screen.getByTestId("batch-queue-video-2")).toBeTruthy();
    // One video, one file — nothing is being held for a slot that is gone.
    expect(screen.queryByTestId("batch-queue-blocked")).toBeNull();
  });

  /**
   * ⚠️ Owner: *"get rid of needs a video file thats literally the next step"*.
   * The list step never nags about a file it has not asked for; the FILE step's
   * own sentence is a different predicate and is asserted right below.
   */
  it("says nothing about missing files on the list step", async () => {
    const user = userEvent.setup();
    await enter(user, "Post", "Many at once", 3);
    expect(screen.getByTestId("composer-videos-step").textContent).not.toContain(
      "needs a video file",
    );
    expect(advance()).not.toBeDisabled();
  });

  /** You cannot publish nothing, so a listed video with no file is named. */
  it("names a listed video that still has no file, and holds the batch", async () => {
    const user = userEvent.setup();
    await enter(user, "Post", "Many at once", 2);
    await user.click(advance()); // -> reference
    await user.click(advance()); // -> the file step
    fireEvent.change(screen.getByTestId("batch-video-input"), {
      target: { files: [videoFile("a.mp4")] },
    });
    await waitFor(() =>
      expect(screen.getByTestId("batch-queue-when-video-1")).toBeTruthy(),
    );
    expect(screen.getByTestId("batch-queue-blocked").textContent).toContain(
      "Video 2 has no video file yet",
    );
    expect(advance()).toBeDisabled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛳ THE CLIPS STEP MUST SAY WHERE THE CLIPS GO.
 *
 * Owner, verbatim: *"Where is the button to send to the editor in the planning
 * flow at this step? I don't understand what the point of it is if you're just
 * gonna sort the clips and then not send it to the editor"*, over a screenshot
 * of step 3/6 with an organiser and a bare Continue.
 *
 * The report is NOT that the hand-off is missing. It is real and it is three
 * steps later — the last step's button reads "Send N videos to Mia" and
 * `runPlanItem` issues `PATCH { footageAction: "HAND_OFF" }`. What was missing
 * was any statement of it on the step that does the sorting, and for ONE class
 * of creator there was genuinely no destination at all:
 *
 *   `stepsForPath` puts this step in the flow on `clipsAccess.allowed`, which
 *   since 2026-08-27 is an assignment OR a pool-eligible plan. Every control
 *   ON the step is gated on `hasAssignedEditor`. A pool-eligible creator with
 *   no assignment therefore walked onto a step whose every destination-naming
 *   control was hidden, and sorted clips into silence.
 */
describe("the clips step says where the clips are going", () => {
  const walkToClips = async (user: ReturnType<typeof userEvent.setup>) => {
    await enter(user, "Plan", "Many at once");
    await user.click(advance()); // videos → reference
    await user.click(advance()); // reference → clips
    expect(heading()).toBe("Sort your clips into videos");
  };

  it("names the assigned editor and how many videos reach them", async () => {
    const user = userEvent.setup();
    await walkToClips(user);

    // Nothing sorted yet: it must say that rather than promise a hand-off.
    expect(
      screen.getByTestId("composer-batch-handoff-summary").textContent,
    ).toContain("Nothing is assigned yet");
    // And the assigned-editor rail is the one on screen.
    expect(screen.getByTestId("composer-batch-editor-only").textContent).toBe(
      "Mia",
    );
    expect(screen.queryByTestId("composer-batch-pool-destination")).toBeNull();
  });

  /**
   * ⛳ THE STEP THE OWNER WAS STANDING ON. `allowed` without
   * `hasAssignedEditor` is a REACHABLE state — it is the whole point of the
   * 2026-08-27 ruling — and before this it rendered no editor word anywhere.
   */
  it("a pool-eligible creator with no assignment is told the destination and the cost", async () => {
    access.hasAssignedEditor = false;
    access.editorName = null;
    access.editors = [];
    access.defaultEditorUserId = null;
    access.label = "Send clips to Ripple editors";

    const user = userEvent.setup();
    await walkToClips(user);

    const card = screen.getByTestId("composer-batch-pool-destination");
    expect(card.textContent).toContain("Ripple editors");
    // WHERE the send actually happens today, so the sorting is not a void.
    expect(card.textContent).toContain("Planner");
    // ⛔ READ, NEVER TYPED. The fixture rate is 7, a number the rate table has
    // never charged, so a literal `4` in the component fails here.
    expect(
      screen.getByTestId("composer-batch-pool-cost").textContent,
    ).toContain("7 credits");

    // The assigned-editor rail is absent, not merely disabled: there is no
    // editor to name.
    expect(screen.queryByTestId("composer-batch-editor-only")).toBeNull();
    expect(screen.queryByTestId("composer-batch-handoff-summary")).toBeNull();
  });

  /**
   * SPEC Q8. A creator outside the credit system is never shown a figure, not
   * even a zero — and the destination sentence still has to be there, because
   * it is the part that answers the owner's question.
   */
  it("shows no price to an unmetered creator, but still names the destination", async () => {
    access.hasAssignedEditor = false;
    access.editorName = null;
    access.editors = [];
    access.defaultEditorUserId = null;
    creditBalance.metered = false;

    const user = userEvent.setup();
    await walkToClips(user);

    expect(
      screen.getByTestId("composer-batch-pool-destination").textContent,
    ).toContain("Ripple editors");
    expect(screen.queryByTestId("composer-batch-pool-cost")).toBeNull();
    expect(
      screen.getByTestId("composer-batch-pool-destination").textContent,
    ).not.toMatch(/credit/i);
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

// =========================================================================
/**
 * ⛳ THE REFERENCE STEP IS ON POST TOO — AND IT HAS TO ACTUALLY SAVE.
 *
 * The reference is picked before any row exists, so it is replayed against the
 * row afterwards. That replay lived inline inside `runPlanItem` only, so the
 * POST batch silently discarded every pick: the button showed the reference's
 * title, the creator pressed Schedule, and nothing was ever written. Both paths
 * now call one `attachPendingReference`.
 */
describe("a Post batch saves the reference it was told to", () => {
  const referencePatches = () =>
    fetchMock.mock.calls.filter(
      (c) =>
        String(c[0]).includes("/reference-video") &&
        (c[1] as RequestInit)?.method === "PATCH",
    );

  it("attaches the picked reference to the created post", async () => {
    const user = userEvent.setup();
    await enter(user, "Post", "Many at once");
    await user.click(advance()); // videos -> reference
    await pickReferenceFor(user, "video-1");
    await user.click(advance()); // -> the file step
    fireEvent.change(screen.getByTestId("batch-video-input"), {
      target: { files: [videoFile("a.mp4")] },
    });
    await waitFor(() =>
      expect(screen.getByTestId("batch-queue-when-video-1")).toBeTruthy(),
    );
    await user.click(advance()); // -> caption
    await user.click(advance()); // -> platforms
    // Already ticked on arrival — V2 defaults the Post path to opt-out, so
    // clicking the account here would DESELECT it. See "the Post batch still
    // publishes" above.
    await user.click(advance()); // -> schedule
    await user.click(screen.getByRole("button", { name: /Schedule 1 video/ }));
    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());

    const patches = referencePatches();
    expect(patches).toHaveLength(1);
    // Aimed at the row the create returned, not at some other id.
    expect(String(patches[0]![0])).toBe("/api/posts/post-1/reference-video");
  });

  it("asks for no reference when the creator picked none", async () => {
    const user = userEvent.setup();
    await enter(user, "Post", "Many at once");
    await user.click(advance()); // videos -> reference
    await user.click(advance()); // straight past it -> the file step
    fireEvent.change(screen.getByTestId("batch-video-input"), {
      target: { files: [videoFile("a.mp4")] },
    });
    await waitFor(() =>
      expect(screen.getByTestId("batch-queue-when-video-1")).toBeTruthy(),
    );
    await user.click(advance()); // -> caption
    await user.click(advance()); // -> platforms
    // Already ticked on arrival — V2 defaults the Post path to opt-out, so
    // clicking the account here would DESELECT it. See "the Post batch still
    // publishes" above.
    await user.click(advance()); // -> schedule
    await user.click(screen.getByRole("button", { name: /Schedule 1 video/ }));
    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());

    expect(referencePatches()).toHaveLength(0);
  });
});

 it("journey11: abandoning Post → Many at once before attaching footage creates no planner rows", async () => {
  const user = userEvent.setup();
  await enter(user, "Post", "Many at once");
  await user.click(advance());
  expect(fetchMock.mock.calls.filter((call) =>
    /^\/api\/posts(?:\/|$)/.test(String(call[0])) &&
    ["POST", "PATCH", "PUT"].includes((call[1] as RequestInit | undefined)?.method ?? "GET")
  )).toHaveLength(0);
 });
