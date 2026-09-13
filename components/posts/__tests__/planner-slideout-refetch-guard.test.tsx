// @vitest-environment jsdom
/**
 * PlannerSlideout — post-mutation refetch degrades gracefully.
 *
 * Regression coverage for the production "Unexpected end of JSON input"
 * schedule toast: every save/reschedule/retry/replace handler follows its
 * PATCH with `fetch(...).then((r) => r.json())` to reload the row. That
 * refetch used to be completely unguarded — if it came back non-ok or with
 * an empty body (the exact shape a bare 500 produces), `res.json()` threw a
 * raw parser SyntaxError straight into the SAME handler's `catch` block,
 * which then showed `err.message` (the raw parser text) as the toast.
 *
 * The mutation itself (the PATCH) had already SUCCEEDED by that point, so
 * the fix is NOT to fail the operation — it's to skip the stale-state
 * update and show a mild "saved, but refresh failed" toast instead. This
 * covers the caption-save handler (handleSaveCaption); all 9 refetch call
 * sites share the same `refetchExistingPost` helper.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, within, act, cleanup } from "@testing-library/react";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";

// ─── Mock surface (mirrors planner-slideout-caption-hint.test.tsx) ──────────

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

const toastErrorMock = vi.fn();
const toastSuccessMock = vi.fn();
const toastInfoMock = vi.fn();

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: toastSuccessMock,
    error: toastErrorMock,
    warning: vi.fn(),
    info: toastInfoMock,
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

// ─── Fixtures ────────────────────────────────────────────────────────────────

function slideoutProps(over: Record<string, unknown> = {}) {
  return {
    open: true,
    onClose: vi.fn(),
    campaignId: "camp-1",
    campaignName: "Campaign One",
    campaignColor: "#3b82f6",
    campaignAccounts: [],
    prefillDate: "2026-06-09",
    onPostCreated: vi.fn(),
    ...over,
  } as React.ComponentProps<typeof PlannerSlideout>;
}

function makeExistingPost() {
  return {
    id: "post-1",
    description: "A planned caption",
    script: null,
    hashtags: null,
    status: "SCHEDULED",
    rejectionReason: null,
    scheduledAt: "2026-06-10T12:00:00.000Z",
    createdAt: "2026-06-09T12:00:00.000Z",
    warmupScheduled: false,
    // A video AND at least one target — otherwise `isBlankDraftMode` treats
    // this as a blank draft and renders the create-form composer instead of
    // the view/edit UI the caption Edit/Save handler lives in.
    video: { id: "vid-1", filename: "clip.mp4", sizeBytes: "1000", mimeType: "video/mp4" },
    videoUrl: "https://signed.example/clip.mp4",
    campaign: { id: "camp-1", name: "Campaign One", color: "#3b82f6" },
    targets: [
      {
        id: "tgt-1",
        status: "SCHEDULED",
        publishedAt: null,
        viewCount: null,
        platformPostId: null,
        connectedAccount: { id: "acc-1", platform: "TIKTOK", username: "creator1" },
        metrics: null,
        tiktokPrivacyLevel: null,
        tiktokAllowComment: false,
        tiktokAllowDuet: false,
        tiktokAllowStitch: false,
        tiktokIsBrandOrganic: false,
        tiktokIsBrandedContent: false,
        igTrialReelType: null,
      },
    ],
    totalViews: 0,
    revenue: null,
    logs: [],
  };
}

class FakeEventSource {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close(): void {}
}

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  toastErrorMock.mockClear();
  toastSuccessMock.mockClear();
  toastInfoMock.mockClear();
  vi.stubGlobal("EventSource", FakeEventSource);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("Swello reschedule receipt", () => {
  it.each(["RECEIPT_PENDING", "UNKNOWN", "PARTIAL"])("keeps the editor open and avoids success for %s", async status => {
    const post = { ...makeExistingPost(), publishTransport: "SWELLO", scheduledAt: "2077-11-01T12:00:00Z" };
    vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => options?.method === "PATCH"
      ? new Response(JSON.stringify({ swelloEdit: { status: "RESULTS", results: [{ status }] } }), { status: 202 })
      : new Response(JSON.stringify(url === "/api/posts/post-1" ? post : {}))));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);
    fireEvent.click(await screen.findByRole("button", { name: "Change Time" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Update" })));
    expect(toastSuccessMock).not.toHaveBeenCalled();
    expect(toastInfoMock).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Update" })).toBeInTheDocument();
    expect(screen.getByText(/Last change request was not confirmed in the response/)).toBeInTheDocument();
  });
  it.each([200, 423, 409])("keeps confirmed, locked and failed responses distinct (%i)", async status => {
    const post = { ...makeExistingPost(), publishTransport: "SWELLO", scheduledAt: "2077-11-01T12:00:00Z" };
    vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => options?.method === "PATCH"
      ? new Response(JSON.stringify(status === 200 ? { swelloEdit: { status: "RESULTS", results: [{ status: "RECEIPT_CONFIRMED" }] } } : { error: "Synthetic refusal" }), { status })
      : new Response(JSON.stringify(url === "/api/posts/post-1" ? post : {}))));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);
    fireEvent.click(await screen.findByRole("button", { name: "Change Time" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Update" })));
    if (status === 200) { expect(toastSuccessMock).toHaveBeenCalledWith("Post rescheduled!"); expect(screen.queryByRole("button", { name: "Update" })).toBeNull(); }
    else { expect(toastSuccessMock).not.toHaveBeenCalled(); expect(toastErrorMock).toHaveBeenCalledWith(status === 423 ? "This post is locked by Swello. Contact support to change it." : "Synthetic refusal"); expect(screen.getByRole("button", { name: "Update" })).toBeInTheDocument(); }
  });
  it("refreshes returned times without replacing an unsaved caption", async () => {
    const post = makeExistingPost();
    let remoteScheduledFor = "2026-11-01T08:30:00Z";
    vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(url === "/api/posts/post-1" ? { ...post, targets: [{ ...post.targets[0], remoteScheduledFor, igFacebookCrosspost: true, connectedAccount: { id: "ig", platform: "INSTAGRAM", username: "shared" } }] } : {}))));
    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);
    await screen.findByText("A planned caption");
    fireEvent.click(within(screen.getByText("Caption").closest("div")!).getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByPlaceholderText("Write your caption..."), { target: { value: "Unsaved caption" } });
    vi.useFakeTimers();
    remoteScheduledFor = "2026-11-01T09:30:00Z";
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(screen.getByPlaceholderText("Write your caption...")).toHaveValue("Unsaved caption");
    expect(document.querySelector('time[datetime="2026-11-01T09:30:00Z"]')).not.toBeNull();
    expect(screen.getByText(/INSTAGRAM \+ FACEBOOK/)).toBeInTheDocument();
  });
});

describe("PlannerSlideout — caption-save refetch guard", () => {
  it("PATCH succeeds but the follow-up GET returns an empty 500: mild toast, no raw parser text, no crash", async () => {
    let patchLanded = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : String(input);
        const method = init?.method ?? "GET";

        if (url.includes("/api/posts/post-1") && method === "PATCH") {
          patchLanded = true;
          return { ok: true, json: async () => ({}) } as Response;
        }
        if (url.includes("/api/posts/post-1") && method === "GET") {
          if (patchLanded) {
            // The mutation succeeded; the refetch that follows it comes back
            // as a bare 500 with an EMPTY body — the exact production shape.
            return { ok: false, status: 500, text: async () => "" } as Response;
          }
          return { ok: true, json: async () => makeExistingPost() } as Response;
        }
        return { ok: false, status: 404, json: async () => ({}) } as Response;
      }),
    );

    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    await screen.findByText("A planned caption");

    const captionRow = screen.getByText("Caption").closest("div")!;
    fireEvent.click(within(captionRow).getByRole("button", { name: "Edit" }));

    const textarea = screen.getByPlaceholderText("Write your caption...");
    fireEvent.change(textarea, { target: { value: "An updated caption" } });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });

    // The mutation's own success toast still fires — the PATCH itself
    // succeeded and is not what failed.
    expect(toastSuccessMock).toHaveBeenCalledWith("Caption updated!");

    // The refetch failure degrades to the shared mild toast — never the raw
    // "Unexpected end of JSON input" parser exception.
    expect(toastErrorMock).toHaveBeenCalledWith(
      "Saved, but refreshing the post failed. Reload the page to see the latest.",
    );
    for (const call of toastErrorMock.mock.calls) {
      expect(String(call[0])).not.toMatch(/Unexpected end of JSON input/i);
    }

    // The stale state update was skipped — the caption block still reads the
    // OLD server value, not "An updated caption" (there was nothing valid to
    // apply the update to) and edit mode is closed (the mutation succeeded).
    expect(screen.getByText("A planned caption")).toBeInTheDocument();
  });

  it("PATCH succeeds and the follow-up GET succeeds: unchanged happy path, no error toast", async () => {
    const updatedPost = { ...makeExistingPost(), description: "An updated caption" };
    let patchLanded = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : String(input);
        const method = init?.method ?? "GET";

        if (url.includes("/api/posts/post-1") && method === "PATCH") {
          patchLanded = true;
          return { ok: true, json: async () => ({}) } as Response;
        }
        if (url.includes("/api/posts/post-1") && method === "GET") {
          const body = patchLanded ? updatedPost : makeExistingPost();
          // The mount-time load calls `res.json()` directly; the post-PATCH
          // refetch goes through `safeJson`, which reads `res.text()`. Both
          // must be implemented on the same mocked Response.
          return {
            ok: true,
            json: async () => body,
            text: async () => JSON.stringify(body),
          } as Response;
        }
        return { ok: false, status: 404, json: async () => ({}) } as Response;
      }),
    );

    render(<PlannerSlideout {...slideoutProps({ existingPostId: "post-1" })} />);

    await screen.findByText("A planned caption");

    const captionRow = screen.getByText("Caption").closest("div")!;
    fireEvent.click(within(captionRow).getByRole("button", { name: "Edit" }));

    const textarea = screen.getByPlaceholderText("Write your caption...");
    fireEvent.change(textarea, { target: { value: "An updated caption" } });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });

    expect(toastSuccessMock).toHaveBeenCalledWith("Caption updated!");
    expect(toastErrorMock).not.toHaveBeenCalled();
    // The refresh succeeded, so the new server value IS applied.
    await screen.findByText("An updated caption");
  });
});
