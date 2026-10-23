// @vitest-environment jsdom
/**
 * PlannerSlideout: a video attached from Google Drive is an attached video.
 *
 * Owner, 2026-10-22: *"there a bug where if you attach a vid from google drive
 * after it's done attaching the link clears and when I try to scheudle it asks
 * me to attach a drive link"*.
 *
 * On a blank draft, "Attach from Drive" downloads the file, PATCHes the draft's
 * videoId and clears the link box. The form stayed in Drive mode, where the
 * attached-video card never renders, and Schedule's drive-mode guard refused on
 * the now-empty box with "Please enter a Google Drive link." even though the
 * draft already held the video.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";

const toastError = vi.fn();
const toastInfo = vi.fn();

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
    error: toastError,
    warning: vi.fn(),
    info: toastInfo,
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

const NEED_LINK = "Please enter a Google Drive link.";
const LINK = "https://drive.google.com/file/d/abc/view";
const PLACEHOLDER = "https://drive.google.com/file/d/...";

const IG_ACCOUNT = {
  id: "acc-ig-1",
  platform: "INSTAGRAM",
  username: "iggy",
  boostedFacebookCrosspost: null,
  tokenExpiresAt: null,
  provider: "POST_FOR_ME",
};

function blankDraft(video: Record<string, unknown> | null) {
  return {
    id: "post-1",
    description: "Morning routine",
    script: null,
    hashtags: null,
    status: "SCHEDULED",
    rejectionReason: null,
    scheduledAt: "2030-06-10T12:00:00.000Z",
    createdAt: "2030-06-09T12:00:00.000Z",
    warmupScheduled: false,
    videoId: video ? video.id : null,
    video,
    videoUrl: null,
    campaign: { id: "camp-1", name: "Personal Brand", color: "#3b82f6", brandId: null },
    creatorRequireApproval: false,
    targets: [],
    totalViews: 0,
    revenue: null,
    logs: [],
  };
}

type Call = { url: string; method: string; body: Record<string, unknown> | null };
let calls: Call[] = [];

function stubServer(opts: { driveOk?: boolean; driveGate?: Promise<void> } = {}) {
  const driveOk = opts.driveOk ?? true;
  let video: Record<string, unknown> | null = null;
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      let body: Record<string, unknown> | null = null;
      if (typeof init?.body === "string") {
        try {
          body = JSON.parse(init.body) as Record<string, unknown>;
        } catch {
          body = null;
        }
      }
      calls.push({ url, method, body });

      if (url.includes("/api/videos/from-drive")) {
        if (opts.driveGate) await opts.driveGate;
        return driveOk
          ? { ok: true, json: async () => ({ videoId: "vid-drive", filename: "drive.mp4" }) }
          : { ok: false, json: async () => ({ error: "Drive file is not shared" }) };
      }
      if (url.endsWith("/api/posts/post-1") && method === "PATCH") {
        if (body && "videoId" in body && !("postToAccountIds" in body)) {
          video = body.videoId
            ? { id: body.videoId, filename: "drive.mp4", sizeBytes: "1048576", mimeType: "video/mp4" }
            : null;
        }
        return { ok: true, json: async () => blankDraft(video) };
      }
      if (url.endsWith("/api/posts/post-1")) {
        return { ok: true, json: async () => blankDraft(video) };
      }
      if (url.endsWith("/api/posts") && method === "POST") {
        return { ok: true, json: async () => ({ id: "post-new" }) };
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
    onPostCreated: vi.fn(),
    ...over,
  } as React.ComponentProps<typeof PlannerSlideout>;
}

const driveCalls = () => calls.filter((c) => c.url.includes("/api/videos/from-drive"));

/** The compose-form PATCH/POST that finalizes the post (never an autosave). */
const finalizeCall = () =>
  calls.find(
    (c) =>
      (c.method === "PATCH" || c.method === "POST") &&
      c.url.includes("/api/posts") &&
      !!c.body &&
      ("postToAccountIds" in c.body || "accountIds" in c.body),
  );

async function attachFromDrive() {
  fireEvent.click(await screen.findByRole("button", { name: /^drive$/i }));
  fireEvent.change(screen.getByPlaceholderText(PLACEHOLDER), { target: { value: LINK } });
  fireEvent.click(screen.getByRole("button", { name: "Attach from Drive" }));
}

const schedule = () => fireEvent.click(screen.getByRole("button", { name: /schedule post/i }));

beforeEach(() => {
  localStorage.clear();
  calls = [];
  toastError.mockClear();
  toastInfo.mockClear();
  vi.unstubAllGlobals();
});

