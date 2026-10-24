// @vitest-environment jsdom
/**
 * PlannerSlideout: attaching a reference video updates the open caption.
 *
 * Owner, 2026-10-23: *"also after i attach a reference video. I have to click
 * out from the slide-out and then go back in for the caption to change."*
 *
 * PATCH /api/posts/[id]/reference-video auto-fills an EMPTY caption with the
 * reference's caption (hashtags stripped) and returns it as `description`. The
 * slide-out mirrored only `script`, so the caption changed on the server and the
 * open form kept the old one until a reopen re-seeded it.
 *
 * The picker and viewer are stubbed. The picker stub sends the real attach
 * request and hands the parsed response to `onPicked`, exactly as
 * InspirationPickerPanel does; the fake server applies linkReferenceVideo's
 * fill-only-when-empty rule to an in-memory row.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, act, within } from "@testing-library/react";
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

type PickerProps = {
  postId: string;
  open: boolean;
  onPicked: (update: Record<string, unknown>) => void;
};

// The slide-out's only dynamic() import is InspirationPickerPanel. The stub
// renders one button per reference while the picker is open.
vi.mock("next/dynamic", () => ({
  default: () => {
    const PickerStub = (p: PickerProps) => {
      if (typeof p.onPicked !== "function" || !p.open) return null;
      const pick = async (refId: string) => {
        const res = await fetch(`/api/posts/${p.postId}/reference-video`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "TREND_VIDEO", referenceVideoId: refId }),
        });
        const data = (await res.json()) as Record<string, unknown>;
        p.onPicked({
          type: data.referenceVideoType,
          referenceVideoId: data.referenceVideoId,
          snapshot: data.referenceVideoSnapshot,
          script: data.script,
          description: data.description,
        });
      };
      return (
        <div>
          <button type="button" onClick={() => void pick("ref-a")}>pick-ref-a</button>
          <button type="button" onClick={() => void pick("ref-b")}>pick-ref-b</button>
        </div>
      );
    };
    return PickerStub;
  },
}));

vi.mock("@/components/posts/ReferenceVideoViewer", () => ({
  ReferenceVideoViewer: (p: { onUnlink: () => Promise<boolean> }) => (
    <button type="button" onClick={() => void p.onUnlink()}>
      unlink-reference
    </button>
  ),
}));

vi.mock("@/components/campaigns/InspirationSection", () => ({
  InspirationSection: () => null,
}));

class FakeEventSource {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close(): void {}
}

const REFS: Record<string, { caption: string; transcript: string }> = {
  "ref-a": {
    caption: "tyler fans why do we all do this 😭",
    transcript: "so tyler fans, why do we all do this",
  },
  "ref-b": {
    caption: "second reference caption",
    transcript: "second reference transcript",
  },
};

const HASHTAGS = "#sidehustle #aitools #shorts";

const IG_ACCOUNT = {
  id: "acc-ig-1",
  platform: "INSTAGRAM",
  username: "iggy",
  boostedFacebookCrosspost: null,
  tokenExpiresAt: null,
  provider: "POST_FOR_ME",
};

type Row = {
  description: string;
  script: string | null;
  hashtags: string | null;
  referenceVideoId: string | null;
};
let row: Row;
/** Empty = blank-draft create form; one target = the edit-mode read view. */
let rowTargets: unknown[] = [];

const IG_TARGET = {
  id: "target-1",
  status: "SCHEDULED",
  publishedAt: null,
  viewCount: null,
  connectedAccount: { id: "acc-ig-1", platform: "INSTAGRAM", username: "iggy" },
  metrics: null,
  tiktokPrivacyLevel: null,
  tiktokAllowComment: true,
  tiktokAllowDuet: false,
  tiktokAllowStitch: false,
  tiktokIsBrandOrganic: false,
  tiktokIsBrandedContent: false,
  igTrialReelType: null,
};

function postJson() {
  return {
    id: "post-1",
    description: row.description,
    script: row.script,
    hashtags: row.hashtags,
    status: "SCHEDULED",
    rejectionReason: null,
    scheduledAt: "2030-06-10T12:00:00.000Z",
    createdAt: "2030-06-09T12:00:00.000Z",
    warmupScheduled: false,
    videoId: null,
    video: null,
    videoUrl: null,
    campaign: { id: "camp-1", name: "Personal Brand", color: "#3b82f6", brandId: null },
    creatorRequireApproval: false,
    targets: rowTargets,
    totalViews: 0,
    revenue: null,
    logs: [],
    referenceVideoType: row.referenceVideoId ? "TREND_VIDEO" : null,
    referenceVideoId: row.referenceVideoId,
    referenceVideoSnapshot: row.referenceVideoId ? snapshot(row.referenceVideoId) : null,
  };
}

function snapshot(refId: string) {
  return {
    title: REFS[refId].caption + " #tylerthecreator #nyc",
    thumbnailUrl: null,
    videoUrl: null,
    postUrl: null,
    platform: "TIKTOK",
    createdAt: "2030-06-01T00:00:00.000Z",
  };
}

type Call = { url: string; method: string; body: Record<string, unknown> | null };
let calls: Call[] = [];

