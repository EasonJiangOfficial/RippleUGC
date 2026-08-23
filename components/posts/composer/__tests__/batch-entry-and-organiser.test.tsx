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
  editors: [],
  defaultEditorUserId: null,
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
vi.mock("@/components/posts/InspirationPickerPanel", () => ({
  InspirationPickerPanel: () => null,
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
  uploadCount = 0;
  access.remainingPostsToday = null;
  // Tests below flip these to prove the no-editor rule, so every test starts
  // from the same assigned-editor baseline rather than from its predecessor.
  access.allowed = true;
  access.hasAssignedEditor = true;
  access.editorName = "Mia";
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

const videoFile = (name: string) =>
  new File(["x"], name, { type: "video/mp4" });

async function enter(
  user: ReturnType<typeof userEvent.setup>,
  path: "Post" | "Plan",
  count: "Just one" | "Many at once",
) {
  renderComposer();
  await user.click(screen.getByRole("button", { name: new RegExp(`^${path}`) }));
  await user.click(screen.getByRole("button", { name: new RegExp(`^${count}`) }));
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

  it("Plan lands on the reference step, with no organiser", async () => {
    const user = userEvent.setup();
    await enter(user, "Plan", "Just one");
    expect(heading()).toBe("Start from a reference");
    expect(screen.queryByTestId("batch-organise")).toBeNull();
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

  it("Plan opens the organiser board", async () => {
    const user = userEvent.setup();
    await enter(user, "Plan", "Many at once");
    // The organiser is the batch's clips step, so it is reached from the
    // reference step.
    await user.click(advance());
    expect(heading()).toBe("Sort your material into videos");
    expect(screen.getByTestId("batch-organise")).toBeTruthy();
    expect(screen.queryByTestId("clips-handoff-panel")).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the organiser: one clip, one video", () => {
  async function toOrganiser(user: ReturnType<typeof userEvent.setup>) {
    await enter(user, "Plan", "Many at once");
    await user.click(advance());
    const input = screen.getByTestId("batch-organise-input");
    fireEvent.change(input, {
      target: { files: [videoFile("a.mp4"), videoFile("b.mp4")] },
    });
  }

  it("dropped files land unassigned, and a new video starts empty", async () => {
    const user = userEvent.setup();
    await toOrganiser(user);
    expect(screen.getByTestId("batch-unassigned").textContent).toContain(
      "2 of 2",
    );
    expect(screen.getByTestId("batch-organise-empty")).toBeTruthy();

    await user.click(screen.getByTestId("batch-organise-new-video"));
    expect(screen.getByTestId("batch-video-video-1")).toBeTruthy();
    expect(screen.getByTestId("batch-video-video-1").textContent).toContain(
      "Nothing in this one yet",
    );
  });

  it("a clip assigned to a second video leaves the first", async () => {
    const user = userEvent.setup();
    await toOrganiser(user);
    await user.click(screen.getByTestId("batch-organise-new-video"));
    await user.click(screen.getByTestId("batch-organise-new-video"));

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
    await user.click(screen.getByTestId("batch-organise-new-video"));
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
    await enter(user, "Plan", "Many at once");
    await user.click(advance());
    fireEvent.change(screen.getByTestId("batch-organise-input"), {
      target: { files: [videoFile("a.mp4")] },
    });
    await user.click(screen.getByTestId("batch-organise-new-video"));
    await user.click(screen.getByTestId("batch-organise-new-video"));
    fireEvent.change(screen.getByTestId("batch-assign-staged-1"), {
      target: { value: "video-1" },
    });

    // video-2 is empty and that is now a planned row, not a mistake.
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
  it("creates a row per board video, uploads its clips, and hands the batch off", async () => {
    const user = userEvent.setup();
    await enter(user, "Plan", "Many at once");
    await user.click(advance()); // reference → organiser
    fireEvent.change(screen.getByTestId("batch-organise-input"), {
      target: { files: [videoFile("a.mp4"), videoFile("b.mp4")] },
    });
    await user.click(screen.getByTestId("batch-organise-new-video"));
    fireEvent.change(screen.getByTestId("batch-assign-staged-1"), {
      target: { value: "video-1" },
    });
    fireEvent.change(screen.getByTestId("batch-assign-staged-2"), {
      target: { value: "video-1" },
    });

    await user.click(advance()); // → caption
    await user.click(advance()); // → platforms
    await user.click(screen.getByRole("button", { name: /@sunnyhaul/ }));
    await user.click(advance()); // → schedule
    await user.click(screen.getByRole("button", { name: /Send 1 video to Mia/ }));

    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());
    expect(uploadEditAssetFile).toHaveBeenCalledTimes(2);
    const handoff = fetchMock.mock.calls.filter((c) =>
      String((c[1] as RequestInit)?.body ?? "").includes("HAND_OFF"),
    );
    expect(handoff).toHaveLength(1);
    expect(screen.getByTestId("batch-results-line").textContent).toContain(
      "sent to your editor",
    );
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
    ).toBe("Many at onceSeveral videos in one go. Add the footage now or later.");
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
  it("Continue is not blocked when nothing has been uploaded", async () => {
    const user = userEvent.setup();
    await enter(user, "Plan", "Many at once");
    await user.click(advance());

    await user.click(screen.getByTestId("batch-organise-new-video"));
    await user.click(screen.getByTestId("batch-organise-new-video"));

    expect(screen.getByTestId("batch-video-video-1")).toBeTruthy();
    expect(screen.getByTestId("batch-video-video-2")).toBeTruthy();
    expect(screen.queryByTestId("batch-organise-blocked")).toBeNull();
    expect(advance()).not.toBeDisabled();
  });

  /**
   * ⛳ THE AUTO-EDITING STEP, ON BY DEFAULT. Owner: *"add auto editing step too
   * with a toggle thats on by defualt"* and *"it's on single one already but
   * not on batch for some reason"*.
   */
  it("the material step carries a Send-to-editor toggle, ON by default", async () => {
    const user = userEvent.setup();
    await enter(user, "Plan", "Many at once");
    await user.click(advance());

    const toggle = screen.getByTestId("composer-batch-auto-editing");
    expect(toggle.getAttribute("role")).toBe("switch");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    // Named, so the creator knows WHO it goes to before they leave it on.
    expect(screen.getByText("Send these to Mia")).toBeTruthy();

    // Off swaps the body from the matcher to the finished-video tray, and the
    // matcher is genuinely gone rather than hidden behind it.
    await user.click(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByTestId("batch-organise")).toBeNull();
    expect(screen.getByTestId("batch-plan-source")).toBeTruthy();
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
    await enter(user, "Plan", "Many at once");
    await user.click(advance());
    await user.click(screen.getByTestId("composer-batch-auto-editing"));

    expect(heading()).toBe("Add the videos you want to plan");
    expect(
      screen.getAllByText("Add the videos you want to plan"),
    ).toHaveLength(1);
    // The sentence that is only true when this screen owns its own navigation.
    expect(document.body.textContent).not.toContain(
      "pick the accounts on the row afterwards",
    );
    // The staging control itself is still there.
    expect(screen.getByTestId("batch-plan-source")).toBeTruthy();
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
    await enter(user, "Plan", "Many at once");
    await user.click(advance());

    expect(screen.queryByTestId("composer-batch-auto-editing")).toBeNull();
    expect(screen.queryByTestId("batch-organise")).toBeNull();
    expect(screen.queryByTestId("clips-handoff-panel")).toBeNull();
    expect(document.body.textContent).not.toMatch(/send .*to (my|your) editor/i);
  });

  /**
   * ⛳ THE #1430 CAPABILITY, INSIDE THE MERGED FLOW: rows with no caption and
   * no accounts. The old third card created these through its own three
   * screens; the merged flow has to create them through the step machine, so
   * the platforms step must not block a batch.
   */
  it("a batch with nothing attached and no accounts still creates the rows", async () => {
    const user = userEvent.setup();
    await enter(user, "Plan", "Many at once");
    await user.click(advance()); // reference -> material

    await user.click(screen.getByTestId("batch-organise-new-video"));
    await user.click(screen.getByTestId("batch-organise-new-video"));

    await user.click(advance()); // material -> caption
    await user.click(advance()); // caption -> platforms
    // NOTHING selected here. This is the step that used to make the merge
    // impossible.
    expect(heading()).toBe("Where should they post?");
    // ⛳ AND IT SAYS SO. An enabled Continue on a step that looks required
    // reads as a bug, so the batch hint names the step as optional.
    expect(document.body.textContent).toContain(
      "Optional. Pick the accounts now, or leave it and choose them on each row later.",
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
    await enter(user, "Plan", "Many at once");
    await user.click(advance()); // reference -> material
    await user.click(screen.getByTestId("batch-organise-new-video"));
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
    await enter(user, "Plan", "Many at once");
    await user.click(advance());
    await user.click(screen.getByTestId("batch-organise-new-video"));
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
      "All 1 are in your planner. Add the footage on each row when you have it.",
    );
  });

  /**
   * ⛳ A VIDEO WITH NOTHING IN IT IS A ROW; NO VIDEOS AT ALL IS NOT A BATCH.
   * With the toggle OFF one staged video IS one row, so an empty tray offered
   * "Schedule 0 videos" and then a results screen reading "Nothing to send."
   */
  it("the finished-video tray refuses a batch with no videos in it", async () => {
    const user = userEvent.setup();
    await enter(user, "Plan", "Many at once");
    await user.click(advance()); // reference -> material
    await user.click(screen.getByTestId("composer-batch-auto-editing")); // OFF

    expect(screen.getByTestId("batch-plan-blocked").textContent).toBe(
      "Add at least one video, or make a row to fill in later.",
    );
    expect(advance()).toBeDisabled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛳ THE MATERIAL STEP IS OPTIONAL ON **BOTH** BRANCHES.
 *
 * Owner: *"for batching flow dont make the person uplaod a videos or a video …
 * make the step optional"*. The organiser board answered that with its "New
 * video" button. The finished-video tray had no equivalent, so on that branch a
 * video was still mandatory — and that branch is the ONLY one a creator with no
 * editor assigned ever sees, so for exactly the creators the instruction is
 * about, the step was not optional at all.
 */
describe("the finished-video tray can make a row with nothing attached", () => {
  /** Plan → Many at once → auto editing OFF, ready to stage. */
  async function toTray(
    user: ReturnType<typeof userEvent.setup>,
    withEditor = true,
  ) {
    if (!withEditor) {
      access.allowed = false;
      access.hasAssignedEditor = false;
      access.editorName = null as unknown as string;
    }
    await enter(user, "Plan", "Many at once");
    await user.click(advance()); // reference -> material
    if (withEditor) {
      // No toggle exists without an editor; the tray IS the step.
      await user.click(screen.getByTestId("composer-batch-auto-editing"));
    }
    expect(screen.getByTestId("batch-plan-source")).toBeTruthy();
  }

  /** Walk material → caption → platforms → schedule → submit. */
  async function submit(user: ReturnType<typeof userEvent.setup>) {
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

  it("⛳ two rows with nothing attached still create two planner rows", async () => {
    const user = userEvent.setup();
    await toTray(user);

    await user.click(screen.getByTestId("batch-plan-new-row"));
    await user.click(screen.getByTestId("batch-plan-new-row"));
    // The empty-tray refusal is gone: a tray of empty rows IS a batch.
    expect(screen.queryByTestId("batch-plan-blocked")).toBeNull();
    expect(advance()).not.toBeDisabled();

    await submit(user);

    const items = plannedItems();
    expect(items).toHaveLength(2);
    // ⛳ NO VIDEO ON EITHER, and no upload was even attempted.
    expect(items.every((i) => i.videoId === undefined)).toBe(true);
    expect(uploadCount).toBe(0);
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
   * ⚠️ NOT A NO-EDITOR SPECIAL CASE. The control is missing for everyone; the
   * no-editor path merely makes it unavoidable, because that creator never sees
   * the organiser board that has the other one.
   */
  it("a creator with NO editor can plan rows to fill in later", async () => {
    const user = userEvent.setup();
    await toTray(user, false);

    // Still no hand-off anywhere. The standing rule is untouched by this.
    expect(screen.queryByTestId("composer-batch-auto-editing")).toBeNull();
    expect(screen.queryByTestId("batch-organise")).toBeNull();
    expect(screen.queryByTestId("clips-handoff-panel")).toBeNull();

    await user.click(screen.getByTestId("batch-plan-new-row"));
    await user.click(screen.getByTestId("batch-plan-new-row"));
    await submit(user);

    const items = plannedItems();
    expect(items).toHaveLength(2);
    expect(items.every((i) => i.videoId === undefined)).toBe(true);
    // Nothing was sent to an editor, because there is not one.
    expect(
      fetchMock.mock.calls.filter((c) =>
        String((c[1] as RequestInit)?.body ?? "").includes("HAND_OFF"),
      ),
    ).toHaveLength(0);
  });

  it("⛳ mixed: one finished video and one row to fill in later", async () => {
    const user = userEvent.setup();
    await toTray(user);

    fireEvent.change(screen.getByTestId("batch-plan-file-input"), {
      target: { files: [videoFile("finished.mp4")] },
    });
    await user.click(screen.getByTestId("batch-plan-new-row"));

    const tray = screen.getByTestId("batch-plan-staged").textContent ?? "";
    expect(tray).toContain("finished.mp4");
    // Named for what it is, and never left blank.
    expect(tray).toContain("Row 2");
    expect(tray).toContain("Nothing attached yet");

    await submit(user);

    const items = plannedItems();
    expect(items).toHaveLength(2);
    // ⛳ ONE carries a video, ONE does not. Only the first costs day-cap quota.
    expect(items[0].videoId).toBe("vid-1");
    expect(items[1].videoId).toBeUndefined();
    expect(uploadCount).toBe(1);
  });

  /**
   * The day cap counts rows with a video. Charging a row that carries nothing
   * would refuse an empty week's plan on quota it never consumes.
   */
  it("rows with nothing attached do not spend the day cap", async () => {
    access.remainingPostsToday = 1;
    const user = userEvent.setup();
    await toTray(user);

    await user.click(screen.getByTestId("batch-plan-new-row"));
    await user.click(screen.getByTestId("batch-plan-new-row"));
    await user.click(screen.getByTestId("batch-plan-new-row"));

    // Three rows, one post left, and no refusal: none of them costs anything.
    expect(screen.queryByTestId("batch-plan-blocked")).toBeNull();
    expect(advance()).not.toBeDisabled();
  });

  /**
   * ⚠️ FOUND BY PRESSING THROUGH TO THE LAST STEP. The one control that commits
   * the batch offered "Schedule 2 videos" for two rows holding no video at all.
   */
  it("the submit button says rows when there are no videos", async () => {
    const user = userEvent.setup();
    await toTray(user);
    await user.click(screen.getByTestId("batch-plan-new-row"));
    await user.click(screen.getByTestId("batch-plan-new-row"));
    await user.click(advance()); // -> caption
    await user.click(advance()); // -> platforms
    await user.click(advance()); // -> schedule
    expect(advance().textContent).toContain("Schedule 2 rows");
  });

  it("the submit button still says videos when every row has one", async () => {
    const user = userEvent.setup();
    await toTray(user);
    fireEvent.change(screen.getByTestId("batch-plan-file-input"), {
      target: { files: [videoFile("a.mp4"), videoFile("b.mp4")] },
    });
    await user.click(advance());
    await user.click(advance());
    await user.click(advance());
    expect(advance().textContent).toContain("Schedule 2 videos");
  });

  it("the picker does not offer MORE videos before there is one", async () => {
    const user = userEvent.setup();
    await toTray(user);
    await user.click(screen.getByTestId("batch-plan-new-row"));

    const tray = screen.getByTestId("batch-plan-source").textContent ?? "";
    expect(tray).toContain("Choose videos");
    expect(tray).not.toContain("Add more videos");
  });

  it("the count line stops calling an empty row a staged video", async () => {
    const user = userEvent.setup();
    await toTray(user);

    fireEvent.change(screen.getByTestId("batch-plan-file-input"), {
      target: { files: [videoFile("a.mp4"), videoFile("b.mp4")] },
    });
    expect(screen.getByTestId("batch-plan-source").textContent).toContain(
      "2 videos staged.",
    );

    await user.click(screen.getByTestId("batch-plan-new-row"));
    expect(screen.getByTestId("batch-plan-source").textContent).toContain(
      "3 rows staged, 1 to fill in later.",
    );
  });
});
