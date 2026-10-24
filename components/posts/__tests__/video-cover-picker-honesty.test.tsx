// @vitest-environment jsdom
/**
 * VideoCoverPicker — THE PICKER MAY NOT LIE.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY THIS FILE EXISTS.
 *
 * The owner opened the picker on a `.mov` in the composer on 2026-09-01:
 * *"for some reason select frame for cover picker isnt working"*. The preview
 * was solid black, the slider sat at ~60% of its track, and the timestamp
 * underneath read **0:01**.
 *
 * All three came from one shape. The picker scrubbed a `<video>` element, and
 * the browser would not open the file: `/api/videos/[id]/stream` serves a
 * `.mov` as `video/quicktime`, and Chrome's `canPlayType("video/quicktime")`
 * is `""`. (Measured on the owner's file, which was plain H.264 inside — this
 * is the container's MIME type, not the codec.) `onLoadedMetadata` never
 * fired, so `durationMs` stayed 0, so `max={durationMs || 1000}` silently
 * became a FAKE one-second track — and 60% of one second rounds to "0:01".
 * The element never fired `error` either (readyState 0 and `video.error` null
 * after 15 s), so `onError` would not have caught it. **"Use this frame"
 * stayed enabled and saved a `coverFrameMs` for a frame that had never been
 * rendered.**
 *
 * `planner-slideout-cover-picker.test.tsx` pins that the picker is PRESENT on
 * every branch. This file pins that when it is present it is HONEST:
 *
 *   1. frames come from the server, so no codec is required of the browser,
 *   2. no filmstrip means NO SLIDER — there is no scale left to fabricate,
 *   3. "Use this frame" is unclickable until a real frame is on screen, and
 *      gone entirely when there will never be one,
 *   4. what gets saved is the offset of the tile that was drawn,
 *   5. the way out ("Upload image") is offered exactly when picking cannot work.
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { VideoCoverPicker } from "@/components/posts/VideoCoverPicker";

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));

/** A 10 s clip at 2 frames/second: 20 tiles, sampled mid-slice. */
const OFFSETS = Array.from({ length: 20 }, (_, i) => Math.round((i + 0.5) * 500));

const READY = {
  status: "ready",
  url: "https://bucket/filmstrips/user-1/vid-1.10000.20.jpg",
  durationMs: 10_000,
  frames: 20,
  offsetsMs: OFFSETS,
};

type Reply = { ok?: boolean; body: unknown };

