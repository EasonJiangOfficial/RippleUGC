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
  editorName: "Mia",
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
  DateTimePicker: () => <div data-testid="datetime-picker" />,
}));
vi.mock("@/components/posts/TikTokPostSettings", () => ({
  TikTokPostSettings: () => <div data-testid="tiktok-settings" />,
  DEFAULT_TIKTOK_SETTINGS: { privacyLevel: "PUBLIC_TO_EVERYONE" },
  isTikTokSettingsValid: () => true,
}));
vi.mock("@/components/posts/YouTubePostSettings", () => ({
  YouTubePostSettings: () => <div data-testid="youtube-settings" />,
  DEFAULT_YOUTUBE_SETTINGS: { title: "" },
  isYouTubeSettingsValid: () => true,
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

const heading = () =>
  screen.getByRole("heading", { level: 2 }).textContent?.trim();
const advance = () =>
  screen.getByRole("button", { name: /Continue|Schedule|Send/ });

/** Give one planned video a reference, through the composer's own controls. */
async function pickReferenceFor(
  user: ReturnType<typeof userEvent.setup>,
  ref: string,
) {
  await user.click(screen.getByTestId(`composer-pick-reference-${ref}`));
  await user.click(screen.getByTestId("stub-pick-reference"));
}

const videoFile = (name: string) =>
  new File(["x"], name, { type: "video/mp4" });

/**
 * ⛳ THE PLAN BATCH ASKS HOW MANY, AGAIN — owner, 2026-08-23: *"also add back
 * the how many videos step toward the beggining so then each video allows me to
 * attach a refernce video"*. It was removed as a duplicate of "+ New video" and
 * brought back for a reason that did not exist then: each planned video now
 * carries its own campaign and its own reference, and there is nothing to offer
 * those on until the videos exist.
 *
 * The Post batch still does not ask: there the files ARE the posts.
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
  if (path === "Plan" && count === "Many at once") {
    fireEvent.change(screen.getByLabelText("How many videos?"), {
      target: { value: String(Math.max(2, planned)) },
    });
    await user.click(screen.getByTestId("composer-plan-count-continue"));
  }
}

/**
 * Plan -> Many at once -> `planned` videos -> standing on `clips`.
 *
 * ⚠️ THE COUNT SCREEN CLAMPS TO 2, so a walk that wants exactly ONE planned
 * video asks for two and deletes one on the board. That is the only way a
 * creator gets to one as well, which is what makes it the right fixture.
 */
async function toClips(
  user: ReturnType<typeof userEvent.setup>,
  planned = 1,
) {
  await enter(user, "Plan", "Many at once", Math.max(2, planned));
  // This fixture has ONE campaign, so the campaign step is dropped and the
  // count screen leads straight to `clips`. Guarded rather than assumed: the
  // flow's LENGTH is data-dependent and nothing may hard-code it.
  if (heading() === "Which campaign is this for?") await user.click(advance());
  for (let i = 2; i > planned; i -= 1) {
    await user.click(screen.getByRole("button", { name: /Delete video 2/ }));
  }
}

/** ...and one step further, standing on `finished`. */
async function toFinished(
  user: ReturnType<typeof userEvent.setup>,
  planned = 1,
  withEditor = true,
) {
  if (!withEditor) {
    // A creator with no editor has NO clips step at all, so the campaign leads
    // straight here.
    await enter(user, "Plan", "Many at once", Math.max(2, planned));
    if (heading() === "Which campaign is this for?") await user.click(advance());
    // No clips step for them, so the finished step's own control is the one
    // that trims the list.
    for (let i = 2; i > planned; i -= 1) {
      await user.click(
        screen.getByRole("button", { name: /Take video 2 off the plan/ }),
      );
    }
    return;
  }
  await toClips(user, planned);
  await user.click(advance());
}

/** ...and one step further again, standing on `reference` — the per-video
 *  campaign + reference blocks. */
async function toReference(
  user: ReturnType<typeof userEvent.setup>,
  planned = 1,
  withEditor = true,
) {
  await toFinished(user, planned, withEditor);
  await user.click(advance());
}

// ═══════════════════════════════════════════════════════════════════════════
describe("the count screen is on BOTH paths", () => {
  it("Post asks how many", async () => {
    const user = userEvent.setup();
    renderComposer();
    await user.click(screen.getByRole("button", { name: /^Post/ }));
    expect(heading()).toBe("How many are you posting?");
    expect(screen.getByRole("button", { name: /^Just one/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Many at once/ })).toBeTruthy();
  });

  it("Plan asks how many", async () => {
    const user = userEvent.setup();
    renderComposer();
    await user.click(screen.getByRole("button", { name: /^Plan/ }));
    expect(heading()).toBe("How many are you planning?");
    expect(screen.getByRole("button", { name: /^Just one/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Many at once/ })).toBeTruthy();
  });

  /**
   * ⛳ NO NUMBER IS ASKED FOR.
   *
   * ⚠️ RETARGETED, AND THE RETARGET IS THE OWNER'S SECOND RULING. A number
   * field was tried here to fix the block they hit (*"If it's disabled I should
   * be able to continue"*) and rejected: *"dont make me choose how many videos
   * at this step if the user needs more videos they'll just add more at this
   * step... or this step"*. Both material steps already carry "+ New video", so
   * the question duplicated a control two steps later and forced a decision
   * before the creator could know the answer.
   *
   * The batch starts at ONE instead, which answers the same zero-video problem
   * with no question at all.
   */
  it("the Plan batch answer asks how many, and the answer seeds the list", async () => {
    const user = userEvent.setup();
    renderComposer();
    await user.click(screen.getByRole("button", { name: /^Plan/ }));
    await user.click(screen.getByRole("button", { name: /^Many at once/ }));

    const field = screen.getByLabelText("How many videos?") as HTMLInputElement;
    expect(field.type).toBe("number");
    // Bounded by the hand-off ceiling for a creator who HAS an editor, so the
    // count can never plan more videos than the clips step can organise.
    expect(field.max).toBe("10");
    // It says what the number is FOR — the reason it came back.
    expect(document.body.textContent).toContain(
      "Each one gets its own campaign, reference and time.",
    );

    fireEvent.change(field, { target: { value: "4" } });
    await user.click(screen.getByTestId("composer-plan-count-continue"));
    for (const n of [1, 2, 3, 4]) {
      expect(screen.getByTestId(`batch-video-video-${n}`)).toBeTruthy();
    }
    expect(screen.queryByTestId("batch-video-video-5")).toBeNull();
  });

  it("the Post batch answer still does not ask — the files are the posts", async () => {
    const user = userEvent.setup();
    renderComposer();
    await user.click(screen.getByRole("button", { name: /^Post/ }));
    await user.click(screen.getByRole("button", { name: /^Many at once/ }));
    expect(screen.queryByLabelText("How many videos?")).toBeNull();
    expect(heading()).toBe("Add your videos");
  });

  it('"+ New video" on EITHER material step grows the list', async () => {
    const user = userEvent.setup();
    await toClips(user, 3);
    for (const n of [1, 2, 3]) {
      expect(screen.getByTestId(`batch-video-video-${n}`)).toBeTruthy();
    }

    await user.click(advance()); // -> finished
    // The SAME videos, under the same names, on the next step.
    for (const n of [1, 2, 3]) {
      expect(screen.getByTestId(`batch-finished-video-${n}`)).toBeTruthy();
    }
    await user.click(screen.getByTestId("batch-finished-new-video"));
    expect(screen.getByTestId("batch-finished-video-4")).toBeTruthy();
  });

  it("Back from the count screen returns to the fork", async () => {
    const user = userEvent.setup();
    renderComposer();
    await user.click(screen.getByRole("button", { name: /^Plan/ }));
    await user.click(screen.getByRole("button", { name: /Back/ }));
    expect(heading()).toBe("What are you making?");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('"Just one" is today\'s flow, unchanged', () => {
  it("Post lands on the single uploader, with no batch surface anywhere", async () => {
    const user = userEvent.setup();
    await enter(user, "Post", "Just one");
    expect(heading()).toBe("Add your video");
    expect(screen.getByTestId("composer-final-video-area")).toBeTruthy();
    expect(screen.queryByTestId("batch-video-queue")).toBeNull();
    expect(screen.queryByTestId("batch-organise")).toBeNull();
  });

  it("Plan lands on the clips step, with no organiser", async () => {
    // ⚠️ NOT the reference step any more: it moved behind both material steps
    // on 2026-08-23. The single flow rides the same order and still SHOWS the
    // reference step, which is what keeps Inspiration on the walked path.
    const user = userEvent.setup();
    await enter(user, "Plan", "Just one");
    expect(heading()).toBe("Clips for your editor");
    expect(screen.queryByTestId("batch-organise")).toBeNull();
    // The single flow's clips step mounts the hand-off panel, whose own
    // "Send clips" button also matches the nav regex — walk by the exact name.
    const next = () => screen.getByRole("button", { name: /^Continue$/ });
    await user.click(next()); // -> finished
    await user.click(next()); // -> reference
    expect(heading()).toBe("Start from a reference");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('"Many at once" opens the right screen per path', () => {
  it("Post opens the queue of finished videos", async () => {
    const user = userEvent.setup();
    await enter(user, "Post", "Many at once");
    expect(heading()).toBe("Add your videos");
    expect(screen.getByTestId("batch-video-queue")).toBeTruthy();
    // The single uploader is NOT also on screen — one control per decision.
    expect(screen.queryByTestId("composer-final-video-area")).toBeNull();
  });

  it("Plan opens the organiser board, already holding the videos that were asked for", async () => {
    const user = userEvent.setup();
    await toClips(user, 3);
    expect(heading()).toBe("Sort your clips into videos");
    expect(screen.getByTestId("batch-organise")).toBeTruthy();
    expect(screen.queryByTestId("clips-handoff-panel")).toBeNull();
    // ⛳ THE BOARD IS NOT EMPTY. The count screen made these, so there is
    // nothing to build before the step can be walked past.
    expect(screen.getByTestId("batch-video-video-3")).toBeTruthy();
    expect(screen.queryByTestId("batch-organise-empty")).toBeNull();
  });

  /**
   * ⛳ TWO STEPS, NOT ONE STEP WITH A TOGGLE. Owner, 2026-08-23: *"have two
   * separate steps for uploading clips for sending to the editor for the video
   * and then also a final video upload. They should not be a part of the same
   * step. Both of them should be there though and both of them should be
   * optional."*
   */
  it("Plan walks clips THEN finished videos, and the toggle rides the clips step", async () => {
    const user = userEvent.setup();
    await toClips(user);
    expect(heading()).toBe("Sort your clips into videos");
    // Owner: *"for this step I already told you mutliple times there should be
    // a toggle for auto editing turn it on by defualt"*.
    expect(screen.getByTestId("composer-batch-auto-editing")).toBeTruthy();

    await user.click(advance());
    expect(heading()).toBe("Videos that are already finished");
    expect(screen.getByTestId("batch-finished")).toBeTruthy();
    expect(screen.queryByTestId("batch-organise")).toBeNull();
    // ⛳ THE TOGGLE BELONGS TO THE CLIPS STEP ONLY. Nothing on this step goes
    // to an editor, so a switch about editors here would be noise.
    expect(screen.queryByTestId("composer-batch-auto-editing")).toBeNull();

    // ⛳ AND THE PER-VIDEO SET-UP FOLLOWS BOTH, which is what makes "a
    // reference is required when this video goes to an editor" decidable on
    // the step that enforces it.
    await user.click(advance());
    expect(heading()).toBe("Set up each video");
    expect(screen.getByTestId("composer-video-setup")).toBeTruthy();

    await user.click(advance());
    expect(heading()).toBe("What does this post say?");
  });

  /** Both of them say it in the first five words, before anyone goes hunting
   *  for files they do not have. */
  it("both material steps say plainly that they can be skipped", async () => {
    const user = userEvent.setup();
    await toClips(user);
    expect(document.body.textContent).toContain(
      "Optional, so you can skip this. Drop everything you shot",
    );
    await user.click(advance());
    expect(document.body.textContent).toContain(
      "Optional, so you can skip this. Add the cuts that are already done.",
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the organiser: one clip, one video", () => {
  async function toOrganiser(
    user: ReturnType<typeof userEvent.setup>,
    planned = 2,
  ) {
    await toClips(user, planned);
    const input = screen.getByTestId("batch-organise-input");
    fireEvent.change(input, {
      target: { files: [videoFile("a.mp4"), videoFile("b.mp4")] },
    });
  }

  it("dropped files land unassigned, and every planned video starts empty", async () => {
    const user = userEvent.setup();
    await toOrganiser(user);
    expect(screen.getByTestId("batch-unassigned").textContent).toContain(
      "2 of 2",
    );
    // ⚠️ RETARGETED, NOT WEAKENED. This used to assert the board's EMPTY state
    // and then press "New video" to make the first one. The count screen makes
    // them now, so the empty state is unreachable in a batch and what has to
    // be true instead is that the planned videos are there and unfilled.
    expect(screen.getByTestId("batch-video-video-1").textContent).toContain(
      "Nothing in this one yet",
    );
    expect(screen.getByTestId("batch-video-video-2").textContent).toContain(
      "Nothing in this one yet",
    );

    // "New video" still plans one more, on top of the count.
    await user.click(screen.getByTestId("batch-organise-new-video"));
    expect(screen.getByTestId("batch-video-video-3").textContent).toContain(
      "Nothing in this one yet",
    );
  });

  it("a clip assigned to a second video leaves the first", async () => {
    const user = userEvent.setup();
    await toOrganiser(user);

    const select = () =>
      screen.getByTestId("batch-assign-staged-1") as HTMLSelectElement;
    fireEvent.change(select(), { target: { value: "video-1" } });
    expect(screen.getByTestId("batch-video-video-1").textContent).toContain(
      "a.mp4",
    );

    fireEvent.change(select(), { target: { value: "video-2" } });
    // ⛳ It MOVED. It is not in both.
    expect(
      screen.getByTestId("batch-video-video-1").textContent,
    ).not.toContain("a.mp4");
    expect(screen.getByTestId("batch-video-video-2").textContent).toContain(
      "a.mp4",
    );
    // And the pile lost it exactly once.
    expect(screen.getByTestId("batch-unassigned").textContent).toContain(
      "1 of 2",
    );
  });

  it("deleting a video returns its material to the pile", async () => {
    const user = userEvent.setup();
    await toOrganiser(user);
    fireEvent.change(screen.getByTestId("batch-assign-staged-1"), {
      target: { value: "video-1" },
    });
    expect(screen.getByTestId("batch-unassigned").textContent).toContain(
      "1 of 2",
    );

    await user.click(screen.getByRole("button", { name: /Delete video 1/ }));
    expect(screen.getByTestId("batch-unassigned").textContent).toContain(
      "2 of 2",
    );
  });

  /**
   * ⛳ NEVER DOWN TO ZERO, and that is what keeps Continue unblocked.
   *
   * The board IS the batch, so an empty board is a batch of nothing — the exact
   * state the count screen exists to make impossible. A control you cannot
   * press beats a gate you can walk into and then have to read your way out of.
   */
  it("the last planned video cannot be deleted", async () => {
    const user = userEvent.setup();
    await toOrganiser(user);
    await user.click(screen.getByRole("button", { name: /Delete video 2/ }));
    expect(screen.queryByTestId("batch-video-video-2")).toBeNull();

    await user.click(screen.getByRole("button", { name: /Delete video 1/ }));
    // Still there, and Continue is still live.
    expect(screen.getByTestId("batch-video-video-1")).toBeTruthy();
    expect(screen.queryByTestId("batch-organise-blocked")).toBeNull();
    expect(advance()).not.toBeDisabled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ the whole batch is refused as ONE thing, before anything exists", () => {
  /**
   * ⚠️ RETARGETED 2026-08-23, NOT WEAKENED. This asserted that a video with no
   * clips in it BLOCKED the step ("no clips in it", Continue disabled). That
   * gate is gone — it is the one that split the batch feature into two cards
   * and made the owner ask for one of them to be deleted. The same board must
   * now go THROUGH, and the two things this test really guards are unchanged
   * and still asserted: one sentence rather than one per video, and nothing
   * created on the way past. The refusal it used to prove is proved on a rule
   * that still exists (the day cap) in the very next test.
   */
  it("a video with no clips in it no longer blocks the step", async () => {
    const user = userEvent.setup();
    await toClips(user, 2);
    fireEvent.change(screen.getByTestId("batch-organise-input"), {
      target: { files: [videoFile("a.mp4")] },
    });
    fireEvent.change(screen.getByTestId("batch-assign-staged-1"), {
      target: { value: "video-1" },
    });

    // video-2 is empty and that is now a planned video, not a mistake.
    expect(screen.queryByTestId("batch-organise-blocked")).toBeNull();
    expect((advance() as HTMLButtonElement).disabled).toBe(false);
    expect(document.body.textContent).not.toContain("no clips in it");
    // ⛳ Still nothing created just by standing on the step.
    expect(
      fetchMock.mock.calls.filter((c) => String(c[0]).includes("/api/posts")),
    ).toHaveLength(0);
  });

  it("the day cap refuses the batch as a whole, quoting both numbers", async () => {
    access.remainingPostsToday = 1;
    const user = userEvent.setup();
    await enter(user, "Post", "Many at once");
    fireEvent.change(screen.getByTestId("batch-video-input"), {
      target: { files: [videoFile("a.mp4"), videoFile("b.mp4")] },
    });
    await waitFor(() =>
      expect(screen.getByTestId("batch-queue-blocked").textContent).toContain(
        "this batch has 2",
      ),
    );
    expect((advance() as HTMLButtonElement).disabled).toBe(true);
  });

  it("an empty Post batch cannot continue", async () => {
    const user = userEvent.setup();
    await enter(user, "Post", "Many at once");
    expect(screen.getByTestId("batch-queue-blocked").textContent).toContain(
      "Add at least one video",
    );
    expect((advance() as HTMLButtonElement).disabled).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the Post batch run", () => {
  it("creates one post per video, spaced out, and reports every outcome", async () => {
    const user = userEvent.setup();
    await enter(user, "Post", "Many at once");
    fireEvent.change(screen.getByTestId("batch-video-input"), {
      target: { files: [videoFile("a.mp4"), videoFile("b.mp4")] },
    });
    await waitFor(() =>
      expect(screen.getByTestId("batch-queue-when-queued-2")).toBeTruthy(),
    );

    await user.click(advance()); // → caption
    await user.click(advance()); // → platforms
    await user.click(screen.getByRole("button", { name: /@sunnyhaul/ }));
    await user.click(advance()); // → schedule
    expect(heading()).toBe("When should they go out?");

    await user.click(screen.getByRole("button", { name: /Schedule 2 videos/ }));

    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());
    const creates = fetchMock.mock.calls.filter(
      (c) => String(c[0]) === "/api/posts" && (c[1] as RequestInit)?.method === "POST",
    );
    expect(creates).toHaveLength(2);
    const bodies = creates.map(
      (c) => JSON.parse(String((c[1] as RequestInit).body)) as Record<string, unknown>,
    );
    expect(bodies.map((b) => b.videoId)).toEqual(["vid-1", "vid-2"]);
    // ⛳ SPACED. The default gap is a day, and slot 2 is a day after slot 1.
    const gap =
      new Date(String(bodies[1].scheduledAt)).getTime() -
      new Date(String(bodies[0].scheduledAt)).getTime();
    expect(gap).toBe(24 * 3_600_000);
    // No editor is involved in a batch of finished videos.
    expect(screen.getByTestId("batch-results-line").textContent).toContain(
      "in your planner",
    );
  });

  it("a refused item is reported on its own row and does not stop the rest", async () => {
    let call = 0;
    fetchMock.mockImplementation(async (url: unknown) => {
      if (String(url) === "/api/posts") {
        call += 1;
        if (call === 1) {
          return {
            ok: false,
            status: 400,
            json: async () => ({ error: "That video is still processing." }),
            text: async () =>
              JSON.stringify({ error: "That video is still processing." }),
          };
        }
      }
      return {
        ok: true,
        status: 201,
        json: async () => ({ id: "post-1" }),
        text: async () => JSON.stringify({ id: "post-1" }),
      };
    });

    const user = userEvent.setup();
    await enter(user, "Post", "Many at once");
    fireEvent.change(screen.getByTestId("batch-video-input"), {
      target: { files: [videoFile("a.mp4"), videoFile("b.mp4")] },
    });
    await waitFor(() =>
      expect(screen.getByTestId("batch-queue-when-queued-2")).toBeTruthy(),
    );
    await user.click(advance());
    await user.click(advance());
    await user.click(screen.getByRole("button", { name: /@sunnyhaul/ }));
    await user.click(advance());
    await user.click(screen.getByRole("button", { name: /Schedule 2 videos/ }));

    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());
    expect(screen.getByTestId("batch-result-queued-1").textContent).toContain(
      "still processing",
    );
    expect(screen.getByTestId("batch-results-line").textContent).toContain(
      "1 of 2",
    );
    // A server RULE is not retryable: it re-fails identically until something
    // changes, so no button promises otherwise.
    expect(screen.queryByTestId("batch-results-retry")).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the Plan batch run", () => {
  it("creates one planned video per board video, uploads its clips, and hands the batch off", async () => {
    const user = userEvent.setup();
    await toClips(user, 2);
    fireEvent.change(screen.getByTestId("batch-organise-input"), {
      target: { files: [videoFile("a.mp4"), videoFile("b.mp4")] },
    });
    fireEvent.change(screen.getByTestId("batch-assign-staged-1"), {
      target: { value: "video-1" },
    });
    fireEvent.change(screen.getByTestId("batch-assign-staged-2"), {
      target: { value: "video-2" },
    });

    await user.click(advance()); // → finished
    await user.click(advance()); // → reference
    // ⛳ BOTH ARE GOING TO THE EDITOR, so both are held until they have one.
    expect(advance()).toBeDisabled();
    expect(document.body.textContent).toContain("needs a reference");
    await pickReferenceFor(user, "video-1");
    await pickReferenceFor(user, "video-2");
    expect(advance()).not.toBeDisabled();

    await user.click(advance()); // → caption
    await user.click(advance()); // → platforms
    await user.click(screen.getByRole("button", { name: /@sunnyhaul/ }));
    await user.click(advance()); // → schedule
    // Every video is going to the editor, so the button may name them.
    await user.click(screen.getByRole("button", { name: /Send 2 videos to Mia/ }));

    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());
    expect(uploadEditAssetFile).toHaveBeenCalledTimes(2);
    const handoff = fetchMock.mock.calls.filter((c) =>
      String((c[1] as RequestInit)?.body ?? "").includes("HAND_OFF"),
    );
    expect(handoff).toHaveLength(2);
    expect(screen.getByTestId("batch-results-line").textContent).toContain(
      "sent to your editor",
    );
  });

  /**
   * ⛳ THE MIX THE TWO STEPS EXIST FOR, END TO END.
   *
   * Owner, 2026-08-23: two separate steps, both optional, both always there.
   * One toggle could only ever answer for the WHOLE batch, so this — clips on
   * one video, a finished cut on another, a third still to film — was not
   * expressible before the split. This is the case that proves it is now.
   */
  it("⛳ one video with clips, one already cut, one still to film", async () => {
    const user = userEvent.setup();
    await toClips(user, 3);
    fireEvent.change(screen.getByTestId("batch-organise-input"), {
      target: { files: [videoFile("raw.mp4")] },
    });
    fireEvent.change(screen.getByTestId("batch-assign-staged-1"), {
      target: { value: "video-1" },
    });

    await user.click(advance()); // → finished
    fireEvent.change(screen.getByTestId("batch-finished-file-input"), {
      target: { files: [videoFile("done.mp4")] },
    });
    // ⛳ IT SKIPPED video-1. That one already carries clips and is going to
    // the editor, so it is not an empty slot; the cut landed on video-2.
    expect(screen.getByTestId("batch-finished-video-1").textContent).toContain(
      "Nothing added yet",
    );
    expect(screen.getByTestId("batch-finished-video-2").textContent).toContain(
      "done.mp4",
    );
    expect(screen.getByTestId("batch-finished-video-3").textContent).toContain(
      "Nothing added yet",
    );

    await user.click(advance()); // → reference
    // ⛳ ONLY video-1 IS GOING TO THE EDITOR. The other two are held by
    // nothing: one carries a finished cut, one carries nothing at all.
    expect(
      screen.getByTestId("composer-reference-required-video-1"),
    ).toBeTruthy();
    expect(
      screen.queryByTestId("composer-reference-required-video-2"),
    ).toBeNull();
    expect(
      screen.queryByTestId("composer-reference-required-video-3"),
    ).toBeNull();
    await pickReferenceFor(user, "video-1");

    await user.click(advance()); // → caption
    await user.click(advance()); // → platforms
    await user.click(advance()); // → schedule
    // A MIXED batch never promises the editor on the button: only some of
    // these are going there.
    expect(advance().textContent).toContain("Schedule 3 videos");
    await user.click(advance());

    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());
    const items = fetchMock.mock.calls
      .filter((c) => String(c[0]) === "/api/posts/batch-plan")
      .map((c) => JSON.parse(String((c[1] as RequestInit).body)).items[0]);
    expect(items).toHaveLength(3);
    // The finished cut became a real videoId on its row; the other two did not.
    expect(items.filter((i) => i.videoId !== undefined)).toHaveLength(1);
    // Exactly ONE video had clips, so exactly one hand-off.
    expect(
      fetchMock.mock.calls.filter((c) =>
        String((c[1] as RequestInit)?.body ?? "").includes("HAND_OFF"),
      ),
    ).toHaveLength(1);
    expect(uploadEditAssetFile).toHaveBeenCalledTimes(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛳ ONE BATCH ANSWER, AND THE MATERIAL STEP IS OPTIONAL.
 *
 * Owner, 2026-08-23: *"for batching flow dont make the person uplaod a videos
 * or a video … for batching combine those 2 options of having vids vs not"*.
 *
 * The Plan count screen carried a third card, "Videos I already have", which
 * existed only because "Many at once" REFUSED to continue until every video on
 * the board had a clip in it. Remove that gate and the two answers are one
 * flow, so the card is gone and the count screen is back to two answers on
 * both paths.
 *
 * What must still be true after the merge — each of these was a capability of
 * one of the two cards, and losing either is the failure this block guards:
 *
 *   from "Many at once"          the organiser, the matcher, the editor hand-off
 *   from "Videos I already have" rows created with NO caption and NO accounts
 *   new                          rows created with NOTHING attached at all
 */
describe("the merged batch answer: material is optional", () => {
  it("the Plan count screen is back to two answers", async () => {
    const user = userEvent.setup();
    renderComposer();
    await user.click(screen.getByRole("button", { name: /^Plan/ }));

    expect(screen.getByRole("button", { name: /^Just one/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Many at once/ })).toBeTruthy();
    // The card whose only reason for existing was the mandatory upload.
    expect(
      screen.queryByRole("button", { name: /^Finished videos/ }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^Videos I already have/ }),
    ).toBeNull();
  });

  /**
   * ⚠️ THE EXACT WORDS, PINNED. The count screen asks ONE question ("how
   * many?") and the two cards must answer only that. The third card was
   * deleted because its answer was really "which kind", and a screen that
   * mixes two questions is the screen the owner could not read.
   *
   * The Plan subtitle now has to cover BOTH old answers, so it says the
   * footage is optional. Loosening this to a substring re-opens the defect.
   */
  it("the two cards say how many, and the batch card says footage is optional", async () => {
    const user = userEvent.setup();
    renderComposer();
    await user.click(screen.getByRole("button", { name: /^Plan/ }));

    expect(screen.getByRole("button", { name: /^Just one/ }).textContent).toBe(
      "Just oneOne video, step by step",
    );
    expect(
      screen.getByRole("button", { name: /^Many at once/ }).textContent,
).toBe(
      "Many at onceSeveral videos in one go. Add the footage now, later, or never.",
    );
  });

  it("the Post count screen keeps its own 'Many at once' wording", async () => {
    const user = userEvent.setup();
    renderComposer();
    await user.click(screen.getByRole("button", { name: /^Post/ }));
    expect(
      screen.getByRole("button", { name: /^Many at once/ }).textContent,
    ).toBe("Many at onceUpload finished videos and space them out");
  });

  /**
   * ⛳ THE GATE THAT CAUSED THE WHOLE CONFUSION, GONE FROM THE SCREEN.
   * Three empty rows, nothing uploaded, and Continue works.
   */
  it("Continue is not blocked on EITHER material step when nothing has been added", async () => {
    const user = userEvent.setup();
    await toClips(user, 3);

    expect(screen.getByTestId("batch-video-video-3")).toBeTruthy();
    expect(screen.queryByTestId("batch-organise-blocked")).toBeNull();
    expect(advance()).not.toBeDisabled();

    await user.click(advance()); // → finished
    expect(screen.queryByTestId("batch-finished-blocked")).toBeNull();
    expect(advance()).not.toBeDisabled();
    // ⛳ AND THE SENTENCE THAT USED TO DISABLE IT IS GONE FROM THE WHOLE FLOW.
    expect(document.body.textContent).not.toContain(
      "Add at least one video, or make a row",
    );
  });

  /**
   * ⛳ THE AUTO-EDITING STEP, ON BY DEFAULT. Owner: *"add auto editing step too
   * with a toggle thats on by defualt"* and *"it's on single one already but
   * not on batch for some reason"*.
   */
  /**
   * ⛳ AUTO EDITING, ON BY DEFAULT, AND OFF MEANS SOMETHING.
   *
   * Owner: *"add auto editing step too with a toggle thats on by defualt"*,
   * then *"for this step I already told you mutliple times there should be a
   * toggle for auto editing turn it on by defualt but allow the user to turn
   * it off"*.
   *
   * ⚠️ IT NO LONGER PICKS WHICH BODY RENDERS — that was its old job and the
   * split took it. What it decides now is the hand-off, and OFF is not
   * cosmetic: the clips still upload and still sit on the planned video, and
   * only `PATCH { footageAction: "HAND_OFF" }` is skipped. The copy says so,
   * and the run is asserted below.
   */
  it("the clips step carries a Send-to-editor toggle, ON by default", async () => {
    const user = userEvent.setup();
    await toClips(user);

    const toggle = screen.getByTestId("composer-batch-auto-editing");
    expect(toggle.getAttribute("role")).toBe("switch");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    // Named, so the creator knows WHO before they leave it on.
    expect(screen.getByText("Send these clips to Mia")).toBeTruthy();
    expect(document.body.textContent).toContain(
      "On: every video that has clips on it goes to your editor.",
    );

    // OFF says what it keeps, not only what it stops.
    await user.click(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(document.body.textContent).toContain(
      "Off: your clips still upload and stay on these videos in your planner.",
    );
    // The organiser is untouched by it: this is not a body switch any more.
    expect(screen.getByTestId("batch-organise")).toBeTruthy();
    // And it never blocks, in either position.
    expect(advance()).not.toBeDisabled();
  });

  /**
   * ⛳ THE EDITOR SELECTOR. Owner: *"also why is there no editor selector"* —
   * the single-video clips step had one and the split lost it. Same source of
   * truth (`useSendClipsAccess`), never a second list.
   */
  it("names the editor, and offers a picker only when there is a choice", async () => {
    const user = userEvent.setup();
    await toClips(user);

    // ONE assigned editor is not a choice, but the creator still must not have
    // to guess where their clips are going.
    expect(screen.getByTestId("composer-batch-editor-only").textContent).toBe(
      "Mia",
    );
    expect(screen.queryByTestId("composer-batch-editor-picker")).toBeNull();

    // Picking an editor for clips that are not being sent is noise.
    await user.click(screen.getByTestId("composer-batch-auto-editing"));
    expect(screen.queryByTestId("composer-batch-editor-only")).toBeNull();
    expect(screen.queryByTestId("composer-batch-editor-picker")).toBeNull();
  });

  it("offers a real picker to a creator with several editors, and sends to the one picked", async () => {
    access.editors = [
      { userId: "u-mia", name: "Mia" },
      { userId: "u-theo", name: "Theo" },
    ] as typeof access.editors;
    access.defaultEditorUserId = "u-mia";

    const user = userEvent.setup();
    await toClips(user);
    const picker = screen.getByTestId(
      "composer-batch-editor-picker",
    ) as HTMLSelectElement;
    expect(picker.value).toBe("u-mia");
    fireEvent.change(picker, { target: { value: "u-theo" } });

    fireEvent.change(screen.getByTestId("batch-organise-input"), {
      target: { files: [videoFile("a.mp4")] },
    });
    fireEvent.change(screen.getByTestId("batch-assign-staged-1"), {
      target: { value: "video-1" },
    });
    await user.click(advance()); // -> finished
    await user.click(advance()); // -> reference
    await pickReferenceFor(user, "video-1");
    await user.click(advance()); // -> caption
    await user.click(advance()); // -> platforms
    await user.click(advance()); // -> schedule
    await user.click(advance()); // submit
    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());

    // ⛳ THE EDITOR THE CREATOR PICKED reaches the server, not the default.
    const handoff = fetchMock.mock.calls.filter((c) =>
      String((c[1] as RequestInit)?.body ?? "").includes("HAND_OFF"),
    );
    expect(handoff).toHaveLength(1);
    expect(
      JSON.parse(String((handoff[0]![1] as RequestInit).body))
        .handOffEditorUserId,
    ).toBe("u-theo");
  });

  /**
   * ⛳ OFF IS NOT COSMETIC, AND IT IS NOT DESTRUCTIVE. The clips upload and
   * attach exactly as they do with it on; only the hand-off is skipped.
   */
  it("auto editing OFF still uploads and attaches the clips, and hands nothing off", async () => {
    const user = userEvent.setup();
    await toClips(user);
    await user.click(screen.getByTestId("composer-batch-auto-editing")); // OFF

    fireEvent.change(screen.getByTestId("batch-organise-input"), {
      target: { files: [videoFile("a.mp4")] },
    });
    fireEvent.change(screen.getByTestId("batch-assign-staged-1"), {
      target: { value: "video-1" },
    });
    await user.click(advance()); // -> finished
    await user.click(advance()); // -> reference
    await user.click(advance()); // -> caption
    await user.click(advance()); // -> platforms
    await user.click(advance()); // -> schedule
    await user.click(advance()); // submit
    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());

    // The clip DID upload and attach to the planned video…
    expect(uploadEditAssetFile).toHaveBeenCalledTimes(1);
    // …and nothing was handed to anyone.
    expect(
      fetchMock.mock.calls.filter((c) =>
        String((c[1] as RequestInit)?.body ?? "").includes("HAND_OFF"),
      ),
    ).toHaveLength(0);
  });

  /**
   * ⚠️ CAUGHT BY LOOKING AT IT, NOT BY A TEST — which is why it now has one.
   *
   * `BatchSourceScreen` came from the retired third card, where it was a whole
   * SCREEN and printed its own heading. Reused as a step BODY it printed that
   * heading a second time, directly under the composer's, so the merged
   * material step said "Add the videos you want to plan" twice. Its old
   * subtitle was wrong there too: inside the merged flow the caption and the
   * accounts are collected on their own steps two screens later, not "on the
   * row afterwards".
   */
  it("the finished-video body prints the step heading once, not twice", async () => {
    const user = userEvent.setup();
    await toFinished(user);

    expect(heading()).toBe("Videos that are already finished");
    expect(
      screen.getAllByText("Videos that are already finished"),
    ).toHaveLength(1);
    // The sentence that was only ever true when this screen owned its own
    // navigation. It never belonged inside the step machine.
    expect(document.body.textContent).not.toContain(
      "pick the accounts on the row afterwards",
    );
    // The staging control itself is still there.
    expect(screen.getByTestId("batch-finished")).toBeTruthy();
    // One Back and one Continue, never two of either.
    expect(screen.getAllByRole("button", { name: /^Continue$/ })).toHaveLength(1);
  });

  /**
   * ⚠️ THE STANDING RULE. Owner: *"make sure if theres no editors assigned to
   * creators htey dont see a place to submit clips for videos to be edited
   * across all surfaces"*. No editor means no toggle and no matcher — not a
   * disabled toggle, and not a matcher that quietly sends nowhere.
   */
  it("a creator with no editor sees no clips hand-off anywhere in the batch", async () => {
    access.allowed = false;
    access.hasAssignedEditor = false;
    access.editorName = null as unknown as string;

    const user = userEvent.setup();
    await enter(user, "Plan", "Many at once", 2);

    // ⛳ THE CLIPS STEP IS NOT IN THEIR FLOW AT ALL. The campaign leads straight
    // to the finished-video step, so there is no screen to hide a control on.
    // (This fixture has one campaign, so that step is dropped too and the count
    // screen lands here directly.)
    expect(heading()).toBe("Videos that are already finished");
    expect(screen.queryByTestId("composer-batch-auto-editing")).toBeNull();
    expect(screen.queryByTestId("batch-organise")).toBeNull();
    expect(screen.queryByTestId("clips-handoff-panel")).toBeNull();
    expect(document.body.textContent).not.toMatch(/send .*to (my|your) editor/i);
    expect(document.body.textContent).not.toContain("Clips for your editor");
  });

  /**
   * ⛳ THE #1430 CAPABILITY, INSIDE THE MERGED FLOW: rows with no caption and
   * no accounts. The old third card created these through its own three
   * screens; the merged flow has to create them through the step machine, so
   * the platforms step must not block a batch.
   */
  it("a batch with nothing attached and no accounts still creates the videos", async () => {
    const user = userEvent.setup();
    await toFinished(user, 2);

    await user.click(advance()); // finished -> reference
    await user.click(advance()); // reference -> caption
    await user.click(advance()); // caption -> platforms
    // NOTHING selected here. This is the step that used to make the merge
    // impossible.
    expect(heading()).toBe("Where should they post?");
    // ⛳ AND IT SAYS SO. An enabled Continue on a step that looks required
    // reads as a bug, so the batch hint names the step as optional.
    expect(document.body.textContent).toContain(
      "Optional. Pick the accounts now, or leave it and choose them on each video later.",
    );
    expect(advance()).not.toBeDisabled();
    await user.click(advance()); // platforms -> schedule
    expect(heading()).toBe("When should they go out?");

    await user.click(advance());

    await waitFor(() => {
      // ⛳ THROUGH THE ROUTE THAT CARRIES THE CLAIM, one call per row. The
      // draft route mints a row every time it is asked, so a batch that used
      // it duplicated on a second press — see `batch-double-submit.test.tsx`.
      const planned = fetchMock.mock.calls.filter(
        (c) => String(c[0]) === "/api/posts/batch-plan",
      );
      expect(planned).toHaveLength(2);
      expect(
        fetchMock.mock.calls.filter((c) => String(c[0]) === "/api/posts/draft"),
      ).toHaveLength(0);
    });
    // No clip was staged, so nothing was uploaded for either row.
    expect(uploadEditAssetFile).not.toHaveBeenCalled();
  });

  /**
   * ⚠️ ALL THREE OF THESE WERE FOUND BY RUNNING THE FLOW AGAINST A REAL
   * SERVER, NOT BY READING IT. The merged batch created its rows and then
   * reported every one of them as a failure, in the exact case the owner asked
   * for — nothing attached and no accounts picked.
   */
  it("an accountless batch does not send an empty postToAccountIds", async () => {
    const user = userEvent.setup();
    await toFinished(user, 2);
    await user.click(advance()); // -> reference
    await user.click(advance()); // -> caption
    await user.click(advance()); // -> platforms, NOTHING picked
    await user.click(advance()); // -> schedule
    await user.click(advance()); // submit

    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());
    const patches = fetchMock.mock.calls.filter(
      (c) => (c[1] as RequestInit)?.method === "PATCH",
    );
    expect(patches.length).toBeGreaterThan(0);
    for (const [, init] of patches) {
      const body = JSON.parse(String((init as RequestInit).body));
      // `PATCH /api/posts/[id]` types this `.array().min(1).optional()`, so an
      // empty array is a 400 and the caption never saves. Absent is the shape
      // that means "leave this row's destinations alone".
      expect(body.postToAccountIds).not.toEqual([]);
    }
  });

  /**
   * ⛳ NO CLIPS, NO HAND-OFF. `PATCH { footageAction: "HAND_OFF" }` 409s on a
   * row with nothing attached ("Upload your clips before sending them to your
   * editor."), which turned every planning row in a hand-off batch red.
   */
  it("a video with no clips in it is planned, never handed off", async () => {
    const user = userEvent.setup();
    await toFinished(user, 2);
    await user.click(advance()); // -> reference
    await user.click(advance()); // -> caption
    await user.click(advance()); // -> platforms
    await user.click(screen.getByRole("button", { name: /@sunnyhaul/ }));
    await user.click(advance()); // -> schedule
    await user.click(advance()); // submit

    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());
    expect(
      fetchMock.mock.calls.filter((c) =>
        String((c[1] as RequestInit)?.body ?? "").includes("HAND_OFF"),
      ),
    ).toHaveLength(0);
    // And the screen says what happened, rather than calling a planned row a
    // failure.
    expect(screen.getByTestId("batch-results-line").textContent).toBe(
      "All 2 are in your planner. Add the footage on each one when you have it.",
    );
  });

  /**
   * ⚠️ RETARGETED, AND THE RETARGET IS THE OWNER'S FIX.
   *
   * This asserted the finished-video tray REFUSED an empty batch with *"Add at
   * least one video, or make a row to fill in later"* — the block the owner
   * hit: *"If it's disabled I should be able to continue"*. It was correct at
   * the time: one staged file was one video, so an empty tray really was a
   * batch of zero, and enabling the button would have shipped that.
   *
   * The videos come from the count screen now, so a batch of zero is not
   * reachable and there is nothing left to refuse. What must still be true is
   * the thing the refusal protected: the run never starts with no videos.
   */
  it("the finished step cannot be empty, so it never refuses", async () => {
    const user = userEvent.setup();
    await toFinished(user, 2);

    expect(screen.queryByTestId("batch-finished-blocked")).toBeNull();
    expect(advance()).not.toBeDisabled();
    // The videos are there and named, with nothing added to them.
    expect(screen.getByTestId("batch-finished-video-1").textContent).toContain(
      "Nothing added yet",
    );
    expect(screen.getByTestId("batch-finished-video-2").textContent).toContain(
      "Nothing added yet",
    );
    // The sentence that used to disable Continue is gone from the whole flow.
    expect(document.body.textContent).not.toContain("at least one video");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛳ BOTH MATERIAL STEPS ARE OPTIONAL, FOR EVERY CREATOR.
 *
 * Owner, 2026-08-23: *"Uploading videos and clips for the editor is optional
 * for the planning flow"* and *"Both of them should be there though and both of
 * them should be optional"*.
 *
 * ⚠️ RETARGETED FROM "the finished-video tray can make a row with nothing
 * attached". That block drove the auto-editing toggle OFF to reach a TRAY whose
 * files made the videos, and its whole subject was a control ("New row") that
 * let you make one without a file. Both are gone: the count screen makes the
 * videos, so every one of them starts with nothing attached and there is no
 * control to press. Every capability the block guarded is still asserted here,
 * against the shape that replaced it.
 */
describe("both material steps are optional, and the count is what makes them so", () => {
  /** Walk from wherever we are to submit. */
  async function submit(user: ReturnType<typeof userEvent.setup>) {
    await user.click(advance()); // -> reference
    await user.click(advance()); // -> caption
    await user.click(advance()); // -> platforms
    await user.click(advance()); // -> schedule
    await user.click(advance()); // submit
    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());
  }

  const plannedItems = () =>
    fetchMock.mock.calls
      .filter((c) => String(c[0]) === "/api/posts/batch-plan")
      .map((c) => JSON.parse(String((c[1] as RequestInit).body)).items[0]);

  it("⛳ a plan of two with NOTHING added still creates two planned videos", async () => {
    const user = userEvent.setup();
    await toFinished(user, 2);

    expect(screen.queryByTestId("batch-finished-blocked")).toBeNull();
    expect(advance()).not.toBeDisabled();

    await submit(user);

    const items = plannedItems();
    expect(items).toHaveLength(2);
    // ⛳ NO VIDEO ON EITHER, and no upload was even attempted.
    expect(items.every((i) => i.videoId === undefined)).toBe(true);
    expect(uploadCount).toBe(0);
    expect(uploadEditAssetFile).not.toHaveBeenCalled();
    // One run, two distinct refs — the claim that makes a second press safe.
    const runIds = new Set(
      fetchMock.mock.calls
        .filter((c) => String(c[0]) === "/api/posts/batch-plan")
        .map((c) => JSON.parse(String((c[1] as RequestInit).body)).batchRunId),
    );
    expect(runIds.size).toBe(1);
    expect(new Set(items.map((i) => i.ref)).size).toBe(2);
  });

  /**
   * ⚠️ NOT A NO-EDITOR SPECIAL CASE. Neither step demands anything from
   * anyone; the no-editor path merely has one step fewer, because the clips
   * step is not in their flow at all.
   */
  it("a creator with NO editor gets the videos they asked for, with no clips surface", async () => {
    access.allowed = false;
    access.hasAssignedEditor = false;
    access.editorName = null as unknown as string;

    const user = userEvent.setup();
    await toFinished(user, 3, false);

    expect(heading()).toBe("Videos that are already finished");
    expect(screen.queryByTestId("composer-batch-auto-editing")).toBeNull();
    expect(screen.queryByTestId("batch-organise")).toBeNull();
    expect(screen.queryByTestId("clips-handoff-panel")).toBeNull();

    await submit(user);

    const items = plannedItems();
    expect(items).toHaveLength(3);
    expect(items.every((i) => i.videoId === undefined)).toBe(true);
    // Nothing was sent to an editor, because there is not one.
    expect(
      fetchMock.mock.calls.filter((c) =>
        String((c[1] as RequestInit)?.body ?? "").includes("HAND_OFF"),
      ),
    ).toHaveLength(0);
  });

  it("⛳ mixed: one finished cut and one video still to film", async () => {
    const user = userEvent.setup();
    await toFinished(user, 2);

    fireEvent.change(screen.getByTestId("batch-finished-file-input"), {
      target: { files: [videoFile("finished.mp4")] },
    });

    const list = screen.getByTestId("batch-finished-list").textContent ?? "";
    expect(list).toContain("finished.mp4");
    // Named for what it is, and never left blank.
    expect(list).toContain("Video 2");
    expect(list).toContain("Nothing added yet");

    await submit(user);

    const items = plannedItems();
    expect(items).toHaveLength(2);
    // ⛳ ONE carries a video, ONE does not. Only the first costs day-cap quota.
    expect(items[0].videoId).toBe("vid-1");
    expect(items[1].videoId).toBeUndefined();
    expect(uploadCount).toBe(1);
  });

  /**
   * The day cap counts videos that carry a file. Charging one that carries
   * nothing would refuse an empty week's plan on quota it never consumes.
   */
  it("videos with nothing attached do not spend the day cap", async () => {
    access.remainingPostsToday = 1;
    const user = userEvent.setup();
    await toFinished(user, 3);

    // Three planned videos, one post left, and no refusal.
    expect(screen.queryByTestId("batch-finished-blocked")).toBeNull();
    expect(advance()).not.toBeDisabled();
  });

  /**
   * ⚠️ FOUND BY PRESSING THROUGH TO THE LAST STEP. The one control that commits
   * the batch used to offer "Schedule 2 videos" for two rows holding no video
   * at all, and was then fixed to say "rows" — which the owner could not read
   * either: *"you use the language 'new row' but no one knows what a row is"*.
   *
   * Both are settled by the count screen: every item IS a video the creator
   * asked for, whether or not a file is on it yet.
   */
  it("the submit button says videos, and never says rows", async () => {
    const user = userEvent.setup();
    await toFinished(user, 2);
    await user.click(advance()); // -> reference
    await user.click(advance()); // -> caption
    await user.click(advance()); // -> platforms
    await user.click(advance()); // -> schedule
    expect(advance().textContent).toContain("Schedule 2 videos");
    expect(document.body.textContent?.toLowerCase()).not.toMatch(/\brows?\b/);
  });

  it("the picker does not offer MORE before there is one", async () => {
    const user = userEvent.setup();
    await toFinished(user, 2);

    const body = screen.getByTestId("batch-finished").textContent ?? "";
    expect(body).toContain("Choose finished videos");
    expect(body).not.toContain("Add more");
  });

  it("the count line says how many are planned and how many carry a video", async () => {
    const user = userEvent.setup();
    await toFinished(user, 3);
    expect(screen.getByTestId("batch-finished").textContent).toContain(
      "3 videos planned. You can skip this and add the videos later.",
    );

    fireEvent.change(screen.getByTestId("batch-finished-file-input"), {
      target: { files: [videoFile("a.mp4")] },
    });
    expect(screen.getByTestId("batch-finished").textContent).toContain(
      "1 of 3 have a video on them. The rest wait in your planner.",
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛳ ONE DATE AND TIME PER PLANNED VIDEO.
 *
 * Owner, 2026-08-23: *"for this step there should be a block for each video and
 * a time and date selector for each one"*.
 *
 * The step was one start time plus a "Gap between them", and every video's time
 * after the first was derived and invisible: the creator could see and set when
 * the FIRST one went out and nothing else. The gap is KEPT and demoted to a
 * bulk fill, because setting ten times by hand is the tedium it prevents.
 */
describe("the schedule step gives every video its own date and time", () => {
  async function toSchedule(
    user: ReturnType<typeof userEvent.setup>,
    planned = 1,
  ) {
    await toFinished(user, planned);
    await user.click(advance()); // -> reference
    await user.click(advance()); // -> caption
    await user.click(advance()); // -> platforms
    await user.click(advance()); // -> schedule
    expect(heading()).toBe("When should they go out?");
  }

  const timeInput = (n: number) =>
    screen.getByLabelText(`Date and time for Video ${n}`) as HTMLInputElement;

  it("renders one block per planned video, named as on the material steps", async () => {
    const user = userEvent.setup();
    await toSchedule(user, 3);

    const list = screen.getByTestId("composer-batch-times").textContent ?? "";
    expect(list).toContain("Video 1");
    expect(list).toContain("Video 2");
    expect(list).toContain("Video 3");
    // Every one arrives already filled, so the step is walkable without
    // touching anything.
    for (const n of [1, 2, 3]) expect(timeInput(n).value).toBeTruthy();
  });

  it("the gap FILLS the blocks rather than being the only rule", async () => {
    const user = userEvent.setup();
    await toSchedule(user, 3);

    fireEvent.change(screen.getByTestId("composer-batch-gap"), {
      target: { value: "1" },
    });
    const [a, b, c] = [1, 2, 3].map((n) => new Date(timeInput(n).value).getTime());
    expect(b - a!).toBe(3_600_000);
    expect(c - b!).toBe(3_600_000);
  });

  /** With one video there is nothing to space out. */
  it("hides the gap control at one video", async () => {
    const user = userEvent.setup();
    await toSchedule(user, 1);
    expect(screen.queryByTestId("composer-batch-gap")).toBeNull();
    expect(timeInput(1).value).toBeTruthy();
  });

  /**
   * ⛳ THE CONFLICT, NAMED RATHER THAN RESOLVED SILENTLY. Editing a time by
   * hand and then changing the gap is a real disagreement; overwriting the
   * hand-set time would make a deliberate decision vanish with no message.
   */
  it("a hand-set time survives a later fill, and the step says so", async () => {
    const user = userEvent.setup();
    await toSchedule(user, 3);

    fireEvent.change(timeInput(2), { target: { value: "2030-01-01T09:00" } });
    expect(screen.getByTestId("composer-batch-time-video-2").textContent).toContain(
      "you set this",
    );
    expect(document.body.textContent).toContain(
      "1 of these has a time you set by hand. Filling them again leaves it alone.",
    );

    fireEvent.change(screen.getByTestId("composer-batch-gap"), {
      target: { value: "168" },
    });
    // Untouched, while its neighbours moved a week apart.
    expect(timeInput(2).value).toBe("2030-01-01T09:00");
    expect(
      new Date(timeInput(3).value).getTime() -
        new Date(timeInput(1).value).getTime(),
    ).toBe(2 * 168 * 3_600_000);

    // And there is one control that gives the fill back what it skipped.
    await user.click(screen.getByTestId("composer-batch-times-reset"));
    expect(timeInput(2).value).not.toBe("2030-01-01T09:00");
    expect(document.body.textContent).not.toContain("you set this");
  });

  /**
   * ⚠️ THE SUMMARY USED TO READ "1 video, from Sun, Aug 23, 12:17 PM to Sun,
   * Aug 23, 12:17 PM" — a range whose two ends are the same instant. It also
   * quoted the DERIVED times, so after a hand edit it described a schedule that
   * was not going to happen.
   */
  it("says something true at every count, including one", async () => {
    const user = userEvent.setup();
    await toSchedule(user, 1);
    const one = screen.getByTestId("composer-batch-span").textContent ?? "";
    expect(one).toMatch(/^1 video, going out /);
    expect(one).not.toContain(" to ");
  });

  it("reads the range off the REAL times, not the gap rule", async () => {
    const user = userEvent.setup();
    await toSchedule(user, 2);
    fireEvent.change(timeInput(2), { target: { value: "2030-06-01T08:00" } });
    expect(screen.getByTestId("composer-batch-span").textContent).toContain(
      "2 videos,",
    );
    expect(screen.getByTestId("composer-batch-span").textContent).toContain(
      "Jun",
    );
  });

  /**
   * ⛳ THE TIME ON THE BLOCK IS THE TIME THAT LANDS. Re-deriving
   * `start + slot * gap` at submit would throw away every hand-set time on the
   * one press that commits them.
   */
  it("submits the time each video's own block carries", async () => {
    const user = userEvent.setup();
    await toSchedule(user, 2);
    fireEvent.change(timeInput(1), { target: { value: "2030-03-04T10:30" } });
    fireEvent.change(timeInput(2), { target: { value: "2030-03-09T18:45" } });

    await user.click(advance());
    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());

    const sent = fetchMock.mock.calls
      .filter((c) => String(c[0]) === "/api/posts/batch-plan")
      .map((c) =>
        new Date(
          JSON.parse(String((c[1] as RequestInit).body)).items[0].scheduledAt,
        ).getTime(),
      );
    expect(sent).toEqual([
      new Date("2030-03-04T10:30").getTime(),
      new Date("2030-03-09T18:45").getTime(),
    ]);
  });

  it("holds the batch when a time is cleared, and says which control fixes it", async () => {
    const user = userEvent.setup();
    await toSchedule(user, 2);
    fireEvent.change(timeInput(2), { target: { value: "" } });

    expect(advance()).toBeDisabled();
    expect(document.body.textContent).toContain(
      "Give every video a date and time.",
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛳ CAMPAIGN AND REFERENCE ARE BOTH PER VIDEO, AND ONE SCOPES THE OTHER.
 *
 * Owner, 2026-08-23: *"each video should get a refernce video"* and *"for
 * vdieos I can also choose different campaigns for different videos"*.
 *
 * They share ONE block because the picker's "This campaign" tab reads that
 * campaign's own inspiration: split across two steps, a creator could pick a
 * reference and then change the campaign, and be left holding another
 * campaign's video — wrong in a way that never looks like a bug.
 */
describe("per-video campaign and reference", () => {
  const GLOW2: ComposerCampaign = {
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

  function renderTwoCampaigns() {
    return render(
      <NewVideoComposer
        campaigns={[GLOW, GLOW2]}
        onCreated={vi.fn()}
        onConnectAccounts={vi.fn()}
      />,
    );
  }

  /** Two campaigns, so the campaign step exists and sets the DEFAULT. */
  async function toSetup(user: ReturnType<typeof userEvent.setup>, planned = 2) {
    renderTwoCampaigns();
    await user.click(screen.getByRole("button", { name: /^Plan/ }));
    await user.click(screen.getByRole("button", { name: /^Many at once/ }));
    fireEvent.change(screen.getByLabelText("How many videos?"), {
      target: { value: String(planned) },
    });
    await user.click(screen.getByTestId("composer-plan-count-continue"));
    expect(heading()).toBe("Which campaign is this for?");
    await user.click(screen.getByRole("radio", { name: /Glow Skincare/ }));
    await user.click(advance()); // -> clips
    await user.click(advance()); // -> finished
    await user.click(advance()); // -> reference
    expect(heading()).toBe("Set up each video");
  }

  it("every video starts on the batch default, and each can override it", async () => {
    const user = userEvent.setup();
    await toSetup(user, 2);

    const one = screen.getByTestId(
      "composer-video-campaign-video-1",
    ) as HTMLSelectElement;
    const two = screen.getByTestId(
      "composer-video-campaign-video-2",
    ) as HTMLSelectElement;
    // ⛳ TEN VIDEOS ON ONE CAMPAIGN IS STILL ONE ANSWER. The campaign step set
    // the default; these only record disagreement with it.
    expect(one.value).toBe("camp-glow");
    expect(two.value).toBe("camp-glow");

    fireEvent.change(two, { target: { value: "camp-north" } });
    expect(two.value).toBe("camp-north");
    expect(one.value).toBe("camp-glow");
  });

  /**
   * ⛳ THE PAIRING MOST LIKELY TO BE SILENTLY WRONG. Each video's picker must
   * scope to THAT video's campaign, not the batch default.
   */
  it("scopes each video's reference picker to that video's own campaign", async () => {
    const user = userEvent.setup();
    await toSetup(user, 2);
    fireEvent.change(screen.getByTestId("composer-video-campaign-video-2"), {
      target: { value: "camp-north" },
    });

    await pickReferenceFor(user, "video-1");
    await pickReferenceFor(user, "video-2");
    expect(pickerScopes).toEqual(["camp-glow", "camp-north"]);
  });

  it("submits each video with ITS campaign and ITS reference", async () => {
    const user = userEvent.setup();
    await toSetup(user, 2);
    fireEvent.change(screen.getByTestId("composer-video-campaign-video-2"), {
      target: { value: "camp-north" },
    });
    await pickReferenceFor(user, "video-1");
    await pickReferenceFor(user, "video-2");

    await user.click(advance()); // -> caption
    await user.click(advance()); // -> platforms
    await user.click(advance()); // -> schedule
    await user.click(advance()); // submit
    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());

    // The row is stamped with its own campaign at creation.
    const planned = fetchMock.mock.calls
      .filter((c) => String(c[0]) === "/api/posts/batch-plan")
      .map((c) => JSON.parse(String((c[1] as RequestInit).body)).items[0]);
    expect(planned.map((i) => i.campaignId)).toEqual([
      "camp-glow",
      "camp-north",
    ]);

    // …and the reference attached to it is the one picked under that campaign.
    const refs = fetchMock.mock.calls
      .filter((c) => String(c[0]).includes("/reference-video"))
      .map((c) => JSON.parse(String((c[1] as RequestInit).body)).referenceVideoId);
    expect(refs).toEqual(["ref-for-camp-glow", "ref-for-camp-north"]);
  });

  /**
   * ⛳ THE UNION IS OFFERED, THE CAMPAIGN IS ENFORCED.
   *
   * With per-video campaigns there is no single account set for the batch, so
   * the step offers every campaign's accounts and says which is which. What
   * each video is actually SENT to is narrowed back to its own campaign, or the
   * server would refuse it and the creator would have aimed at the wrong
   * audience.
   */
  it("offers the union of accounts, labels them, and sends each video only its own", async () => {
    const user = userEvent.setup();
    await toSetup(user, 2);
    fireEvent.change(screen.getByTestId("composer-video-campaign-video-2"), {
      target: { value: "camp-north" },
    });
    await pickReferenceFor(user, "video-1");
    await pickReferenceFor(user, "video-2");
    await user.click(advance()); // -> caption
    await user.click(advance()); // -> platforms

    // Both campaigns' accounts are offered…
    const tiktok = screen.getByRole("button", { name: /@sunnyhaul/ });
    const youtube = screen.getByRole("button", { name: /@north\.bound/ });
    // …and each says which campaign it belongs to, because a union with no
    // labels reads as "all of these apply to all of these videos".
    expect(tiktok.textContent).toContain("Glow Skincare");
    expect(youtube.textContent).toContain("Northbound Coffee");

    await user.click(tiktok);
    await user.click(youtube);
    await user.click(advance()); // -> schedule
    await user.click(advance()); // submit
    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());

    const targets = fetchMock.mock.calls
      .filter(
        (c) =>
          (c[1] as RequestInit)?.method === "PATCH" &&
          String((c[1] as RequestInit).body).includes("postToAccountIds"),
      )
      .map((c) => JSON.parse(String((c[1] as RequestInit).body)).postToAccountIds);
    // ⛳ NEITHER VIDEO GOT THE OTHER CAMPAIGN'S ACCOUNT.
    expect(targets).toEqual([["acc-tiktok"], ["acc-yt"]]);
  });

  /**
   * ⛳ NEVER ONE CAMPAIGN'S HASHTAGS ON ANOTHER CAMPAIGN'S VIDEO. This is the
   * one that would ship looking completely fine.
   */
  it("resolves hashtags per campaign when the box is left blank", async () => {
    const user = userEvent.setup();
    await toSetup(user, 2);
    fireEvent.change(screen.getByTestId("composer-video-campaign-video-2"), {
      target: { value: "camp-north" },
    });
    await pickReferenceFor(user, "video-1");
    await pickReferenceFor(user, "video-2");
    await user.click(advance()); // -> caption

    // The shared box is NOT seeded from the default campaign in a batch.
    expect((screen.getByLabelText("Hashtags") as HTMLInputElement).value).toBe(
      "",
    );
    // And the step says what blank means, rather than leaving it to be guessed.
    expect(document.body.textContent).toContain(
      "Leave it blank and each video uses its own campaign's hashtags.",
    );

    await user.click(advance()); // -> platforms
    await user.click(advance()); // -> schedule
    await user.click(advance()); // submit
    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());

    const tags = fetchMock.mock.calls
      .filter(
        (c) =>
          (c[1] as RequestInit)?.method === "PATCH" &&
          String((c[1] as RequestInit).body).includes("hashtags"),
      )
      .map((c) => JSON.parse(String((c[1] as RequestInit).body)).hashtags);
    expect(tags).toEqual(["#glow", "#north"]);
  });

  it("typed hashtags are a deliberate override and apply to every video", async () => {
    const user = userEvent.setup();
    await toSetup(user, 2);
    fireEvent.change(screen.getByTestId("composer-video-campaign-video-2"), {
      target: { value: "camp-north" },
    });
    await pickReferenceFor(user, "video-1");
    await pickReferenceFor(user, "video-2");
    await user.click(advance()); // -> caption
    fireEvent.change(screen.getByLabelText("Hashtags"), {
      target: { value: "#mine" },
    });
    await user.click(advance()); // -> platforms
    await user.click(advance()); // -> schedule
    await user.click(advance()); // submit
    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());

    const tags = fetchMock.mock.calls
      .filter(
        (c) =>
          (c[1] as RequestInit)?.method === "PATCH" &&
          String((c[1] as RequestInit).body).includes("hashtags"),
      )
      .map((c) => JSON.parse(String((c[1] as RequestInit).body)).hashtags);
    expect(tags).toEqual(["#mine", "#mine"]);
  });
});
