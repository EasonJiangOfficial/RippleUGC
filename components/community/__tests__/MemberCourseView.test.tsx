// @vitest-environment jsdom
/**
 * MemberCourseView · multi-format lesson rendering + explicit completion
 * (owner 2026-07-24).
 *
 * MULTI-FORMAT: a lesson may carry ANY combination of video, PDF, and text.
 * The main pane (LessonPlayer) must render every present format together —
 * never a switcher — reading order video → PDF → text → resources → Finish.
 *
 * EXPLICIT COMPLETION (D2/D3): nothing auto-completes from watch progress.
 * The Finish button is gated purely on the server-computed `canFinish` from
 * the member payload / progress response — if the lesson has a video AT ALL,
 * the video gate governs regardless of what else it also contains (the
 * anti-gaming case: video+text still gates on the video). A PDF/text-only
 * lesson is finishable immediately.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";
import { MemberCourseView } from "@/components/community/MemberCourseView";

const searchParams: { lesson: string | null } = { lesson: null };
vi.mock("next/navigation", () => ({
  useSearchParams: () => ({ get: (k: string) => (k === "lesson" ? searchParams.lesson : null) }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  searchParams.lesson = null;
});

function lesson(over: Record<string, unknown> = {}) {
  return {
    id: "lesson-1",
    title: "Ripple Setup Guide",
    description: null,
    textContent: null,
    durationSec: null,
    resources: null,
    sortOrder: 0,
    hasVideo: false,
    hasPdf: false,
    hasText: false,
    videoUrl: null,
    pdfUrl: null,
    finished: false,
    canFinish: false,
    lastPositionSec: 0,
    maxPositionSec: 0,
    ...over,
  };
}
/** waitFor resolves as soon as the callback doesn't THROW — a null return is
 *  not an error to it, so query helpers must throw until the element exists. */
function findEl<T extends Element>(selector: string): Promise<T> {
  return waitFor(() => {
    const el = document.querySelector<T>(selector);
    if (!el) throw new Error(`not yet rendered: ${selector}`);
    return el;
  });
}

function courseTree(lessons: ReturnType<typeof lesson>[]) {
  return [
    {
      id: "course-1",
      title: "Onboarding",
      summary: null,
      modules: [{ id: "mod-1", title: "Getting Started", summary: null, lessons }],
    },
  ];
}

