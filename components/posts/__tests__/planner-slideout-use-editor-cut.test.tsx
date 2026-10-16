// @vitest-environment jsdom
/**
 * PlannerSlideout: "Use this video" on an editor's delivered cut makes it the
 * post's final video, in the same session.
 *
 * Owner, 2026-10-15: *"If an editor sends back a video to Ripple and I approve
 * it, I should be able to just post it. Right now, when I try to schedule the
 * post, it says, 'Select the video file'"* and *"if I hit use video that si the
 * final video file"*.
 *
 * A planner row with no targets renders the create form (blank-draft mode).
 * Its submit guard and its Final video box read `persistedVideoId`, which only
 * the load hydration and the upload paths set. Accepting the cut wrote the
 * post's `videoId` server-side and left `persistedVideoId` empty, so the form
 * showed an empty dropzone under "This is the video the post publishes." and
 * Schedule refused with "Please select a video file." until a reopen.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";

const toastError = vi.fn();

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

const NO_VIDEO = "Please select a video file.";
const CUT = { id: "cut-1", filename: "eason-higgsfield.mp4" };

/** A target-less draft (so the create form renders) holding a delivered cut. */
function draft(accepted: boolean) {
  return {
    id: "post-1",
    description: "",
    script: null,
    hashtags: null,
    status: "SCHEDULED",
    rejectionReason: null,
    scheduledAt: null,
    createdAt: "2026-10-14T12:00:00.000Z",
    warmupScheduled: false,
    creativePhase: "EDITED",
    videoId: accepted ? CUT.id : null,
    video: accepted
      ? { id: CUT.id, filename: CUT.filename, sizeBytes: "1048576", mimeType: "video/mp4" }
      : null,
    videoUrl: null,
    editedVideo: CUT,
    editedVideoUrl: "https://cdn.example.com/cut-1.mp4",
    campaign: { id: "camp-1", name: "Personal Brand", color: "#3b82f6" },
    targets: [],
    totalViews: 0,
    revenue: null,
    logs: [],
  };
}

const patches: unknown[] = [];

function stubFetch() {
  let accepted = false;
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/posts/post-1/deliveries")) {
        return { ok: true, json: async () => ({ deliveries: [] }) };
      }
      if (url.endsWith("/api/posts/post-1/edit-request")) {
        return { ok: true, json: async () => ({ request: null }) };
      }
      if (url.endsWith("/api/posts/post-1") && method === "PATCH") {
        patches.push(JSON.parse(String(init?.body ?? "{}")));
        accepted = true;
        return { ok: true, json: async () => ({}) };
      }
      if (url.endsWith("/api/posts/post-1")) {
        return { ok: true, json: async () => draft(accepted) };
      }
      return { ok: false, json: async () => ({}) };
    }),
  );
}

function renderDraft() {
  return render(
    <PlannerSlideout
      open
      onClose={vi.fn()}
      campaignId="camp-1"
      campaignName="Personal Brand"
      campaignColor="#3b82f6"
      campaignAccounts={[]}
      prefillDate="2026-10-16"
      existingPostId="post-1"
      onPostCreated={vi.fn()}
    />,
  );
}

/** The slideout renders through a portal, so the form is not in `container`. */
function submit() {
  const form = document.querySelector("form");
  expect(form).not.toBeNull();
  fireEvent.submit(form!);
}

beforeEach(() => {
  localStorage.clear();
  patches.length = 0;
  toastError.mockClear();
  vi.unstubAllGlobals();
  stubFetch();
});

describe("PlannerSlideout: an accepted editor cut is the final video", () => {
  it("before accepting, Schedule still asks for a video (the guard is live)", async () => {
    renderDraft();
    await screen.findByTestId("editor-delivery-use");
    submit();
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(NO_VIDEO));
  });

  it("after Use this video, the Final video box holds the cut and Schedule moves past the video check", async () => {
    renderDraft();
    fireEvent.click(await screen.findByTestId("editor-delivery-use"));

    await waitFor(() => expect(patches).toContainEqual({ videoId: CUT.id }));
    // The box says what it holds, not an empty dropzone under the green card.
    expect(await screen.findByText("Your editor's cut, ready to schedule")).toBeInTheDocument();
    expect(screen.getByText(CUT.filename, { selector: "p.truncate" })).toBeInTheDocument();
    expect(screen.queryByText("Click or drag to upload")).not.toBeInTheDocument();

    submit();
    // The next refusal is the accounts one: the video check passed.
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(toastError).not.toHaveBeenCalledWith(NO_VIDEO);
  });

  it("a reopen after accepting also hydrates the cut as the final video", async () => {
    // The row was accepted in an earlier session: the load hydration path.
    vi.unstubAllGlobals();
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : String(input);
        if (url.endsWith("/deliveries")) return { ok: true, json: async () => ({ deliveries: [] }) };
        if (url.endsWith("/edit-request")) return { ok: true, json: async () => ({ request: null }) };
        if (url.endsWith("/api/posts/post-1")) return { ok: true, json: async () => draft(true) };
        return { ok: false, json: async () => ({}) };
      }),
    );
    renderDraft();
    expect(await screen.findByText("Your editor's cut, ready to schedule")).toBeInTheDocument();
    submit();
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(toastError).not.toHaveBeenCalledWith(NO_VIDEO);
  });
});
