// @vitest-environment jsdom
/**
 * MemberCourseView · RECOURSE when the final progress ping fails.
 *
 * #1099 stopped the player swallowing failed pings and started telling the member
 * why Finish had not appeared. It left the member with nothing to DO about it:
 * once `onEnded` has fired, playback is over, no further `onTimeUpdate` ping is
 * coming, and `canFinish` only ever changes in a ping response — so a dropped
 * final ping was a terminal dead end inside the page. The member watched the
 * whole video and the button never arrived.
 *
 * These tests pin the way out, and — just as importantly — pin where it is NOT
 * offered. A "Try again" button on a 403 would answer identically every time; a
 * control that cannot work is the defect class this repo already fixed once
 * (task #47), and re-creating it as a button would be no better than the gate
 * copy that used to lie.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent, act } from "@testing-library/react";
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

/**
 * How the fake server answers the Nth /progress POST. `"offline"` never answers
 * at all; a bare number is that HTTP status with an empty body; the object form
 * carries a body, which is how the read-only preview wall is reproduced (a 403
 * whose body is tagged `code: "read_only_session"`).
 */
type PingVerdict = "ok" | "offline" | number | { status: number; body: unknown };

function mount(
  l: ReturnType<typeof lesson>,
  canFinishAt: (positionSec: number) => boolean,
  script: (attempt: number) => PingVerdict,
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
        const verdict = script(pings.length);
        if (verdict === "offline") throw new TypeError("Failed to fetch");
        if (typeof verdict === "number") {
          return { ok: false, status: verdict, json: async () => ({}) } as Response;
        }
        if (typeof verdict === "object") {
          return {
            ok: false,
            status: verdict.status,
            json: async () => verdict.body,
          } as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            finished: false,
            lastPositionSec: body.positionSec,
            maxPositionSec: body.positionSec,
            canFinish: canFinishAt(body.positionSec),
          }),
        } as Response;
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }),
  );
  render(<MemberCourseView communityId="community-1" />);
  return { pings };
}

async function play(video: HTMLVideoElement, seconds: number) {
  await act(async () => {
    Object.defineProperty(video, "currentTime", {
      value: seconds,
      configurable: true,
      writable: true,
    });
    fireEvent.timeUpdate(video);
    await new Promise((r) => setTimeout(r, 0));
  });
}

async function endAt(video: HTMLVideoElement, duration: number) {
  await act(async () => {
    Object.defineProperty(video, "duration", { value: duration, configurable: true });
    Object.defineProperty(video, "currentTime", {
      value: duration,
      configurable: true,
      writable: true,
    });
    fireEvent.ended(video);
    await new Promise((r) => setTimeout(r, 0));
  });
}

const GATE_COPY = /Watch to the end of the video to unlock Finish/i;
const TRANSIENT_COPY = /Check your connection/i;
const BLOCKED_COPY = /being saved in this session/i;
const REJECTED_COPY = /Reload the page and try again/i;
const PREVIEW_COPY = /You’re previewing this lesson/i;
const SAVED_LOCKED_COPY = /Play the video through once more/i;
const RETRY_BUTTON = /try again/i;

const READ_ONLY_403 = {
  status: 403,
  body: {
    error: "Read-only session: action blocked while viewing as a member",
    code: "read_only_session",
  },
};

