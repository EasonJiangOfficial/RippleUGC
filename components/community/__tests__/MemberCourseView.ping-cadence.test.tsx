// @vitest-environment jsdom
/**
 * MemberCourseView · the PLAYHEAD PING CADENCE, which decides whether a normal
 * student can ever unlock Finish (owner 2026-07-26).
 *
 * The cadence is not cosmetic — it is half of a contract with the server. The
 * server's wall-clock allowance (`allowedMaxPosition`) only starts accruing from
 * the FIRST ping it has stored, and that first ping is clamped to
 * INITIAL_MAX_POSITION_SEC (10s) because `EMPTY_LESSON_PROGRESS` carries
 * `updatedAt: null` — there is no earlier timestamp to measure elapsed time
 * against. The player used to withhold its first ping until the playhead crossed
 * its 15-second throttle, so every fresh watch opened 5 seconds in debt and only
 * recovered 1.5s of it per further second of 1x playback. A video that ended
 * before the debt cleared could never reach
 * `durationSec - VIDEO_END_TOLERANCE_SEC`, so Finish never appeared, however
 * honestly the lesson was watched.
 *
 * These tests pin the SCHEDULE. The arithmetic it produces is pinned against the
 * real progress + finish routes in
 * app/api/community/courses/lessons/[id]/__tests__/finish-gate-bypass.test.ts.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";
import { MemberCourseView } from "@/components/community/MemberCourseView";

vi.mock("next/navigation", () => ({
  useSearchParams: () => ({ get: () => null }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function lesson(over: Record<string, unknown> = {}) {
  return {
    id: "lesson-1",
    title: "Ripple Setup Guide",
    description: null,
    textContent: null,
    durationSec: 120,
    resources: null,
    sortOrder: 0,
    hasVideo: true,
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

function findEl<T extends Element>(selector: string): Promise<T> {
  return waitFor(() => {
    const el = document.querySelector<T>(selector);
    if (!el) throw new Error(`not yet rendered: ${selector}`);
    return el;
  });
}

/** Mount the view; `pings` collects every playhead POSTed to /progress. */
function mount(
  l: ReturnType<typeof lesson>,
  canFinishAt?: (positionSec: number) => boolean,
): { pings: number[] } {
  const pings: number[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.startsWith("/api/community/member/course")) {
        return { ok: true, json: async () => ({ courses: courseTree([l]) }) } as Response;
      }
      if (url.includes("/play?asset=video")) {
        return {
          ok: true,
          json: async () => ({ url: "https://cdn.example/video.webm", asset: "video" }),
        } as Response;
      }
      if (url.includes("/progress") && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        pings.push(body.positionSec);
        return {
          ok: true,
          json: async () => ({
            finished: false,
            lastPositionSec: body.positionSec,
            maxPositionSec: body.positionSec,
            canFinish: canFinishAt ? canFinishAt(body.positionSec) : false,
          }),
        } as Response;
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }),
  );
  render(<MemberCourseView communityId="community-1" />);
  return { pings };
}

/** Drive the <video> the way a real browser would. */
function playTo(video: HTMLVideoElement, seconds: number) {
  Object.defineProperty(video, "currentTime", {
    value: seconds,
    configurable: true,
    writable: true,
  });
  fireEvent.timeUpdate(video);
}
function endAt(video: HTMLVideoElement, duration: number) {
  Object.defineProperty(video, "duration", { value: duration, configurable: true });
  Object.defineProperty(video, "currentTime", {
    value: duration,
    configurable: true,
    writable: true,
  });
  fireEvent.ended(video);
}

const GATE_COPY = /Watch to the end of the video to unlock Finish/i;

describe("ping cadence — the anchor ping", () => {
  it("sends the FIRST ping as soon as playback starts, not 15 seconds in", async () => {
    const h = mount(lesson());
    const video = await findEl<HTMLVideoElement>("video");

    playTo(video, 0.4);

    // Before the fix nothing left the client until the playhead passed 15,
    // which forfeited the server's wall-clock allowance for those first seconds.
    await waitFor(() => expect(h.pings.length).toBe(1));
    expect(h.pings[0]).toBe(0);
  });

  it("throttles to ~15s AFTER the anchor, and onEnded fires one final ping at the duration", async () => {
    // 38s is the shortest real production lesson, and deliberately not a
    // multiple of the 15s interval — so the final segment is only 8s long,
    // which is the shape the gate is most likely to trip on.
    const h = mount(lesson({ durationSec: 38 }));
    const video = await findEl<HTMLVideoElement>("video");

    playTo(video, 0.5); // anchor
    playTo(video, 7); // inside the throttle window — no ping
    playTo(video, 14.9); // still inside — no ping
    playTo(video, 15.5); // crosses 15s since the anchor
    playTo(video, 25); // inside again
    playTo(video, 30.5); // crosses again
    endAt(video, 38); // the final ping

    await waitFor(() => expect(h.pings).toEqual([0, 15, 30, 38]));
  });

  it("waits for the resume seek before anchoring, so it never rewrites the resume point to 0", async () => {
    const h = mount(lesson({ lastPositionSec: 100, maxPositionSec: 100 }));
    const video = await findEl<HTMLVideoElement>("video");

    // A stray timeupdate at 0 before onLoadedMetadata's seek lands is ignored.
    playTo(video, 0);
    expect(h.pings).toEqual([]);

    playTo(video, 100.2);
    await waitFor(() => expect(h.pings).toEqual([100]));
  });
});

describe("a normal student reaches Finish", () => {
  it("shows the gate, then reveals Finish when the server says canFinish", async () => {
    const h = mount(lesson({ durationSec: 120 }), (pos) => pos >= 118);
    const video = await findEl<HTMLVideoElement>("video");

    expect(await screen.findByText(GATE_COPY)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /finish/i })).toBeNull();

    playTo(video, 2);
    await waitFor(() => expect(h.pings).toEqual([2]));
    expect(screen.queryByRole("button", { name: /finish/i })).toBeNull();

    endAt(video, 120);
    const btn = await screen.findByRole("button", { name: /finish/i });
    expect((btn as HTMLButtonElement).disabled).toBe(false);
    expect(h.pings).toEqual([2, 120]);
  });

  it("a lesson with a NULL durationSec unlocks on the server's say-so", async () => {
    // canFinishLesson falls back to `maxPositionSec > 0` with no duration to
    // measure against; the client must not second-guess that.
    mount(lesson({ durationSec: null }), (pos) => pos > 0);
    const video = await findEl<HTMLVideoElement>("video");

    await screen.findByText(GATE_COPY);
    playTo(video, 3);

    expect(await screen.findByRole("button", { name: /finish/i })).toBeTruthy();
  });
});