describe("PlannerSlideout: a Drive-attached video on a blank draft", () => {
  it("shows the attached card and schedules with the attached video", async () => {
    stubServer();
    render(<PlannerSlideout {...props({ existingPostId: "post-1" })} />);
    await attachFromDrive();

    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({ method: "PATCH", body: { videoId: "vid-drive" } }),
      ),
    );
    // The attach finished: the link box was cleared on success.
    await waitFor(() => expect(screen.queryByDisplayValue(LINK)).not.toBeInTheDocument());

    // The owner's step: press Schedule. It must not ask for a Drive link.
    schedule();
    await waitFor(() => expect(finalizeCall() ?? toastError.mock.calls[0]).toBeDefined());
    expect(toastError).not.toHaveBeenCalledWith(NEED_LINK);
    expect(finalizeCall()!.body).toHaveProperty("videoId", "vid-drive");

    // The box says what it holds.
    expect(screen.getByText("Attached from Drive, ready to schedule")).toBeInTheDocument();
    expect(screen.getByText("drive.mp4", { selector: "p.truncate" })).toBeInTheDocument();
    // The bytes were already fetched once; Schedule must not download again.
    expect(driveCalls()).toHaveLength(1);
  });

  it("schedules the attached video even from the Drive tab with an empty box", async () => {
    stubServer();
    render(<PlannerSlideout {...props({ existingPostId: "post-1" })} />);
    await attachFromDrive();
    await waitFor(() => expect(screen.queryByDisplayValue(LINK)).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /^drive$/i }));
    expect(screen.getByPlaceholderText(PLACEHOLDER)).toHaveValue("");
    // The Drive tab says a video is attached, so Schedule from here is no surprise.
    expect(
      screen.getByText("drive.mp4 is attached. Paste a link to replace it."),
    ).toBeInTheDocument();

    schedule();
    await waitFor(() => expect(finalizeCall() ?? toastError.mock.calls[0]).toBeDefined());
    expect(toastError).not.toHaveBeenCalledWith(NEED_LINK);
    expect(finalizeCall()!.body).toHaveProperty("videoId", "vid-drive");
    expect(driveCalls()).toHaveLength(1);
  });

  it("a submit while the attach is in flight does not download a second time", async () => {
    let release!: () => void;
    stubServer({ driveGate: new Promise<void>((r) => (release = r)) });
    render(<PlannerSlideout {...props({ existingPostId: "post-1" })} />);
    await attachFromDrive();
    await waitFor(() => expect(driveCalls()).toHaveLength(1));

    // Enter in a field submits the form even though the button is disabled.
    fireEvent.submit(screen.getByPlaceholderText(PLACEHOLDER).closest("form")!);
    expect(toastInfo).toHaveBeenCalledWith(
      "Still working on your video. Try again in a moment.",
    );

    release();
    await waitFor(() => expect(screen.getByText("Attached from Drive, ready to schedule")).toBeInTheDocument());
    expect(driveCalls()).toHaveLength(1);
    expect(finalizeCall()).toBeUndefined();
  });

  it("a failed attach keeps the link in the box and stays on the Drive tab", async () => {
    stubServer({ driveOk: false });
    render(<PlannerSlideout {...props({ existingPostId: "post-1" })} />);
    await attachFromDrive();

    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Drive file is not shared"));
    expect(screen.getByPlaceholderText(PLACEHOLDER)).toHaveValue(LINK);
    expect(screen.queryByText("Attached from Drive, ready to schedule")).not.toBeInTheDocument();
  });
});

describe("PlannerSlideout: brand-new composer Drive path is unchanged", () => {
  it("still refuses an empty Drive link", async () => {
    stubServer();
    render(<PlannerSlideout {...props()} />);
    fireEvent.click(await screen.findByRole("button", { name: /^drive$/i }));
    schedule();
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(NEED_LINK));
    expect(finalizeCall()).toBeUndefined();
  });

  it("downloads the link on Schedule and POSTs that video", async () => {
    stubServer();
    render(<PlannerSlideout {...props()} />);
    fireEvent.click(await screen.findByRole("button", { name: /^drive$/i }));
    expect(screen.queryByRole("button", { name: "Attach from Drive" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText(PLACEHOLDER), { target: { value: LINK } });
    schedule();

    await waitFor(() => expect(finalizeCall()).toBeDefined());
    expect(driveCalls()).toHaveLength(1);
    expect(driveCalls()[0].body).toEqual({ driveUrl: LINK });
    expect(finalizeCall()!.method).toBe("POST");
    expect(finalizeCall()!.body).toHaveProperty("videoId", "vid-drive");
  });
});