describe("a dropped FINAL ping is recoverable in-page", () => {
  it("offers Try again, re-sends the ping that failed, and unlocks Finish when it lands", async () => {
    // Anchor lands; the onEnded ping is dropped; the retry succeeds.
    const h = mount(
      lesson({ durationSec: 120 }),
      (pos) => pos >= 118,
      (n) => (n === 2 ? "offline" : "ok"),
    );
    const video = await findEl<HTMLVideoElement>("video");

    await play(video, 0.5);
    expect(screen.getByText(GATE_COPY)).toBeTruthy();
    // Nothing has failed yet — no retry control anywhere.
    expect(screen.queryByRole("button", { name: RETRY_BUTTON })).toBeNull();

    await endAt(video, 120);

    // Told what happened…
    expect(await screen.findByText(TRANSIENT_COPY)).toBeTruthy();
    expect(screen.queryByText(GATE_COPY)).toBeNull();
    // …and given something to do about it. This is the whole point: playback is
    // over, so nothing else is ever going to send another ping.
    const retry = await screen.findByRole("button", { name: RETRY_BUTTON });
    expect(h.pings).toEqual([0, 120]);

    await act(async () => {
      fireEvent.click(retry);
      await new Promise((r) => setTimeout(r, 0));
    });

    // It re-sends the position that FAILED — the end of the video — not whatever
    // the player happens to be showing now.
    expect(h.pings).toEqual([0, 120, 120]);
    // The button was present-but-disabled the whole time (owner 2026-07-26);
    // what actually changes on a successful retry is that it becomes enabled.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^finish$/i })).not.toHaveAttribute(
        "aria-disabled",
      ),
    );
    expect(screen.queryByText(TRANSIENT_COPY)).toBeNull();
    expect(screen.queryByRole("button", { name: RETRY_BUTTON })).toBeNull();
  });

  it("keeps the offer open when the retry fails too, instead of going quiet", async () => {
    const h = mount(
      lesson({ durationSec: 120 }),
      (pos) => pos >= 118,
      (n) => (n === 1 ? "ok" : "offline"),
    );
    const video = await findEl<HTMLVideoElement>("video");

    await play(video, 0.5);
    await endAt(video, 120);

    const retry = await screen.findByRole("button", { name: RETRY_BUTTON });
    await act(async () => {
      fireEvent.click(retry);
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(h.pings).toEqual([0, 120, 120]);
    expect(screen.getByText(TRANSIENT_COPY)).toBeTruthy();
    expect(screen.getByRole("button", { name: RETRY_BUTTON })).toBeTruthy();
    expect(screen.queryByText(GATE_COPY)).toBeNull();
  });

  it("does not silently revert to the gate copy when an accepted retry still leaves Finish locked", async () => {
    // The honest hard case. The server accepts the catch-up ping but will not
    // credit watch time that was never reported (allowedMaxPosition), so the
    // gate stays shut. "Watch to the end of the video to unlock Finish." would be
    // a lie — the member just did — and a second retry cannot supply what is
    // missing either, so no button is offered.
    const h = mount(
      lesson({ durationSec: 120 }),
      () => false, // the server never opens the gate
      (n) => (n === 2 ? "offline" : "ok"),
    );
    const video = await findEl<HTMLVideoElement>("video");

    await play(video, 0.5);
    await endAt(video, 120);

    const retry = await screen.findByRole("button", { name: RETRY_BUTTON });
    await act(async () => {
      fireEvent.click(retry);
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(h.pings).toEqual([0, 120, 120]);
    expect(await screen.findByText(SAVED_LOCKED_COPY)).toBeTruthy();
    expect(screen.queryByText(GATE_COPY)).toBeNull();
    expect(screen.queryByText(TRANSIENT_COPY)).toBeNull();
    expect(screen.queryByRole("button", { name: RETRY_BUTTON })).toBeNull();
  });

  it("re-arms the throttle on a replay, so playing the lesson again actually banks progress", async () => {
    // The recourse the copy above prescribes has to work. `lastSent` advances on
    // dispatch, so without a backwards re-arm a replay of a 120s lesson would
    // send NOTHING until the playhead passed 135 — i.e. never.
    const h = mount(lesson({ durationSec: 120 }), () => false, () => "ok");
    const video = await findEl<HTMLVideoElement>("video");

    await play(video, 0.5); // anchor
    await play(video, 60); // throttled ping
    await endAt(video, 120);
    expect(h.pings).toEqual([0, 60, 120]);

    // Replay from the top.
    await play(video, 0.2);
    await play(video, 16);
    expect(h.pings).toEqual([0, 60, 120, 16]);
  });
});

describe("retry is NOT offered where it could never succeed", () => {
  it("names the read-only preview for what it is, and offers no retry", async () => {
    // The owner tests this app by previewing as a student, and the middleware
    // read-only wall 403s every non-GET /api request in that session. That is
    // working as designed, not a fault — and no number of retries changes it.
    const h = mount(lesson({ durationSec: 120 }), () => true, () => READ_ONLY_403);
    const video = await findEl<HTMLVideoElement>("video");

    await play(video, 0.5);

    expect(await screen.findByText(PREVIEW_COPY)).toBeTruthy();
    expect(screen.queryByRole("button", { name: RETRY_BUTTON })).toBeNull();
    // Not reported as an error the viewer should chase, and not the generic 403
    // copy either.
    expect(screen.queryByText(BLOCKED_COPY)).toBeNull();
    expect(screen.queryByText(TRANSIENT_COPY)).toBeNull();
    expect(screen.queryByText(GATE_COPY)).toBeNull();

    // And, exactly as before, a 403 is never retried by the anchor either.
    for (let i = 3; i <= 24; i++) await play(video, i * 0.25);
    expect(h.pings).toEqual([0]);
  });

  it("still treats a 403 with no code as the generic blocked case, with no retry", async () => {
    mount(lesson({ durationSec: 120 }), () => true, () => 403);
    const video = await findEl<HTMLVideoElement>("video");

    await play(video, 0.5);

    expect(await screen.findByText(BLOCKED_COPY)).toBeTruthy();
    expect(screen.queryByText(PREVIEW_COPY)).toBeNull();
    expect(screen.queryByRole("button", { name: RETRY_BUTTON })).toBeNull();
  });

  it("offers no retry on a 4xx rejection", async () => {
    mount(lesson({ durationSec: 120 }), () => true, () => 400);
    const video = await findEl<HTMLVideoElement>("video");

    await play(video, 0.5);

    expect(await screen.findByText(REJECTED_COPY)).toBeTruthy();
    expect(screen.queryByRole("button", { name: RETRY_BUTTON })).toBeNull();
  });
});
