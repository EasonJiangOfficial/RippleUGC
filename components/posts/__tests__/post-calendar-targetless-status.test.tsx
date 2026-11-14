// @vitest-environment jsdom
/**
 * PostCalendar — owner 2026-08-03 (raised twice): "there shouldn't be this
 * incomplete thing... on the rows". Task #129 originally made a targetless
 * SCHEDULED row read as an "Incomplete" pill instead of "SCHEDULED" in the
 * month view's "selected day" detail panel. That row-level marker is now
 * REMOVED per the owner's explicit ask — this pins that every row in that
 * panel always shows the plain status badge, never the pill, regardless of
 * whether the row is genuinely broken or mid-pipeline. The predicate itself
 * (lib/posts/targetless-status.ts) is untouched and still backs the
 * server-side alert sweep (lib/posts/recover-scheduled.ts).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PostCalendar } from "@/components/posts/PostCalendar";
import { TARGETLESS_INCOMPLETE_LABEL } from "@/lib/posts/targetless-status";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}));

const TODAY = new Date();

function makePost(overrides: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    description: "A post",
    status: "SCHEDULED",
    scheduledAt: new Date(
      TODAY.getFullYear(),
      TODAY.getMonth(),
      TODAY.getDate(),
      12,
      0,
      0,
    ).toISOString(),
    targets: [],
    ...overrides,
  };
}

function stubFetchWithPosts(posts: unknown[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : String(input);
      if (url.endsWith("/api/posts")) {
        return { ok: true, status: 200, json: async () => posts } as Response;
      }
      return { ok: false, status: 404, json: async () => ({}) } as Response;
    }),
  );
}

/** Opens TODAY in the Day view, where the status badge under test renders
 *  (via clicking today's date in the week header). The month view's old
 *  "selected day" panel is gone (owner, 2026-11-14: Metricool-style calendar). */
async function openTodayPanel() {
  render(<PostCalendar />);
  await screen.findByRole("button", { name: "Today" });
  const daySpan = await screen.findByText(String(TODAY.getDate()), {
    selector: "span",
  });
  fireEvent.click(daySpan.closest('[role="button"]')!);
  await waitFor(() => {
    expect(screen.getByText("A post")).toBeInTheDocument();
  });
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe("PostCalendar — Incomplete pill removed from rows (owner 2026-08-03)", () => {
  it("drops the pill for a finished video with zero targets — but does NOT then claim SCHEDULED", async () => {
    // The pill is gone, as asked. What must NOT come back with it is the
    // false promise underneath: this post has a video and no targets, so the
    // publish worker's `targets.length > 0` precondition means it can never
    // go out. Printing the raw status here would re-introduce exactly the
    // lie task #129 was created to remove — so the ordinary badge (same
    // variant, no icon, no alert colour) reads the honest label instead.
    stubFetchWithPosts([
      makePost({ video: { id: "v1", filename: "clip.mp4" } }),
    ]);
    await openTodayPanel();
    expect(screen.queryByText(TARGETLESS_INCOMPLETE_LABEL)).toBeNull();
    expect(screen.queryByText("SCHEDULED")).toBeNull();
    expect(screen.getByText("NOT SCHEDULED")).toBeInTheDocument();
  });

  it("also shows the plain SCHEDULED badge for a genuinely mid-pipeline row (videoless + a live campaign)", async () => {
    stubFetchWithPosts([makePost({ campaignId: "camp-1" })]);
    await openTodayPanel();
    expect(screen.queryByText(TARGETLESS_INCOMPLETE_LABEL)).toBeNull();
    expect(screen.getByText("SCHEDULED")).toBeInTheDocument();
  });

  it("shows the normal SCHEDULED badge once a target is attached", async () => {
    stubFetchWithPosts([
      makePost({
        video: { id: "v1", filename: "clip.mp4" },
        targets: [{ id: "t1", connectedAccount: { platform: "tiktok", username: "creator" } }],
      }),
    ]);
    await openTodayPanel();
    expect(screen.queryByText(TARGETLESS_INCOMPLETE_LABEL)).toBeNull();
    expect(screen.getByText("SCHEDULED")).toBeInTheDocument();
  });
});