describe("MemberCourseView — rendering all present formats together (headline requirement)", () => {
  it("renders video, PDF, and text together for a lesson with all three — not a switcher", async () => {
    const full = lesson({
      hasVideo: true,
      hasPdf: true,
      hasText: true,
      textContent: "Written body here",
      canFinish: false, // has video → D2 gates regardless of the other two
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/community/member/course")) {
        return { ok: true, json: async () => ({ courses: courseTree([full]) }) } as Response;
      }
      if (url.includes("/play?asset=video")) {
        return {
          ok: true,
          json: async () => ({ url: "https://cdn.example/video.mp4", asset: "video" }),
        } as Response;
      }
      if (url.includes("/play?asset=pdf")) {
        return {
          ok: true,
          json: async () => ({ url: "https://cdn.example/doc.pdf", asset: "pdf" }),
        } as Response;
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<MemberCourseView communityId="community-1" />);

    await screen.findByText(full.title);
    const video = await findEl<HTMLVideoElement>("video");
    expect(video.src).toContain("video.mp4");
    const iframe = await findEl<HTMLIFrameElement>("iframe");
    expect(iframe.src).toContain("doc.pdf");
    expect(screen.getByText("Written body here")).toBeTruthy();
  });
});

describe("MemberCourseView — Finish gating (D2: video governs whenever present)", () => {
  it("Finish is ABSENT while canFinish is false and PRESENT once a progress ping reports canFinish:true (video+text still gates on the video)", async () => {
    const l = lesson({
      hasVideo: true,
      hasText: true,
      textContent: "some notes",
      durationSec: 120,
      canFinish: false,
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.startsWith("/api/community/member/course")) {
        return { ok: true, json: async () => ({ courses: courseTree([l]) }) } as Response;
      }
      if (url.includes("/play?asset=video")) {
        return {
          ok: true,
          json: async () => ({ url: "https://cdn.example/video.mp4", asset: "video" }),
        } as Response;
      }
      if (url.includes("/progress") && method === "POST") {
        return {
          ok: true,
          json: async () => ({
            finished: false,
            lastPositionSec: 120,
            maxPositionSec: 120,
            canFinish: true,
          }),
        } as Response;
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<MemberCourseView communityId="community-1" />);

    // findByText (not getByText) — the main pane only shows this message once
    // the auto-select-first-lesson effect has actually flipped `active`,
    // which happens a tick after the title first appears in the sidebar.
    expect(await screen.findByText(/Watch to the end of the video/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /finish/i })).toBeNull();

    const video = await findEl<HTMLVideoElement>("video");
    Object.defineProperty(video, "duration", { value: 120, configurable: true });
    fireEvent.ended(video);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /finish/i })).toBeTruthy(),
    );
  });

  it("a PDF-only lesson shows Finish immediately", async () => {
    const l = lesson({ hasPdf: true, canFinish: true });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/community/member/course")) {
          return { ok: true, json: async () => ({ courses: courseTree([l]) }) } as Response;
        }
        if (url.includes("/play?asset=pdf")) {
          return {
            ok: true,
            json: async () => ({ url: "https://cdn.example/doc.pdf", asset: "pdf" }),
          } as Response;
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    render(<MemberCourseView communityId="community-1" />);

    expect(await screen.findByRole("button", { name: /finish/i })).toBeTruthy();
  });

  it("a text-only lesson shows Finish immediately", async () => {
    const l = lesson({ hasText: true, textContent: "All the words", canFinish: true });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/community/member/course")) {
          return { ok: true, json: async () => ({ courses: courseTree([l]) }) } as Response;
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    render(<MemberCourseView communityId="community-1" />);

    expect(await screen.findByRole("button", { name: /finish/i })).toBeTruthy();
  });

  it("handles the 409 video_not_finished race gracefully — re-hides Finish and shows an inline message", async () => {
    // Client believes canFinish is true (stale/optimistic), but the server's
    // high-water mark disagrees when Finish is actually pressed.
    const l = lesson({ hasVideo: true, canFinish: true, durationSec: 120 });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.startsWith("/api/community/member/course")) {
        return { ok: true, json: async () => ({ courses: courseTree([l]) }) } as Response;
      }
      if (url.includes("/play?asset=video")) {
        return {
          ok: true,
          json: async () => ({ url: "https://cdn.example/video.mp4", asset: "video" }),
        } as Response;
      }
      if (url.includes("/finish") && method === "POST") {
        return {
          ok: false,
          status: 409,
          json: async () => ({
            error: "Watch to the end of the video before marking this lesson finished.",
            code: "video_not_finished",
            durationSec: 120,
            maxPositionSec: 30,
          }),
        } as Response;
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<MemberCourseView communityId="community-1" />);

    const finishBtn = await screen.findByRole("button", { name: /finish/i });
    fireEvent.click(finishBtn);

    await waitFor(() =>
      expect(screen.getByText(/Keep watching to the end of the video/i)).toBeTruthy(),
    );
    expect(screen.queryByRole("button", { name: /finish/i })).toBeNull();
  });
});

describe("MemberCourseView — ?lesson= deep-link (the roadmap tab depends on this)", () => {
  it("still honors the ?lesson=<id> deep-link selection once lessons load", async () => {
    searchParams.lesson = "lesson-2";
    const a = lesson({ id: "lesson-1", title: "First", hasText: true, textContent: "aaa", canFinish: true });
    const b = lesson({ id: "lesson-2", title: "Second", hasText: true, textContent: "bbb", canFinish: true });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/community/member/course")) {
          return { ok: true, json: async () => ({ courses: courseTree([a, b]) }) } as Response;
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    render(<MemberCourseView communityId="community-1" />);

    await waitFor(() => expect(screen.getByText("bbb")).toBeTruthy());
  });
});