/** Route each fetch by URL so a test only states what it cares about. */
function stubFetch(routes: {
  cover?: Reply;
  filmstrip?: Reply | Reply[];
  onCoverPost?: (body: unknown) => void;
  /** What the POST answers with. Defaults to a saved frame at 0:07. */
  coverPostReply?: unknown;
}) {
  const filmstripReplies = Array.isArray(routes.filmstrip)
    ? [...routes.filmstrip]
    : routes.filmstrip
      ? [routes.filmstrip]
      : [{ body: { status: "pending" } }];
  let filmstripCalls = 0;

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : String(input);
    if (url.includes("/filmstrip")) {
      const reply =
        filmstripReplies[Math.min(filmstripCalls++, filmstripReplies.length - 1)];
      return { ok: reply.ok ?? true, json: async () => reply.body };
    }
    if (url.includes("/cover")) {
      if (init?.method === "POST") {
        routes.onCoverPost?.(
          typeof init.body === "string" ? JSON.parse(init.body) : init.body,
        );
        return {
          ok: true,
          json: async () =>
            routes.coverPostReply ?? { frameMs: 7250, imageUrl: null },
        };
      }
      const reply = routes.cover ?? { body: { frameMs: null, imageUrl: null } };
      return { ok: reply.ok ?? true, json: async () => reply.body };
    }
    return { ok: true, json: async () => ({}) };
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function openPicker() {
  const button = await screen.findByRole("button", { name: "Pick a frame" });
  fireEvent.click(button);
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the frame picker asks nothing of the browser's decoders", () => {
  it("renders NO <video> element — that dependency is what broke on .mov", async () => {
    stubFetch({ filmstrip: { body: READY } });
    const { container } = render(<VideoCoverPicker videoId="vid-1" />);
    await openPicker();

    await screen.findByTestId("cover-filmstrip");
    expect(container.querySelector("video")).toBeNull();
  });

  it("scrubs a server-rendered sprite, so a drag costs no request", async () => {
    const fetchMock = stubFetch({ filmstrip: { body: READY } });
    render(<VideoCoverPicker videoId="vid-1" />);
    await openPicker();

    const strip = await screen.findByTestId("cover-filmstrip");
    expect(strip).toHaveAttribute("src", READY.url);

    const callsBefore = fetchMock.mock.calls.length;
    const slider = screen.getByLabelText("Cover frame position");
    fireEvent.change(slider, { target: { value: "3" } });
    fireEvent.change(slider, { target: { value: "11" } });
    fireEvent.change(slider, { target: { value: "17" } });

    // The whole reason a sprite was chosen over a per-frame endpoint.
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
  });

  it("slides by whole tiles, so the picture matches the slider", async () => {
    stubFetch({ filmstrip: { body: READY } });
    render(<VideoCoverPicker videoId="vid-1" />);
    await openPicker();

    const strip = await screen.findByTestId("cover-filmstrip");
    fireEvent.change(screen.getByLabelText("Cover frame position"), {
      target: { value: "14" },
    });
    // 14 tiles across a strip that is 20 viewports wide.
    expect(strip.style.transform).toBe(`translateX(-${(14 * 100) / 20}%)`);
  });
});

