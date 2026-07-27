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
 * How the fake server should answer the Nth /progress POST: "ok", "offline"
 * (the request never gets an answer at all), or an HTTP status to fail with.
 */
type PingVerdict = "ok" | "offline" | number;

/**
 * Mount the view; `pings` collects every playhead POSTed to /progress —
 * INCLUDING the ones that fail, because "how many requests did this make" is
 * itself a thing under test (onTimeUpdate fires ~4x/second, so an unbounded
 * retry is a request storm).
 */
function mount(
  l: ReturnType<typeof lesson>,
  canFinishAt?: (positionSec: number) => boolean,
  script?: (attempt: number) => PingVerdict,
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
        const verdict: PingVerdict = script ? script(pings.length) : "ok";
        if (verdict === "offline") throw new TypeError("Failed to fetch");
        if (typeof verdict === "number") {
          return {
            ok: false,
            status: verdict,
            json: async () => ({ error: "nope" }),
          } as Response;
        }
        return {
          ok: true,
          status: 200,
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

/**
 * A timeupdate at `seconds` PLUS a full settle of whatever it kicked off.
 *
 * The retry path is asynchronous — it only frees its in-flight guard when the
 * request resolves — so a test that fires timeupdates synchronously would
 * measure the guard rather than the retry policy.
 */
async function play(video: HTMLVideoElement, seconds: number) {
  await act(async () => {
    playTo(video, seconds);
    await new Promise((r) => setTimeout(r, 0));
  });
}

const GATE_COPY = /Watch to the end of the video to unlock Finish/i;
const TRANSIENT_COPY = /Check your connection/i;
const BLOCKED_COPY = /being saved in this session/i;
const REJECTED_COPY = /Reload the page and try again/i;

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

    // Driven with `play` (a timeupdate PLUS a settle) rather than a synchronous
    // burst. Real timeupdates are ~250ms of wall time apart and the anchor
    // resolves in milliseconds, so the anchor has always landed well before the
    // playhead reaches 7. Fired synchronously the anchor is still in flight, and
    // its in-flight guard — correctly — suppresses everything behind it. The
    // expectation below is unchanged.
    await play(video, 0.5); // anchor
    await play(video, 7); // inside the throttle window — no ping
    await play(video, 14.9); // still inside — no ping
    await play(video, 15.5); // crosses 15s since the anchor
    await play(video, 25); // inside again
    await play(video, 30.5); // crosses again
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
  it("shows the gate with a disabled Finish button, then enables it when the server says canFinish", async () => {
    const h = mount(lesson({ durationSec: 120 }), (pos) => pos >= 118);
    const video = await findEl<HTMLVideoElement>("video");

    expect(await screen.findByText(GATE_COPY)).toBeTruthy();
    // ALWAYS rendered (owner 2026-07-26) — grayed out via aria-disabled, never
    // simply absent.
    expect(screen.getByRole("button", { name: /finish/i })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    playTo(video, 2);
    await waitFor(() => expect(h.pings).toEqual([2]));
    expect(screen.getByRole("button", { name: /finish/i })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    endAt(video, 120);
    const btn = await waitFor(() => {
      const b = screen.getByRole("button", { name: /finish/i });
      expect(b).not.toHaveAttribute("aria-disabled");
      return b;
    });
    expect((btn as HTMLButtonElement).disabled).toBe(false);
    expect(h.pings).toEqual([2, 120]);
  });

  it("a lesson with a NULL durationSec unlocks on the server's say-so", async () => {
    // canFinishLesson falls back to `maxPositionSec > 0` with no duration to
    // measure against; the client must not second-guess that.
    mount(lesson({ durationSec: null }), (pos) => pos > 0);
    const video = await findEl<HTMLVideoElement>("video");

    await screen.findByText(GATE_COPY);
    // Present but disabled before any ping has landed.
    expect(screen.getByRole("button", { name: /finish/i })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    playTo(video, 3);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /finish/i })).not.toHaveAttribute(
        "aria-disabled",
      ),
    );
  });
});

/**
 * The anchor is only worth anything if it actually LANDS. Latching it on
 * dispatch meant one failed first ping silently consumed it: pings dropped back
 * to the 15s throttle, the server's first STORED ping arrived at playhead ~15,
 * `allowedMaxPosition` clamped it to INITIAL_MAX_POSITION_SEC, and the debt bug
 * above quietly returned for that session.
 */
