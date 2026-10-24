// @vitest-environment jsdom
/**
 * PlannerSlideout — the COVER IMAGE picker, on every branch.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY THIS FILE EXISTS.
 *
 * The picker used to be written `{existingPost.video && <VideoCoverPicker …>}`
 * inside `renderExistingPost()` only. That is the SAME mistake the attach-video
 * card was created to fix (see planner-slideout-attach-video.test.tsx): a post
 * being COMPOSED renders through `renderCreateForm()` (`isBlankDraftMode` is
 * `targets.length === 0`), so the picker did not exist there at all, and the
 * owner reported it from a real compose screen on 2026-08-31: *"I dont even see
 * it on post planner slideout"* / *"I see it on the post flow though"*.
 *
 * The fix is ONE node (`coverSection`) keyed on ONE id
 * (`persistedVideoId ?? existingPost?.video?.id`), rendered by whichever branch
 * is live, and rendered DISABLED with a reason when there is no video — a
 * section that silently disappears is what caused this twice.
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { id: "user-1", email: "u@example.com" } },
    status: "authenticated",
  }),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));

vi.mock("next/dynamic", () => ({
  default: () => {
    const DynamicStub = () => null;
    return DynamicStub;
  },
}));

vi.mock("@/components/campaigns/InspirationSection", () => ({
  InspirationSection: () => null,
}));

class FakeEventSource {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close(): void {}
}

const TARGET = {
  id: "t-1",
  status: "SCHEDULED",
  publishedAt: null,
  viewCount: null,
  platformPostId: null,
  connectedAccount: { id: "acc-ig-1", platform: "INSTAGRAM", username: "iggy" },
  metrics: null,
};

const VIDEO = {
  id: "vid-1",
  filename: "serum.mp4",
  sizeBytes: "1048576",
  mimeType: "video/mp4",
};

function makePost(overrides: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    description: "Morning routine w/ the new serum",
    script: null,
    hashtags: null,
    status: "SCHEDULED",
    rejectionReason: null,
    reviewFeedback: null,
    reviewDecidedVia: null,
    reviewDecidedAt: null,
    approvalDecision: null,
    isBrandSponsored: false,
    scheduledAt: "2026-06-10T12:00:00.000Z",
    createdAt: "2026-06-09T12:00:00.000Z",
    warmupScheduled: false,
    video: null,
    videoUrl: null,
    campaign: {
      id: "camp-1",
      name: "Personal Brand",
      color: "#3b82f6",
      brandId: null,
    },
    creatorRequireApproval: false,
    targets: [TARGET],
    totalViews: 0,
    revenue: null,
    logs: [],
    reviewLink: { state: "NONE" as const, url: null, expiresAt: null },
    ...overrides,
  };
}

/** A post still being COMPOSED: a real draft row with no targets yet. */
function makeDraft(overrides: Record<string, unknown> = {}) {
  return makePost({ targets: [], status: "DRAFT", ...overrides });
}

function slideoutProps(over: Record<string, unknown> = {}) {
  return {
    open: true,
    onClose: vi.fn(),
    campaignId: "camp-1",
    campaignName: "Personal Brand",
    campaignColor: "#3b82f6",
    campaignAccounts: [],
    prefillDate: "2026-06-09",
    onPostCreated: vi.fn(),
    existingPostId: "post-1",
    ...over,
  } as React.ComponentProps<typeof PlannerSlideout>;
}

function stubFetch(post: Record<string, unknown>, extra?: Record<string, unknown>) {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : String(input);
      if (url.includes("/api/videos/from-drive")) {
        return {
          ok: true,
          json: async () => ({ videoId: "vid-drive", filename: "drive.mp4" }),
        };
      }
      if (url.includes("/cover")) {
        return { ok: true, json: async () => ({ frameMs: null, imageUrl: null }) };
      }
      if (url.includes("/api/posts/post-1")) {
        return { ok: true, json: async () => ({ ...post, ...(extra ?? {}) }) };
      }
      return { ok: true, json: async () => ({}) };
    }),
  );
}