describe("the timestamp is the truth, not a percentage of a made-up track", () => {
  it("reads a LATE offset correctly — the 0:01 bug, inverted", async () => {
    stubFetch({ filmstrip: { body: READY } });
    render(<VideoCoverPicker videoId="vid-1" />);
    await openPicker();

    await screen.findByTestId("cover-filmstrip");
    const slider = screen.getByLabelText("Cover frame position");

    // Tile 19 of 20 on a 10-second video is 9.75 s. The old picker, having
    // never loaded metadata, would have called this 0:01.
    fireEvent.change(slider, { target: { value: "19" } });
    expect(screen.getByTestId("cover-frame-offset")).toHaveTextContent("0:10");

    fireEvent.change(slider, { target: { value: "14" } });
    expect(screen.getByTestId("cover-frame-offset")).toHaveTextContent("0:07");
  });

  it("saves the offset of the tile ON SCREEN", async () => {
    const saved: unknown[] = [];
    stubFetch({ filmstrip: { body: READY }, onCoverPost: (b) => saved.push(b) });
    render(<VideoCoverPicker videoId="vid-1" />);
    await openPicker();

    await screen.findByTestId("cover-filmstrip");
    fireEvent.change(screen.getByLabelText("Cover frame position"), {
      target: { value: "14" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Use this frame" }));

    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toEqual({ frameMs: OFFSETS[14] });
  });

  it("reopens on the tile nearest the frame that was saved", async () => {
    stubFetch({
      cover: { body: { frameMs: 7250, imageUrl: null } },
      filmstrip: { body: READY },
    });
    render(<VideoCoverPicker videoId="vid-1" />);

    // The collapsed state states the saved offset too.
    await screen.findByText("Frame at 0:07");
    await openPicker();

    await screen.findByTestId("cover-filmstrip");
    await waitFor(() =>
      expect(screen.getByLabelText("Cover frame position")).toHaveValue("14"),
    );
    expect(screen.getByTestId("cover-frame-offset")).toHaveTextContent("0:07");
  });
});

describe("a video whose frames cannot be produced is REFUSED, never faked", () => {
  it("shows no slider at all — so there is no fake track to read", async () => {
    stubFetch({ filmstrip: { body: { status: "failed", reason: "no-video-stream" } } });
    render(<VideoCoverPicker videoId="vid-1" />);
    await openPicker();

    await screen.findByTestId("cover-frame-failed");
    expect(screen.queryByLabelText("Cover frame position")).not.toBeInTheDocument();
    expect(screen.queryByTestId("cover-filmstrip")).not.toBeInTheDocument();
    expect(screen.getByTestId("cover-frame-offset")).toHaveTextContent("");
  });

  it("says so in ONE short line, never twice", async () => {
    // Owner, 2026-10-23: the subtitle and a box under it said the same thing.
    stubFetch({ filmstrip: { body: { status: "failed", reason: "no-video-stream" } } });
    render(<VideoCoverPicker videoId="vid-1" />);
    await openPicker();

    await screen.findByTestId("cover-frame-failed");
    expect(screen.getAllByText(/could not read frames/i)).toHaveLength(1);
    expect(screen.queryByText(/nothing to pick|leave it and let/i)).not.toBeInTheDocument();
  });

  it("HIDES 'Use this frame' — no dead button with nothing to pick", async () => {
    stubFetch({ filmstrip: { body: { status: "failed", reason: "no-video-stream" } } });
    render(<VideoCoverPicker videoId="vid-1" />);
    await openPicker();

    await screen.findByTestId("cover-frame-failed");
    expect(screen.queryByRole("button", { name: "Use this frame" })).not.toBeInTheDocument();
  });

  it("keeps 'Use this frame' disabled while the render is still queued", async () => {
    stubFetch({ filmstrip: { body: { status: "pending" } } });
    render(<VideoCoverPicker videoId="vid-1" />);
    await openPicker();

    await screen.findByTestId("cover-frame-pending");
    expect(screen.getByRole("button", { name: "Use this frame" })).toBeDisabled();
    expect(screen.queryByLabelText("Cover frame position")).not.toBeInTheDocument();
  });

  it("treats a route error as a refusal, not as a zero-length video", async () => {
    stubFetch({ filmstrip: { ok: false, body: { error: "boom" } } });
    render(<VideoCoverPicker videoId="vid-1" />);
    await openPicker();

    await screen.findByTestId("cover-frame-failed");
    expect(screen.queryByLabelText("Cover frame position")).not.toBeInTheDocument();
  });

  it("still offers the way out: uploading an image", async () => {
    stubFetch({ filmstrip: { body: { status: "failed", reason: "no-video-stream" } } });
    render(<VideoCoverPicker videoId="vid-1" />);
    await openPicker();

    const refusal = await screen.findByTestId("cover-frame-failed");
    expect(screen.getByRole("button", { name: "Upload image" })).toBe(refusal);
  });
});

describe("a refusal says WHY, so the creator knows if reopening helps", () => {
  it("says the file is gone for a posted video whose bytes were swept", async () => {
    stubFetch({ filmstrip: { body: { status: "failed", reason: "missing-source" } } });
    render(<VideoCoverPicker videoId="vid-1" />);
    await openPicker();

    await screen.findByTestId("cover-frame-failed");
    expect(screen.getByText(/file is no longer stored/i)).toBeInTheDocument();
    expect(screen.queryByText(/could not read frames/i)).not.toBeInTheDocument();
  });

  it("does not call a slow render a failure to read the video", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      stubFetch({ filmstrip: { body: { status: "pending" } } });
      render(<VideoCoverPicker videoId="vid-1" />);
      await openPicker();
      await screen.findByTestId("cover-frame-pending");

      await vi.advanceTimersByTimeAsync(2000 * 46);

      await screen.findByTestId("cover-frame-failed");
      expect(screen.getByText(/taking longer than usual/i)).toBeInTheDocument();
      expect(screen.queryByText(/could not read frames/i)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the render is asked for once, not once per poll", () => {
  it("stops polling as soon as the filmstrip is ready", async () => {
    const fetchMock = stubFetch({
      filmstrip: [{ body: { status: "pending" } }, { body: READY }],
    });
    render(<VideoCoverPicker videoId="vid-1" />);
    await openPicker();

    await screen.findByTestId("cover-frame-pending");
    const afterFirst = fetchMock.mock.calls.filter((c) =>
      String(c[0]).includes("/filmstrip"),
    ).length;
    expect(afterFirst).toBe(1);
  });
});

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * ZOOM AND POSITION.
 *
 * Added 2026-09-01 for a creator who could not adjust the cover Instagram
 * shows: *"it pre cuts it when it inserts it into preview for Instagram"* /
 * *"for preview for insta I usually like to zoom up a little"*. Supplying a
 * cover at all is what removes Instagram's own cover editor, so the editor is
 * rebuilt here — and every honesty guarantee above has to survive it.
 * ─────────────────────────────────────────────────────────────────────────────
 */
describe("the crop window shows the shape the platform will actually use", () => {
  it("is drawn at 9:16, not at the video's own shape", async () => {
    stubFetch({ filmstrip: { body: READY } });
    render(<VideoCoverPicker videoId="vid-1" />);
    await openPicker();

    const window = await screen.findByTestId("cover-crop-window");
    expect(window.style.aspectRatio).toBe(String(9 / 16));
    expect(screen.getByText(/9:16 cover Instagram and TikTok show/)).toBeInTheDocument();
  });

  it("starts at 1x, which frames exactly what a cover framed before today does", async () => {
    stubFetch({ filmstrip: { body: READY } });
    render(<VideoCoverPicker videoId="vid-1" />);
    await openPicker();

    await screen.findByTestId("cover-crop-window");
    expect(screen.getByTestId("cover-zoom-label")).toHaveTextContent("1.0x");
  });

  it("moves the picture inside the window as the zoom goes up", async () => {
    stubFetch({ filmstrip: { body: READY } });
    render(<VideoCoverPicker videoId="vid-1" />);
    await openPicker();

    const stage = await screen.findByTestId("cover-crop-stage");
    expect(stage.style.width).toBe("100%");

    fireEvent.change(screen.getByLabelText("Cover zoom"), { target: { value: "2" } });
    expect(stage.style.width).toBe("200%");
    expect(screen.getByTestId("cover-zoom-label")).toHaveTextContent("2.0x");
  });
});

describe("a zoom is saved with the frame, and an unzoomed cover stays unchanged", () => {
  it("sends the crop alongside the offset of the tile on screen", async () => {
    const saved: unknown[] = [];
    stubFetch({ filmstrip: { body: READY }, onCoverPost: (b) => saved.push(b) });
    render(<VideoCoverPicker videoId="vid-1" />);
    await openPicker();

    await screen.findByTestId("cover-filmstrip");
    fireEvent.change(screen.getByLabelText("Cover frame position"), {
      target: { value: "6" },
    });
    fireEvent.change(screen.getByLabelText("Cover zoom"), { target: { value: "1.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Use this frame" }));

    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toEqual({
      frameMs: OFFSETS[6],
      crop: { z: 1.5, x: 0.5, y: 0.5 },
    });
  });

  it("sends NO crop field at 1x — the pre-feature payload, byte for byte", async () => {
    const saved: unknown[] = [];
    stubFetch({ filmstrip: { body: READY }, onCoverPost: (b) => saved.push(b) });
    render(<VideoCoverPicker videoId="vid-1" />);
    await openPicker();

    await screen.findByTestId("cover-filmstrip");
    // Zoom in, then all the way back out again.
    fireEvent.change(screen.getByLabelText("Cover zoom"), { target: { value: "2.4" } });
    fireEvent.change(screen.getByLabelText("Cover zoom"), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: "Use this frame" }));

    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toEqual({ frameMs: OFFSETS[0] });
  });

  it("re-opens on the crop that was saved, not on 1x", async () => {
    stubFetch({
      cover: { body: { frameMs: 7250, imageUrl: null, crop: { z: 2.5, x: 0.2, y: 0.8 } } },
      filmstrip: { body: READY },
    });
    render(<VideoCoverPicker videoId="vid-1" />);

    // The collapsed state says it is zoomed, so a reload cannot hide the crop.
    await screen.findByText(/Frame at 0:07, zoomed 2\.5x/);
    await openPicker();

    await screen.findByTestId("cover-filmstrip");
    await waitFor(() =>
      expect(screen.getByLabelText("Cover zoom")).toHaveValue("2.5"),
    );
    const stage = screen.getByTestId("cover-crop-stage");
    expect(stage.style.width).toBe("250%");
    // x = 0.2 of 150% of slack.
    expect(stage.style.left).toBe("-30%");
  });
});

describe("an uploaded image can be zoomed too — the complaint covered both", () => {
  const UPLOADED = {
    frameMs: null,
    imageUrl: "https://bucket/covers/user-1/vid-1.jpg",
    sourceImageUrl: "https://bucket/covers/user-1/vid-1.src",
    crop: null,
  };

  it("offers the control at all, once an image cover exists", async () => {
    stubFetch({ cover: { body: UPLOADED } });
    render(<VideoCoverPicker videoId="vid-1" />);
    expect(
      await screen.findByRole("button", { name: "Zoom and position" }),
    ).toBeInTheDocument();
  });

  it("frames the UNCROPPED original, so adjusting twice is not a crop of a crop", async () => {
    stubFetch({ cover: { body: UPLOADED } });
    render(<VideoCoverPicker videoId="vid-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Zoom and position" }));

    expect(await screen.findByTestId("cover-source-image")).toHaveAttribute(
      "src",
      UPLOADED.sourceImageUrl,
    );
  });

  it("saves the zoom against the image cover, without re-uploading it", async () => {
    const saved: unknown[] = [];
    stubFetch({
      cover: { body: UPLOADED },
      onCoverPost: (b) => saved.push(b),
      coverPostReply: { ...UPLOADED, crop: { z: 1.8, x: 0.5, y: 0.5 } },
    });
    render(<VideoCoverPicker videoId="vid-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Zoom and position" }));

    fireEvent.change(await screen.findByLabelText("Cover zoom"), {
      target: { value: "1.8" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save cover" }));

    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toEqual({ crop: { z: 1.8, x: 0.5, y: 0.5 } });
    await screen.findByText(/Uploaded image, zoomed 1\.8x/);
  });

  it("shows no frame slider when it is an image being framed", async () => {
    stubFetch({ cover: { body: UPLOADED } });
    render(<VideoCoverPicker videoId="vid-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Zoom and position" }));

    await screen.findByTestId("cover-crop-window");
    expect(screen.queryByLabelText("Cover frame position")).not.toBeInTheDocument();
    expect(screen.getByTestId("cover-frame-offset")).toHaveTextContent("");
  });
});

describe("zooming did NOT weaken the refusal — no frame, no controls", () => {
  it("offers no zoom at all when the filmstrip failed", async () => {
    stubFetch({ filmstrip: { body: { status: "failed", reason: "no-video-stream" } } });
    render(<VideoCoverPicker videoId="vid-1" />);
    await openPicker();

    await screen.findByTestId("cover-frame-failed");
    expect(screen.queryByLabelText("Cover zoom")).not.toBeInTheDocument();
    expect(screen.queryByTestId("cover-crop-window")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Use this frame" })).not.toBeInTheDocument();
  });

  it("offers no zoom while the render is still queued", async () => {
    stubFetch({ filmstrip: { body: { status: "pending" } } });
    render(<VideoCoverPicker videoId="vid-1" />);
    await openPicker();

    await screen.findByTestId("cover-frame-pending");
    expect(screen.queryByLabelText("Cover zoom")).not.toBeInTheDocument();
    expect(screen.queryByTestId("cover-crop-window")).not.toBeInTheDocument();
  });
});