describe("the anchor survives a failed first ping", () => {
  it("retries and latches only once the server accepts it", async () => {
    const h = mount(lesson({ durationSec: 120 }), undefined, (n) => (n === 1 ? 500 : "ok"));
    const video = await findEl<HTMLVideoElement>("video");

    await play(video, 0.5); // attempt 1 — 500
    expect(h.pings).toEqual([0]);

    // Inside the retry gap, every one of these ~4/second events must be
    // swallowed. Before the fix the anchor was already spent here anyway.
    for (const t of [0.75, 1, 1.25, 1.5, 1.75, 2, 2.25]) await play(video, t);
    expect(h.pings).toEqual([0]);

    await play(video, 2.6); // gap cleared — attempt 2 succeeds, anchor latches
    expect(h.pings).toEqual([0, 2]);

    // Latched: back to the ordinary 15s throttle, measured from the anchor.
    await play(video, 5);
    expect(h.pings).toEqual([0, 2]);
    await play(video, 18);
    expect(h.pings).toEqual([0, 2, 18]);
  });

  it("gives up after a bounded number of attempts instead of storming the server", async () => {
    // Everything fails, forever. 241 timeupdates — the real ~4/second cadence
    // over a minute of playback — must not become 241 requests.
    const h = mount(lesson({ durationSec: 120 }), undefined, () => "offline");
    const video = await findEl<HTMLVideoElement>("video");

    for (let i = 0; i <= 240; i++) await play(video, i * 0.25);

    // 3 bounded anchor attempts ~2s of playback apart, then the ordinary 15s
    // throttle takes over from the last attempt. Nothing else.
    expect(h.pings).toEqual([0, 2, 4, 19, 34, 49]);
    expect(h.pings.length).toBeLessThanOrEqual(8);

    // And the member is told, rather than being left to stare at gate copy that
    // no amount of further watching can satisfy.
    expect(await screen.findByText(TRANSIENT_COPY)).toBeTruthy();
    expect(screen.queryByText(GATE_COPY)).toBeNull();
  });

  it("does not retry a 403 — it is a decision, not a blip", async () => {
    const h = mount(lesson({ durationSec: 120 }), undefined, () => 403);
    const video = await findEl<HTMLVideoElement>("video");

    await play(video, 0.5);
    expect(h.pings).toEqual([0]);

    // A 403 will answer identically every time, so the remaining attempts are
    // not spent on it.
    for (let i = 3; i <= 40; i++) await play(video, i * 0.25);
    expect(h.pings).toEqual([0]);

    // "Watch to the end of the video to unlock Finish." would be a lie here:
    // progress cannot be recorded in this session at all.
    expect(await screen.findByText(BLOCKED_COPY)).toBeTruthy();
    expect(screen.queryByText(GATE_COPY)).toBeNull();
    expect(screen.queryByText(TRANSIENT_COPY)).toBeNull();
  });

  it("cannot deadlock when the member scrubs back below the resume point", async () => {
    // The resume guard used to compare the playhead against lastPositionSec on
    // EVERY event, so a stored resume point the media can never reach (a
    // replaced video) — or simply scrubbing back before the anchor landed — meant
    // the lesson never anchored at all.
    const h = mount(lesson({ durationSec: 120, lastPositionSec: 100, maxPositionSec: 100 }));
    const video = await findEl<HTMLVideoElement>("video");

    Object.defineProperty(video, "currentTime", { value: 0, configurable: true, writable: true });
    fireEvent.loadedMetadata(video); // issues the resume seek to 100
    await play(video, 5); // …and the member immediately scrubs back to 5

    await waitFor(() => expect(h.pings).toEqual([5]));
  });
});

/**
 * Defect 2 — the silent swallow. `if (!res.ok) return;` meant a student whose
 * pings were failing got NO feedback and watched `canFinish` quietly stop
 * updating, which is precisely the reported symptom: sitting in front of "Watch
 * to the end of the video to unlock Finish." forever.
 */
describe("failed pings are surfaced, and the three cases read differently", () => {
  it("stays quiet about a single blip, then speaks up once it persists — and shuts up on recovery", async () => {
    const h = mount(lesson({ durationSec: 120 }), undefined, (n) => (n <= 2 ? 500 : "ok"));
    const video = await findEl<HTMLVideoElement>("video");

    await play(video, 0.5); // one 5xx
    expect(h.pings).toEqual([0]);
    // One dropped ping is genuinely not worth a banner — the next one carries
    // the same information.
    expect(screen.queryByText(TRANSIENT_COPY)).toBeNull();
    expect(screen.getByText(GATE_COPY)).toBeTruthy();

    await play(video, 2.6); // twice running — now say something
    expect(h.pings).toEqual([0, 2]);
    expect(await screen.findByText(TRANSIENT_COPY)).toBeTruthy();

    await play(video, 4.7); // recovered
    expect(h.pings).toEqual([0, 2, 4]);
    await waitFor(() => expect(screen.queryByText(TRANSIENT_COPY)).toBeNull());
    expect(screen.getByText(GATE_COPY)).toBeTruthy();
  });

  it("reports a non-403 4xx as its own case, not as a network problem", async () => {
    mount(lesson({ durationSec: 120 }), undefined, () => 400);
    const video = await findEl<HTMLVideoElement>("video");

    await play(video, 0.5);

    expect(await screen.findByText(REJECTED_COPY)).toBeTruthy();
    expect(screen.queryByText(TRANSIENT_COPY)).toBeNull();
    expect(screen.queryByText(BLOCKED_COPY)).toBeNull();
  });

  it("speaks up immediately when the FINAL ping fails — nothing follows it", async () => {
    // The onEnded ping is the one that unlocks Finish. If it is dropped there is
    // no later ping to quietly repair it, so the usual "wait for a second
    // failure" restraint would leave the member waiting forever.
    const h = mount(lesson({ durationSec: 120 }), undefined, (n) => (n === 1 ? "ok" : 500));
    const video = await findEl<HTMLVideoElement>("video");

    await play(video, 0.5); // anchor lands
    expect(screen.getByText(GATE_COPY)).toBeTruthy();

    await act(async () => {
      endAt(video, 120);
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(h.pings).toEqual([0, 120]);
    expect(await screen.findByText(TRANSIENT_COPY)).toBeTruthy();
    expect(screen.queryByText(GATE_COPY)).toBeNull();
  });
});