/** The picker's own header + its two ways in. */
async function expectPicker() {
  await waitFor(() => {
    expect(screen.getByText("Cover image")).toBeInTheDocument();
  });
  expect(screen.getByRole("button", { name: "Pick a frame" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Upload image" })).toBeInTheDocument();
  expect(screen.queryByTestId("cover-image-no-video")).not.toBeInTheDocument();
}

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("the cover picker follows the video, not the branch", () => {
  it("keeps the requested schedule and each provider-returned slot separate", async () => {
    const times = ["2026-09-12T23:47:00Z", "2026-09-13T00:29:00Z"];
    stubFetch(makePost({ scheduledAt: "2026-09-13T00:10:00Z", premiumRail: true, targets: times.map((remoteScheduledFor, index) => ({ ...TARGET, id: `target-${index}`, remoteScheduledFor, providerStatus: "queued", providerPostedAt: "2026-09-13T00:31:00Z", connectedAccount: { ...TARGET.connectedAccount, id: `account-${index}`, platform: index ? "TIKTOK" : "INSTAGRAM" } })) }));
    render(<PlannerSlideout {...slideoutProps()} />);
    await screen.findByText("Accounts");
    expect(screen.queryByText(/^Requested:/)).toBeNull();
    await waitFor(() => expect(Array.from(document.querySelectorAll('time')).map(element => element.getAttribute("datetime"))).toEqual(expect.arrayContaining(times)));
  });

  it.each([true, false])("saved rail governs adding Facebook in Accounts Edit (Boosted=%s)", async premiumRail => {
    const facebook = { id: "legacy-fb", platform: "FACEBOOK", username: "legacy.page", tokenExpiresAt: null, provider: "PARTNER" };
    stubFetch(makePost({ video: VIDEO, premiumRail, scheduledAt: "2077-06-10T12:00:00.000Z" }));
    render(<PlannerSlideout {...slideoutProps({ campaignAccounts: [TARGET.connectedAccount, facebook] })} />);
    await screen.findByText("serum.mp4");
    fireEvent.click(within(screen.getByText("Accounts").closest("div")!).getByRole("button", { name: "Edit" }));
    const input = screen.getByRole("checkbox", { name: /legacy.page/ });
    expect(input).not.toBeChecked();
    if (premiumRail) expect(input).toBeDisabled();
    else expect(input).not.toBeDisabled();
  });

  it("keeps an existing Boosted Facebook target visible and removable", async () => {
    const facebook = { id: "legacy-fb", platform: "FACEBOOK", username: "legacy.page", tokenExpiresAt: null, provider: "PARTNER" };
    stubFetch(makePost({ video: VIDEO, premiumRail: true, scheduledAt: "2077-06-10T12:00:00.000Z", targets: [TARGET, { ...TARGET, id: "target-fb", connectedAccount: facebook }] }));
    render(<PlannerSlideout {...slideoutProps({ campaignAccounts: [TARGET.connectedAccount, facebook] })} />);
    await screen.findByText("serum.mp4");
    fireEvent.click(within(screen.getByText("Accounts").closest("div")!).getByRole("button", { name: "Edit" }));
    const input = screen.getByRole("checkbox", { name: /legacy.page/ });
    expect(input).toBeChecked();
    expect(input).not.toBeDisabled();
    expect(screen.getByText(/Remove the legacy Facebook target/)).toBeInTheDocument();
    fireEvent.click(input);
    expect(input).not.toBeChecked();
    expect(input).toBeDisabled();
  });

  it("hides the cover on an existing Boosted post even without campaign props", async () => {
    stubFetch(makePost({ video: VIDEO, premiumRail: true, targets: [{ ...TARGET, igTrialReelType: "manual" }] }));
    render(<PlannerSlideout {...slideoutProps()} />);
    await screen.findByText("serum.mp4");
    expect(screen.queryByText("Cover image")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Pick a frame" })).not.toBeInTheDocument();
    // Spec change 2026-10-21: boosted posting ended, so an old boosted target
    // no longer carries a "Boosted posting" line; still no Trial Reel control.
    expect(screen.queryByText(/Boosted posting/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Trial Reel/)).not.toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "Post as a Trial Reel" })).not.toBeInTheDocument();
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(false);
  });

  it("keeps saved Normal post cover and Trial Reel settings on a Boosted campaign", async () => {
    stubFetch(makePost({ video: VIDEO, premiumRail: false, targets: [{ ...TARGET, igTrialReelType: "manual" }] }));
    render(<PlannerSlideout {...slideoutProps({ campaigns: [{ id: "camp-1", name: "Personal Brand", color: "#3b82f6", fulfilment: "BOOSTED", connectedAccounts: [] }] })} />);
    await expectPicker();
    fireEvent.click(await screen.findByTestId("instagram-settings-edit"));
    expect(screen.getByRole("switch", { name: "Post as a Trial Reel" })).toBeChecked();
  });

  it("shows in the COMPOSE form once a video is attached", async () => {
    // The state the owner screenshotted: a draft with no targets (so the
    // create form renders) whose video is already uploaded.
    stubFetch(makeDraft({ video: VIDEO }));
    render(<PlannerSlideout {...slideoutProps()} />);

    await expectPicker();
  });

  it("appears on the blank-draft attach path, once the video lands", async () => {
    stubFetch(makeDraft());
    render(<PlannerSlideout {...slideoutProps()} />);

    // Nothing attached yet: explained, not vanished.
    await screen.findByTestId("cover-image-no-video");

    fireEvent.click(screen.getByRole("button", { name: /drive/i }));
    fireEvent.change(
      screen.getByPlaceholderText("https://drive.google.com/file/d/..."),
      { target: { value: "https://drive.google.com/file/d/abc/view" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Attach from Drive" }));

    // patchBlankDraftVideoId sets persistedVideoId — the one id the section reads.
    await expectPicker();
  });

  it("follows the editor's cut once the creator uses it", async () => {
    // The load sets persistedVideoId to the filmed clip. Accepting the cut
    // makes the cut the video that posts, so the picker must move to it, not
    // keep saving a cover onto a clip that no longer publishes.
    stubFetch(
      makePost({
        video: VIDEO,
        editedVideo: { id: "vid-cut", filename: "cut.mp4" },
        editedVideoUrl: null,
      }),
    );
    render(<PlannerSlideout {...slideoutProps()} />);
    await expectPicker();

    fireEvent.click(await screen.findByTestId("editor-delivery-use"));

    await waitFor(() => {
      expect(
        vi.mocked(fetch).mock.calls.some(([u]) => String(u) === "/api/videos/vid-cut/cover"),
      ).toBe(true);
    });
  });

  it("still shows on an existing post that already has a video", async () => {
    stubFetch(makePost({ video: VIDEO }));
    render(<PlannerSlideout {...slideoutProps()} />);

    await screen.findByText("serum.mp4");
    await expectPicker();
  });

  /**
   * Owner, 2026-09-01: *"get rid of this subtext on the slideout"* — the grey
   * sentence "Attach a video first, then you can pick a frame or upload an
   * image." is gone, along with the Script section's "Personal notes only, not
   * included when posting". Same cut running through the whole day: these
   * panels stop explaining themselves in sentences.
   *
   * ⚠️ THE EMPTY STATE SURVIVES THE CUT AND MUST KEEP SURVIVING IT. The box is
   * a STATE, not decoration — with no video attached it is the only thing that
   * says why the picker is inert. Deleting the sentence outright would have
   * left a disabled box reading "Cover image" and nothing else, which reads as
   * broken rather than deliberate. So the sentence became a two-word state
   * label ("No video yet") on the heading row. A future cut that removes THAT
   * too must replace it with something, not with nothing.
   */
  it("renders disabled with a state label when there is no video", async () => {
    stubFetch(makePost());
    render(<PlannerSlideout {...slideoutProps()} />);

    const empty = await screen.findByTestId("cover-image-no-video");
    expect(empty).toHaveTextContent("Cover image");
    expect(empty).toHaveTextContent("No video yet");
    // The removed sentence must not come back.
    expect(empty.textContent).not.toMatch(/Attach a video first/);
    expect(empty).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.queryByRole("button", { name: "Pick a frame" }),
    ).not.toBeInTheDocument();
  });
});
