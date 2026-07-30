// @vitest-environment jsdom
/**
 * Blank-draft early attach → public brand review URL under the video upload.
 *
 * Owner complaint (2026-07-28): Post Details slideout showed File/Drive +
 * preview + Schedule with NO public URL under the upload. Root cause: blank-
 * draft create form kept the File local until Schedule submit, so
 * syncReviewLinkForPost never ran and ReviewLinkShare only mounted in
 * renderExistingPost.
 *
 * Pins:
 *  1. A blank draft that already has video + reviewLink (after early-attach
 *     or reopen) stays in create form and renders ReviewLinkShare under Video.
 *  2. Selecting a file on a blank draft presigns, uploads, PATCHes videoId,
 *     refetches, and surfaces the review link under the upload.
 *  3. Kill-switch / null reviewLink still renders nothing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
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

const { toastMock } = vi.hoisted(() => ({
  toastMock: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toastMock }));

vi.mock("next/dynamic", () => ({
  default: () => {
    const DynamicStub = () => null;
    return DynamicStub;
  },
}));

vi.mock("@/components/campaigns/InspirationSection", () => ({
  InspirationSection: () => null,
}));

const TOKEN = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
const REVIEW_URL = `https://app.rippleugc.com/review/${TOKEN}`;

function slideoutProps(over: Record<string, unknown> = {}) {
  return {
    open: true,
    onClose: vi.fn(),
    campaignId: "camp-1",
    campaignName: "Campaign One",
    campaignColor: "#3b82f6",
    campaignAccounts: [
      {
        id: "acc-1",
        platform: "TIKTOK",
        username: "creator1",
        tokenExpiresAt: null,
      },
    ],
    prefillDate: "2026-06-09",
    onPostCreated: vi.fn(),
    onPostUpdated: vi.fn(),
    ...over,
  } as React.ComponentProps<typeof PlannerSlideout>;
}

function makeBlankDraft(overrides: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    description: "",
    script: null,
    hashtags: null,
    status: "SCHEDULED",
    rejectionReason: null,
    scheduledAt: "2026-06-10T12:00:00.000Z",
    createdAt: "2026-06-09T12:00:00.000Z",
    warmupScheduled: false,
    video: null,
    videoUrl: null,
    campaign: { id: "camp-1", name: "Campaign One", color: "#3b82f6" },
    targets: [],
    totalViews: 0,
    revenue: null,
    logs: [],
    reviewLink: null,
    ...overrides,
  };
}

class FakeEventSource {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close(): void {}
}

/** Minimal XHR that resolves a successful PUT for the early-attach upload. */
class FakeXHR {
  static last: FakeXHR | null = null;
  upload = {
    addEventListener: (type: string, cb: (e: ProgressEvent) => void) => {
      if (type === "progress") this._onProgress = cb;
    },
  };
  status = 200;
  private _onLoad: (() => void) | null = null;
  private _onError: (() => void) | null = null;
  private _onProgress: ((e: ProgressEvent) => void) | null = null;

  constructor() {
    FakeXHR.last = this;
  }

  addEventListener(type: string, cb: () => void) {
    if (type === "load") this._onLoad = cb;
    if (type === "error") this._onError = cb;
  }