function stubServer() {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : null;
      calls.push({ url, method, body });

      if (url.endsWith("/api/posts/post-1/reference-video") && method === "PATCH") {
        const refId = body?.referenceVideoId as string | null;
        if (!refId) {
          // unlinkReferenceVideo: reference fields only.
          row.referenceVideoId = null;
          return {
            ok: true,
            json: async () => ({
              id: "post-1",
              referenceVideoType: null,
              referenceVideoId: null,
              referenceVideoSnapshot: null,
            }),
          };
        }
        // linkReferenceVideo: fill script and caption only when empty.
        row.referenceVideoId = refId;
        if (!row.script) row.script = REFS[refId].transcript;
        if (row.description === "") row.description = REFS[refId].caption;
        return {
          ok: true,
          json: async () => ({
            id: "post-1",
            referenceVideoType: "TREND_VIDEO",
            referenceVideoId: refId,
            referenceVideoSnapshot: snapshot(refId),
            script: row.script,
            description: row.description,
          }),
        };
      }
      if (url.endsWith("/api/posts/post-1") && method === "PATCH") {
        if (body && "description" in body) row.description = body.description as string;
        if (body && "script" in body) row.script = body.script as string | null;
        if (body && "hashtags" in body) row.hashtags = body.hashtags as string | null;
        return { ok: true, json: async () => postJson() };
      }
      if (url.endsWith("/api/posts/post-1")) {
        return { ok: true, json: async () => postJson() };
      }
      if (url.endsWith("/api/user/plan")) {
        return { ok: true, json: async () => ({ softwareFeaturesAvailable: true }) };
      }
      return { ok: true, json: async () => ({}) };
    }),
  );
}

function props(over: Record<string, unknown> = {}) {
  return {
    open: true,
    onClose: vi.fn(),
    campaignId: "camp-1",
    campaignName: "Personal Brand",
    campaignColor: "#3b82f6",
    campaignAccounts: [IG_ACCOUNT],
    campaigns: [
      {
        id: "camp-1",
        name: "Personal Brand",
        color: "#3b82f6",
        connectedAccounts: [IG_ACCOUNT],
        brandId: null,
        requiredPlatforms: [],
      },
    ],
    prefillDate: "2030-06-09",
    existingPostId: "post-1",
    onPostCreated: vi.fn(),
    onPostUpdated: vi.fn(),
    ...over,
  } as React.ComponentProps<typeof PlannerSlideout>;
}

const caption = () =>
  screen.getByPlaceholderText("Write an engaging caption...") as HTMLInputElement;
const hashtagsBox = () =>
  screen.getByPlaceholderText("#brand #marketing #ugc") as HTMLTextAreaElement;

/** Saves the form itself sends (the draft autosave), never the attach. */
const draftSaves = () =>
  calls.filter((c) => c.method === "PATCH" && c.url.endsWith("/api/posts/post-1"));

/**
 * Fires every timer due in the next second of FAKE time, so the 500ms autosave
 * debounce has run by the time this resolves, however loaded the box is.
 * (`shouldAdvanceTime` keeps the clock ticking for waitFor's own polling.)
 */
const pastDebounce = () => act(() => vi.advanceTimersByTimeAsync(1000));

async function openPicker() {
  const name = /^(browse inspiration · add reference|change)$/i;
  // The create form wraps its picker in a test id; the edit-mode view does not
  // and has only the one reference button.
  if (rowTargets.length > 0) {
    fireEvent.click(await screen.findByRole("button", { name }));
    return;
  }
  const section = await screen.findByTestId("reference-video-section");
  fireEvent.click(within(section).getByRole("button", { name }));
}

async function attach(refId: "ref-a" | "ref-b") {
  await openPicker();
  fireEvent.click(await screen.findByRole("button", { name: `pick-${refId}` }));
  await waitFor(() => expect(screen.queryByRole("button", { name: `pick-${refId}` })).toBeNull());
}

