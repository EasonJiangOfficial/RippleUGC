// @vitest-environment jsdom
/**
 * PostCalendar — task #129: a targetless SCHEDULED row must not read
 * "SCHEDULED" in the month view's "selected day" detail panel (the one
 * surface in this component that renders the raw status text as a Badge).
 * It must read as an actionable "Incomplete" pill instead, unless the row is
 * genuinely mid-pipeline per lib/posts/targetless-status.ts's shared
 * predicate (the same one lib/posts/recover-scheduled.ts's alert sweep
 * uses).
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

/** Opens the month view's "selected day" panel for TODAY, where the badge
 *  under test renders (via clicking the day-number cell). */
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

describe("PostCalendar — targetless-incomplete display", () => {
  it("does NOT show the raw SCHEDULED text for a finished video with zero targets", async () => {
    stubFetchWithPosts([
      makePost({ video: { id: "v1", filename: "clip.mp4" } }),
    ]);
    await openTodayPanel();
    expect(screen.queryByText("SCHEDULED")).toBeNull();
    expect(screen.getByText(TARGETLESS_INCOMPLETE_LABEL)).toBeInTheDocument();
  });

  it("does NOT mislabel a genuinely mid-pipeline row (videoless + a live campaign)", async () => {
    stubFetchWithPosts([makePost({ campaignId: "camp-1" })]);
    await openTodayPanel();
    expect(screen.queryByText(TARGETLESS_INCOMPLETE_LABEL)).toBeNull();
    expect(screen.getByText("SCHEDULED")).toBeInTheDocument();
  });

  it("flips back to the normal SCHEDULED badge once a target is attached", async () => {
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
