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
  fetchMock = vi.fn(async (url: unknown) => ({
    ok: true,
    status: String(url).includes("/api/posts") ? 201 : 200,
    json: async () => ({ id: "post-1" }),
    text: async () => JSON.stringify({ id: "post-1" }),
  }));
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
  it("an empty video blocks the step with one sentence and no server call", async () => {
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

    const blocked = screen.getByTestId("batch-organise-blocked");
    expect(blocked.textContent).toContain("no clips in it");
    expect((advance() as HTMLButtonElement).disabled).toBe(true);

    // ⛳ ONE sentence, not one per video.
    expect(screen.getAllByTestId("batch-organise-blocked")).toHaveLength(1);
    // ⛳ And nothing was created on the way to being refused.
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
 * ⛳ THE THIRD ANSWER, AND IT IS ON THE SAME SCREEN. "Videos I already have"
 * extends the count screen that #1409 shipped rather than adding a second door
 * to batching. It exists on the PLAN path only: the Post path's "many" already
 * means finished videos, so a third card there would be the same card twice.
 */
describe('"Videos I already have" is a third card on the Plan count screen', () => {
  it("Plan offers it and it opens the batch-plan source screen", async () => {
    const user = userEvent.setup();
    renderComposer();
    await user.click(screen.getByRole("button", { name: /^Plan/ }));

    const card = screen.getByRole("button", { name: /^Videos I already have/ });
    await user.click(card);

    expect(screen.getByTestId("batch-plan-source")).toBeTruthy();
    // Nothing staged, nothing refused, and no server call: the empty state is
    // mid-flow, not a rule being shouted.
    expect(screen.getByText("Nothing staged yet.")).toBeTruthy();
    expect(screen.queryByTestId("batch-plan-blocked")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("Post does not offer it, and the two shipped answers are untouched", async () => {
    const user = userEvent.setup();
    renderComposer();
    await user.click(screen.getByRole("button", { name: /^Post/ }));

    expect(screen.getByRole("button", { name: /^Just one/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Many at once/ })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /^Videos I already have/ }),
    ).toBeNull();
  });

  it("Back from the batch-plan panel returns to the Plan count screen", async () => {
    const user = userEvent.setup();
    renderComposer();
    await user.click(screen.getByRole("button", { name: /^Plan/ }));
    await user.click(
      screen.getByRole("button", { name: /^Videos I already have/ }),
    );
    await user.click(screen.getByRole("button", { name: /Back/ }));

    expect(screen.getByRole("button", { name: /^Just one/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Many at once/ })).toBeTruthy();
  });
});