beforeEach(() => {
  localStorage.clear();
  calls = [];
  row = { description: "", script: null, hashtags: HASHTAGS, referenceVideoId: null };
  rowTargets = [];
  vi.unstubAllGlobals();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("PlannerSlideout: reference attach refreshes the open caption", () => {
  it("an untouched caption takes the server's fill in place, with no save request", async () => {
    stubServer();
    const p = props();
    render(<PlannerSlideout {...p} />);
    await waitFor(() => expect(hashtagsBox().value).toBe(HASHTAGS));
    expect(caption().value).toBe("");

    await attach("ref-a");

    // The slide-out never closed, and it shows what the server now holds.
    await waitFor(() => expect(caption().value).toBe(REFS["ref-a"].caption));
    expect(caption().value).toBe(row.description);
    expect(hashtagsBox().value).toBe(HASHTAGS);
    expect(screen.getByDisplayValue(REFS["ref-a"].transcript)).toBeInTheDocument();
    expect(p.onClose).not.toHaveBeenCalled();
    // The planner row behind the slide-out refetches (a GET, not a save).
    expect(p.onPostUpdated).toHaveBeenCalled();

    // Mirroring the fill must not PATCH it back.
    await pastDebounce();
    expect(draftSaves()).toEqual([]);
  });

  it("a caption typed and not yet saved is kept, and the creator's save wins", async () => {
    stubServer();
    render(<PlannerSlideout {...props()} />);
    await waitFor(() => expect(hashtagsBox().value).toBe(HASHTAGS));

    // Typed, then attached inside the 500ms debounce: nothing saved yet.
    fireEvent.change(caption(), { target: { value: "my own caption" } });
    await attach("ref-a");

    expect(caption().value).toBe("my own caption");
    await pastDebounce();
    expect(caption().value).toBe("my own caption");
    expect(draftSaves().map((c) => c.body)).toContainEqual(
      expect.objectContaining({ description: "my own caption" }),
    );
    expect(row.description).toBe("my own caption");
  });

  it("a caption the creator cleared and has not saved stays cleared", async () => {
    row.description = "saved caption";
    stubServer();
    render(<PlannerSlideout {...props()} />);
    await waitFor(() => expect(caption().value).toBe("saved caption"));

    fireEvent.change(caption(), { target: { value: "" } });
    await attach("ref-a");

    expect(caption().value).toBe("");
    await pastDebounce();
    expect(row.description).toBe("");
  });

  it("replacing the reference keeps the caption the server holds", async () => {
    stubServer();
    render(<PlannerSlideout {...props()} />);
    await waitFor(() => expect(hashtagsBox().value).toBe(HASHTAGS));

    await attach("ref-a");
    await waitFor(() => expect(caption().value).toBe(REFS["ref-a"].caption));

    await attach("ref-b");
    await waitFor(() => expect(row.referenceVideoId).toBe("ref-b"));
    // The server only fills an empty caption, so it still holds ref-a's.
    expect(row.description).toBe(REFS["ref-a"].caption);
    expect(caption().value).toBe(row.description);
    expect(hashtagsBox().value).toBe(HASHTAGS);
    await pastDebounce();
    expect(draftSaves()).toEqual([]);
  });

  it("detaching keeps the caption and refreshes the planner row", async () => {
    stubServer();
    const p = props();
    render(<PlannerSlideout {...p} />);
    await waitFor(() => expect(hashtagsBox().value).toBe(HASHTAGS));

    await attach("ref-a");
    await waitFor(() => expect(caption().value).toBe(REFS["ref-a"].caption));
    (p.onPostUpdated as ReturnType<typeof vi.fn>).mockClear();

    // Open the viewer from the attached-reference chip, then unlink.
    fireEvent.click(screen.getByText(/tyler fans why do we all do this 😭 #tylerthecreator/));
    fireEvent.click(await screen.findByRole("button", { name: "unlink-reference" }));

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /browse inspiration · add reference/i }),
      ).toBeInTheDocument(),
    );
    expect(row.referenceVideoId).toBeNull();
    expect(caption().value).toBe(REFS["ref-a"].caption);
    expect(caption().value).toBe(row.description);
    expect(p.onPostUpdated).toHaveBeenCalled();
    await pastDebounce();
    expect(draftSaves()).toEqual([]);
  });
});

describe("PlannerSlideout edit mode (a post with targets): reference attach", () => {
  const readCaption = () => screen.getByTitle("Click to edit caption");
  const editor = () =>
    screen.getByPlaceholderText("Write your caption...") as HTMLTextAreaElement;

  it("the read-only caption shows the server's fill in place, with no save request", async () => {
    rowTargets = [IG_TARGET];
    stubServer();
    const p = props();
    render(<PlannerSlideout {...p} />);
    await waitFor(() => expect(readCaption()).toHaveTextContent("No caption"));

    await attach("ref-a");

    await waitFor(() => expect(readCaption()).toHaveTextContent(REFS["ref-a"].caption));
    expect(row.description).toBe(REFS["ref-a"].caption);
    expect(p.onClose).not.toHaveBeenCalled();
    expect(p.onPostUpdated).toHaveBeenCalled();
    await pastDebounce();
    expect(draftSaves()).toEqual([]);
  });

  it("an open, untouched caption editor takes the fill, so its Save cannot clear it", async () => {
    rowTargets = [IG_TARGET];
    stubServer();
    render(<PlannerSlideout {...props()} />);
    fireEvent.click(await screen.findByTitle("Click to edit caption"));
    expect(editor().value).toBe("");

    await attach("ref-a");

    await waitFor(() => expect(editor().value).toBe(REFS["ref-a"].caption));
    await pastDebounce();
    expect(draftSaves()).toEqual([]);
  });

  it("an open caption editor with typed text keeps the creator's text", async () => {
    rowTargets = [IG_TARGET];
    stubServer();
    render(<PlannerSlideout {...props()} />);
    fireEvent.click(await screen.findByTitle("Click to edit caption"));
    fireEvent.change(editor(), { target: { value: "my own caption" } });

    await attach("ref-a");
    await waitFor(() => expect(row.referenceVideoId).toBe("ref-a"));

    expect(editor().value).toBe("my own caption");
    await pastDebounce();
    expect(editor().value).toBe("my own caption");
    expect(draftSaves()).toEqual([]);
  });
});
