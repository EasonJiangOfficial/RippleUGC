// @vitest-environment jsdom
/**
 * InspirationPickerPanel: the paste-a-link attach forwards the server's caption
 * and script to `onPicked`, the same as picking a library card.
 *
 * Owner, 2026-10-23: *"after i attach a reference video. I have to click out
 * from the slide-out and then go back in for the caption to change."*
 * POST .../reference-video/from-url fills an empty caption and script and
 * returns them; the panel dropped both, so the open slide-out kept the old
 * caption until a reopen.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/toast-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/toast-context")>();
  return {
    ...actual,
    useToast: () => ({
      toasts: [],
      success: vi.fn(),
      error: vi.fn(),
      warning: vi.fn(),
      info: vi.fn(),
      dismiss: vi.fn(),
    }),
    ToastProvider: ({ children }: { children: React.ReactNode }) => children,
  };
});
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { InspirationPickerPanel } from "@/components/posts/InspirationPickerPanel";

const SNAPSHOT = {
  title: "tyler fans why do we all do this 😭 #tylerthecreator",
  thumbnailUrl: null,
  videoUrl: null,
  postUrl: "https://www.tiktok.com/@x/video/1",
  platform: "TIKTOK",
  createdAt: "2030-06-01T00:00:00.000Z",
};

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/posts/post-1/reference-video/from-url")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: "post-1",
            referenceVideoType: "PUBLIC_CREATOR_VIDEO",
            referenceVideoId: "pcv-1",
            referenceVideoSnapshot: SNAPSHOT,
            script: "so tyler fans, why do we all do this",
            description: "tyler fans why do we all do this 😭",
          }),
        } as Response;
      }
      if (url.includes("/api/inspiration/videos")) {
        return { ok: true, status: 200, json: async () => ({ items: [], nextCursor: null }) } as Response;
      }
      return { ok: true, status: 200, json: async () => ({ sources: [] }) } as Response;
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("InspirationPickerPanel: paste-a-link attach", () => {
  it("hands the server's filled caption and script to onPicked", async () => {
    const onPicked = vi.fn();
    render(
      <InspirationPickerPanel postId="post-1" open onClose={() => {}} onPicked={onPicked} />,
    );
    fireEvent.change(screen.getByLabelText("Paste a reference video link"), {
      target: { value: "https://www.tiktok.com/@x/video/1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add link" }));

    await waitFor(() => expect(onPicked).toHaveBeenCalledTimes(1));
    expect(onPicked).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "PUBLIC_CREATOR_VIDEO",
        referenceVideoId: "pcv-1",
        description: "tyler fans why do we all do this 😭",
        script: "so tyler fans, why do we all do this",
      }),
    );
  });
});
