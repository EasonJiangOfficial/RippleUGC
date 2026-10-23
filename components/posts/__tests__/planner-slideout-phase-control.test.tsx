// @vitest-environment jsdom
/**
 * PlannerSlideout — the phase control on a PUBLISHED post.
 *
 * Owner, 2026-10-17: "Once a post has gone up move the post to posted status
 * but dont force to be there, if the user tries to move it out that should be
 * allowed also on the slideout when you click on a post row".
 *
 * The slideout of a published row offers the phase picker; picking a phase
 * sends PATCH { creativePhase } and nothing else (no schedule, accounts,
 * caption or media), and a refused PATCH puts the old phase back.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { id: "user-1", email: "u@example.com" } }, status: "authenticated" }),
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toast }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/components/campaigns/InspirationSection", () => ({ InspirationSection: () => null }));

class FakeEventSource {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close(): void {}
}

const publishedPost = {
  id: "post-1",
  description: "No more hunting",
  script: null,
  hashtags: null,
  status: "PUBLISHED",
  creativePhase: "POSTED",
  publishTransport: "SWELLO",
  rejectionReason: null,
  scheduledAt: "2026-10-16T12:00:00.000Z",
  createdAt: "2026-10-15T12:00:00.000Z",
  warmupScheduled: false,
  video: { id: "v1", filename: "clip.mp4", sizeBytes: "1000", mimeType: "video/mp4" },
  videoUrl: null,
  campaign: { id: "camp-1", name: "Campaign One", color: "#3b82f6" },
  targets: [
    {
      id: "tgt-1", status: "PUBLISHED", publishedAt: "2026-10-16T12:00:00.000Z", viewCount: 120, platformPostId: "ig1",
      connectedAccount: { id: "acc-1", platform: "INSTAGRAM", username: "creator1" }, metrics: null,
      tiktokPrivacyLevel: null, tiktokAllowComment: false, tiktokAllowDuet: false, tiktokAllowStitch: false,
      tiktokIsBrandOrganic: false, tiktokIsBrandedContent: false, igTrialReelType: null,
    },
  ],
  totalViews: 120,
  revenue: null,
  logs: [],
};

// A planned row: the planner pre-creates the draft before it opens the
// slideout, so it has an id and a phase but no targets — the create form.
const plannedPost = {
  ...publishedPost,
  description: "Animation storytelling -> UGC",
  status: "DRAFT",
  creativePhase: "NOT_STARTED",
  publishTransport: null,
  video: null,
  targets: [],
  totalViews: 0,
};

function stubFetch(patchOk: boolean, post: typeof publishedPost | typeof plannedPost = publishedPost) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.includes("/api/posts/post-1") && method === "PATCH") {
      const body = patchOk ? { ...post, creativePhase: "FEEDBACK" } : { error: "Nope" };
      return { ok: patchOk, status: patchOk ? 200 : 409, json: async () => body, text: async () => JSON.stringify(body) };
    }
    if (url.includes("/api/posts/post-1")) {
      return { ok: true, status: 200, json: async () => post, text: async () => JSON.stringify(post) };
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
  }));
  return calls;
}

function props(onPostUpdated = vi.fn()) {
  return {
    open: true, onClose: vi.fn(), campaignId: "camp-1", campaignName: "Campaign One", campaignColor: "#3b82f6",
    campaignAccounts: [], prefillDate: "2026-10-16", onPostCreated: vi.fn(), onPostUpdated, existingPostId: "post-1",
  } as React.ComponentProps<typeof PlannerSlideout>;
}

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  Object.values(toast).forEach((fn) => fn.mockReset());
});

describe("PlannerSlideout — phase control on a published post", () => {
  it("moves a published post out of Posted with a phase-only PATCH", async () => {
    const calls = stubFetch(true);
    const onPostUpdated = vi.fn();
    render(<PlannerSlideout {...props(onPostUpdated)} />);

    const trigger = await screen.findByRole("button", { name: "Change creative phase, currently Posted" });
    expect(trigger).not.toBeDisabled();
    await userEvent.click(trigger);
    await userEvent.click(await screen.findByRole("menuitem", { name: /Feedback/ }));

    await waitFor(() => expect(onPostUpdated).toHaveBeenCalled());
    const patches = calls.filter((c) => c.method === "PATCH");
    expect(patches).toEqual([{ url: "/api/posts/post-1", method: "PATCH", body: { creativePhase: "FEEDBACK" } }]);
    expect(screen.getByRole("button", { name: "Change creative phase, currently Feedback" })).toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("puts the old phase back and says so when the PATCH is refused", async () => {
    stubFetch(false);
    const onPostUpdated = vi.fn();
    render(<PlannerSlideout {...props(onPostUpdated)} />);

    await userEvent.click(await screen.findByRole("button", { name: "Change creative phase, currently Posted" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: /Filming/ }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Nope"));
    expect(screen.getByRole("button", { name: "Change creative phase, currently Posted" })).toBeInTheDocument();
    expect(onPostUpdated).not.toHaveBeenCalled();
  });
});

describe("PlannerSlideout — phase control on a planned row", () => {
  // Owner, 2026-10-17: "why am i not able to chnage the status of a row in the
  // slideout" — over a planned row's slideout (the create form) with no phase
  // control anywhere.
  it("offers the picker on a planned row and sends PATCH { creativePhase } only", async () => {
    const calls = stubFetch(true, plannedPost);
    const onPostUpdated = vi.fn();
    render(<PlannerSlideout {...props(onPostUpdated)} />);

    const row = await screen.findByTestId("slideout-planned-phase");
    expect(row).toHaveTextContent("Phase");
    const trigger = screen.getByRole("button", { name: "Change creative phase, currently Not started" });
    await userEvent.click(trigger);
    await userEvent.click(await screen.findByRole("menuitem", { name: /Feedback/ }));

    await waitFor(() => expect(onPostUpdated).toHaveBeenCalled());
    const patches = calls.filter((c) => c.method === "PATCH");
    expect(patches).toEqual([{ url: "/api/posts/post-1", method: "PATCH", body: { creativePhase: "FEEDBACK" } }]);
    expect(screen.getByRole("button", { name: "Change creative phase, currently Feedback" })).toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("puts a planned row's old phase back when the PATCH is refused", async () => {
    stubFetch(false, plannedPost);
    const onPostUpdated = vi.fn();
    render(<PlannerSlideout {...props(onPostUpdated)} />);

    await userEvent.click(await screen.findByRole("button", { name: "Change creative phase, currently Not started" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: /Filming/ }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Nope"));
    expect(screen.getByRole("button", { name: "Change creative phase, currently Not started" })).toBeInTheDocument();
    expect(onPostUpdated).not.toHaveBeenCalled();
  });

  it("locks the picker while its PATCH is in flight, as the planner row does", async () => {
    let release: (() => void) | null = null;
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : String(input);
      if (url.includes("/api/posts/post-1") && init?.method === "PATCH") {
        await new Promise<void>((resolve) => { release = resolve; });
        return { ok: true, status: 200, json: async () => ({}), text: async () => "{}" };
      }
      if (url.includes("/api/posts/post-1")) {
        return { ok: true, status: 200, json: async () => plannedPost, text: async () => JSON.stringify(plannedPost) };
      }
      return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
    }));
    render(<PlannerSlideout {...props()} />);

    await userEvent.click(await screen.findByRole("button", { name: "Change creative phase, currently Not started" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: /Editing/ }));
    const pending = await screen.findByRole("button", { name: "Change creative phase, currently Editing" });
    await waitFor(() => expect(pending).toBeDisabled());
    release!();
    await waitFor(() => expect(screen.getByRole("button", { name: "Change creative phase, currently Editing" })).not.toBeDisabled());
  });

  it("shows no phase on a brand-new compose (no row yet)", async () => {
    stubFetch(true);
    render(<PlannerSlideout {...props()} existingPostId={undefined} />);

    expect(await screen.findByRole("dialog", { name: "New Post" })).toBeInTheDocument();
    expect((await screen.findAllByText(/Caption/)).length).toBeGreaterThan(0);
    expect(screen.queryByTestId("slideout-planned-phase")).toBeNull();
    expect(screen.queryByTestId("slideout-phase-pill")).toBeNull();
    expect(screen.queryByRole("button", { name: /Change creative phase/ })).toBeNull();
  });
});