  open() {}
  setRequestHeader() {}
  send() {
    this._onProgress?.({
      lengthComputable: true,
      loaded: 50,
      total: 100,
    } as ProgressEvent);
    queueMicrotask(() => this._onLoad?.());
  }
}

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  toastMock.success.mockClear();
  toastMock.error.mockClear();
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("XMLHttpRequest", FakeXHR as unknown as typeof XMLHttpRequest);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("PlannerSlideout — blank-draft review link under upload", () => {
  it("create form shows ReviewLinkShare under Video when draft already has video + reviewLink", async () => {
    const post = makeBlankDraft({
      video: {
        id: "vid-1",
        filename: "clip.mp4",
        sizeBytes: "1000",
        mimeType: "video/mp4",
      },
      reviewLink: {
        state: "ACTIVE",
        url: REVIEW_URL,
        expiresAt: "2026-08-01T00:00:00.000Z",
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : String(input);
        if (url.includes("/api/posts/post-1")) {
          return { ok: true, json: async () => post };
        }
        return { ok: false, json: async () => ({}) };
      }),
    );

    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    // Still the create form (Schedule CTA), not a stranded existing-post view.
    expect(await screen.findByRole("button", { name: /Schedule Post/i })).toBeTruthy();

    const underUpload = await screen.findByTestId("create-form-review-link");
    expect(underUpload.querySelector('[data-testid="review-link-share"]')).toBeTruthy();
    expect(screen.getByTestId("review-link-url")).toHaveAttribute("href", REVIEW_URL);

    // Review link sits inside the Video block, before Schedule.
    const videoLabel = screen.getByText("Video", { selector: "label" });
    // By testid, not text: the schedule field's LABEL now reads "Publish no
    // earlier than" while the creator approval hold is on (it defaults on).
    // This assertion is about ordering, not copy.
    const scheduleLabel = screen.getByTestId("schedule-label");
    const pos = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(pos(videoLabel, underUpload)).toBe(true);
    expect(pos(underUpload, scheduleLabel)).toBe(true);
  });

  it("file pick on blank draft uploads, PATCHes videoId, and surfaces the review link", async () => {
    let current = makeBlankDraft();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : String(input);
      const method = (init?.method ?? "GET").toUpperCase();

      if (url.includes("/api/videos/presign") && method === "POST") {
        const body = {
          videoId: "vid-new",
          uploadUrl: "https://upload.example/put",
        };
        return {
          ok: true,
          json: async () => body,
          text: async () => JSON.stringify(body),
        };
      }
      if (url.includes("/api/posts/post-1") && method === "PATCH") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { videoId?: string };
        if (body.videoId === "vid-new") {
          current = makeBlankDraft({
            video: {
              id: "vid-new",
              filename: "take.mp4",
              sizeBytes: "2048",
              mimeType: "video/mp4",
            },
            reviewLink: {
              state: "ACTIVE",
              url: REVIEW_URL,
              expiresAt: "2026-08-01T00:00:00.000Z",
            },
          });
        }
        const payload = { ok: true, ...current };
        return {
          ok: true,
          json: async () => payload,
          text: async () => JSON.stringify(payload),
        };
      }
      if (url.includes("/api/posts/post-1")) {
        return {
          ok: true,
          json: async () => current,
          text: async () => JSON.stringify(current),
        };
      }
      return {
        ok: false,
        json: async () => ({}),
        text: async () => "{}",
      };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);
    await screen.findByRole("button", { name: /Schedule Post/i });

    const input = document.body.querySelector(
      'input[type="file"][accept="video/*"]',
    ) as HTMLInputElement;
    expect(input).toBeTruthy();

    const file = new File(["fake-bytes"], "take.mp4", { type: "video/mp4" });
    Object.defineProperty(input, "files", {
      configurable: true,
      value: {
        0: file,
        length: 1,
        item: (i: number) => (i === 0 ? file : null),
        [Symbol.iterator]: function* () {
          yield file;
        },
      },
    });
    fireEvent.change(input);

    await waitFor(() => {
      expect(screen.getByTestId("create-form-review-link")).toBeTruthy();
    });
    expect(screen.getByTestId("review-link-url")).toHaveAttribute("href", REVIEW_URL);

    const videoPatchCalls = fetchMock.mock.calls.filter(([u, init]) => {
      if (!String(u).includes("/api/posts/post-1")) return false;
      if (String((init as RequestInit | undefined)?.method ?? "GET").toUpperCase() !== "PATCH") {
        return false;
      }
      const body = JSON.parse(String((init as RequestInit | undefined)?.body ?? "{}"));
      return body.videoId === "vid-new";
    });
    expect(videoPatchCalls.length).toBe(1);
    expect(toastMock.success).toHaveBeenCalled();
  });

  it("renders nothing under upload when reviewLink is null (kill switch / ineligible)", async () => {
    const post = makeBlankDraft({
      video: {
        id: "vid-1",
        filename: "clip.mp4",
        sizeBytes: "1000",
        mimeType: "video/mp4",
      },
      reviewLink: null,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : String(input);
        if (url.includes("/api/posts/post-1")) {
          return { ok: true, json: async () => post };
        }
        return { ok: false, json: async () => ({}) };
      }),
    );

    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);
    await screen.findByRole("button", { name: /Schedule Post/i });
    expect(screen.queryByTestId("create-form-review-link")).toBeNull();
    expect(screen.queryByTestId("review-link-share")).toBeNull();
  });
});
