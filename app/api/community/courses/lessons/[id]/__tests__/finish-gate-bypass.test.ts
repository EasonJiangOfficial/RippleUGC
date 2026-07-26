/**
 * THE PROGRESS → FINISH PAIR, unmocked between the two routes.
 *
 * This suite exists because the sibling finish-route tests stub
 * `getLessonProgressState`, which means they verify the gate against a value the
 * TEST supplies. That proves the finish route reads its input correctly and
 * nothing else — it cannot see the actual attack, which is that the input is
 * written by the same untrusted client one request earlier:
 *
 *     POST .../progress {positionSec: 86400}      ← client asserts the playhead
 *     POST .../finish                             ← gate reads what the client planted
 *
 * So here BOTH routes run for real against ONE in-memory LessonProgress row, with
 * a controlled clock. What is actually being asserted is the wall-clock rule: the
 * high-water mark may not advance faster than real time, so a jump-to-end ping
 * cannot unlock Finish immediately.
 *
 * What this suite does NOT claim: that the gate is unfakeable. It is not. A
 * caller willing to wait duration / MAX_PLAYBACK_RATE seconds and then ping can
 * finish without watching, and the last test pins that as KNOWN and ACCEPTED
 * rather than leaving it to be discovered as a surprise.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const LESSON_ID = "lesson-1";
const MEMBER_ID = "member-1";
const DURATION_SEC = 600; // a 10-minute video

interface ProgressRow {
  lessonId: string;
  userId: string;
  lastPositionSec: number;
  maxPositionSec: number;
  watchedAt: Date | null;
  updatedAt: Date;
}

/** One LessonProgress row, behaving like the real unique-keyed table. */
const db = vi.hoisted(() => ({ row: null as ProgressRow | null }));

const mocks = vi.hoisted(() => ({
  requireCommunityMember: vi.fn(),
  recomputeLessonStepsForMember: vi.fn(),
  getLessonForPlayback: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    lessonProgress: {
      findUnique: async () => db.row,
      upsert: async ({ update, create }: { update: Record<string, unknown>; create: Record<string, unknown> }) => {
        if (db.row) {
          Object.assign(db.row, update);
          // Prisma's @updatedAt — the anchor the wall-clock rule measures from.
          if (Object.keys(update).length > 0) db.row.updatedAt = new Date();
        } else {
          db.row = {
            lessonId: LESSON_ID,
            userId: MEMBER_ID,
            lastPositionSec: 0,
            maxPositionSec: 0,
            watchedAt: null,
            ...(create as Partial<ProgressRow>),
            updatedAt: new Date(),
          };
        }
        return db.row;
      },
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        if (!db.row) return { count: 0 };
        // Honour the guards the routes rely on for write-once / monotonicity.
        const lt = (where.maxPositionSec as { lt?: number } | undefined)?.lt;
        if (lt !== undefined && !(db.row.maxPositionSec < lt)) return { count: 0 };
        if ("watchedAt" in where && where.watchedAt === null && db.row.watchedAt !== null) {
          return { count: 0 };
        }
        Object.assign(db.row, data);
        db.row.updatedAt = new Date();
        return { count: 1 };
      },
    },
  },
}));
vi.mock("@/lib/community/member-access", () => ({
  requireCommunityMember: mocks.requireCommunityMember,
}));
vi.mock("@/lib/community/roadmap", () => ({
  recomputeLessonStepsForMember: mocks.recomputeLessonStepsForMember,
}));
// Only the lesson READ is stubbed. canFinishLesson, allowedMaxPosition and
// getLessonProgressState all run for real — they are the subject.
vi.mock("@/lib/community/courses", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/community/courses")>();
  return { ...actual, getLessonForPlayback: mocks.getLessonForPlayback };
});

import { POST as postProgress } from "@/app/api/community/courses/lessons/[id]/progress/route";
import { POST as postFinish } from "@/app/api/community/courses/lessons/[id]/finish/route";
import { MAX_PLAYBACK_RATE } from "@/lib/community/courses";

const ctx = () => ({ params: Promise.resolve({ id: LESSON_ID }) });

function progressReq(positionSec: number) {
  return new NextRequest(
    `http://localhost/api/community/courses/lessons/${LESSON_ID}/progress`,
    {
      method: "POST",
      body: JSON.stringify({ positionSec }),
      headers: { "Content-Type": "application/json" },
    },
  );
}
function finishReq() {
  return new NextRequest(
    `http://localhost/api/community/courses/lessons/${LESSON_ID}/finish`,
    { method: "POST" },
  );
}

async function ping(positionSec: number) {
  return (await postProgress(progressReq(positionSec), ctx())).json();
}
async function finish() {
  const res = await postFinish(finishReq(), ctx());
  return { status: res.status, body: await res.json() };
}

beforeEach(() => {
  vi.clearAllMocks();
  db.row = null;
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-07-25T00:00:00.000Z"));
  mocks.requireCommunityMember.mockResolvedValue({ memberId: MEMBER_ID, error: null });
  mocks.recomputeLessonStepsForMember.mockResolvedValue([]);
  mocks.getLessonForPlayback.mockResolvedValue({
    videoPath: "c/1/v.mp4",
    pdfPath: null,
    textContent: null,
    durationSec: DURATION_SEC,
    module: { course: { brandId: "brand-1", published: true } },
  });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("progress → finish, end to end: a fabricated playhead cannot unlock Finish", () => {
  it("REFUSES the two-call bypass — jump-to-end ping then finish", async () => {
    const pinged = await ping(86400);

    // The server did not believe it. The mark is clamped to the first-ping
    // allowance, not the 86400 that was claimed.
    expect(pinged.maxPositionSec).toBeLessThan(DURATION_SEC);
    expect(pinged.canFinish).toBe(false);

    const { status, body } = await finish();
    expect(status).toBe(409);
    expect(body.code).toBe("video_not_finished");
    expect(db.row!.watchedAt).toBeNull();
    expect(mocks.recomputeLessonStepsForMember).not.toHaveBeenCalled();
  });

  it("REFUSES a rapid burst of jump-to-end pings — no per-ping allowance to stack", async () => {
    for (let i = 0; i < 50; i++) {
      vi.advanceTimersByTime(20); // 20ms apart: 1 second of real time in total
      await ping(86400);
    }

    // 50 pings bought about a second's worth of credit, not 50 allowances.
    expect(db.row!.maxPositionSec).toBeLessThan(DURATION_SEC);
    expect((await finish()).status).toBe(409);
  });

  it("REFUSES a mark that outruns the clock even when pings look plausible", async () => {
    // Honest-looking cadence, dishonest arithmetic: 60s of claimed playback per
    // 1s of real time.
    for (let i = 1; i <= 10; i++) {
      vi.advanceTimersByTime(1_000);
      await ping(i * 60);
    }

    expect(db.row!.maxPositionSec).toBeLessThan(DURATION_SEC);
    expect((await finish()).status).toBe(409);
  });

  // The clock only starts once the member has pinged at least once — before
  // that there is no stored timestamp to measure elapsed time from, so the very
  // first ping is capped at INITIAL_MAX_POSITION_SEC regardless of how long the
  // page sat open. Every honest-path test below therefore opens with ping(0).
  it("caps the VERY FIRST ping, however long the caller waited beforehand", async () => {
    vi.advanceTimersByTime(DURATION_SEC * 10 * 1000);
    const first = await ping(DURATION_SEC);

    expect(first.maxPositionSec).toBeLessThan(DURATION_SEC);
    expect((await finish()).status).toBe(409);
  });

  it("still refuses at the OLD 90% auto-complete threshold, reached honestly", async () => {
    await ping(0); // anchor
    vi.advanceTimersByTime(DURATION_SEC * 1000);
    await ping(Math.floor(DURATION_SEC * 0.9));

    expect(db.row!.maxPositionSec).toBe(Math.floor(DURATION_SEC * 0.9));
    expect((await finish()).status).toBe(409);
  });

  it("ACCEPTS an honest real-time watch-through", async () => {
    // Ping every 30 seconds of real time with a matching playhead.
    for (let t = 30; t <= DURATION_SEC; t += 30) {
      vi.advanceTimersByTime(30_000);
      await ping(t);
    }

    expect(db.row!.maxPositionSec).toBe(DURATION_SEC);
    const { status, body } = await finish();
    expect(status).toBe(200);
    expect(body).toEqual({ finished: true, alreadyFinished: false, completedSteps: [] });
    expect(db.row!.watchedAt).toBeInstanceOf(Date);
  });

  it("keeps Finish available after the member scrubs back to re-watch", async () => {
    for (let t = 30; t <= DURATION_SEC; t += 30) {
      vi.advanceTimersByTime(30_000);
      await ping(t);
    }
    vi.advanceTimersByTime(1_000);
    const afterScrub = await ping(5); // rewound to the start

    expect(afterScrub.lastPositionSec).toBe(5); // resume point follows the member
    expect(afterScrub.maxPositionSec).toBe(DURATION_SEC); // high-water mark does not
    expect(afterScrub.canFinish).toBe(true);
    expect((await finish()).status).toBe(200);
  });

  it("a second finish is idempotent and does not re-fire roadmap completion", async () => {
    await ping(0); // anchor
    vi.advanceTimersByTime(DURATION_SEC * 1000);
    await ping(DURATION_SEC);

    const first = await finish();
    const watchedAt = db.row!.watchedAt;
    mocks.recomputeLessonStepsForMember.mockClear();
    const second = await finish();

    expect(first.body.alreadyFinished).toBe(false);
    expect(second.body.alreadyFinished).toBe(true);
    expect(db.row!.watchedAt).toEqual(watchedAt); // completion event is stable
    expect(mocks.recomputeLessonStepsForMember).not.toHaveBeenCalled();
  });
});

describe("the ACCEPTED residual gap — documented, not defended against", () => {
  /**
   * The rule is a wall-clock rule, so it constrains ELAPSED TIME, not attention.
   * A caller that simply waits can still finish without playing anything. This
   * test pins that as a known property: if someone later tightens the gate, this
   * failing is the signal to update the claims in the route headers too.
   */
  it("a caller who WAITS OUT duration / MAX_PLAYBACK_RATE can finish without watching", async () => {
    const waitSec = Math.ceil(DURATION_SEC / MAX_PLAYBACK_RATE) + 1;
    await ping(0); // open the lesson, establishing the anchor
    vi.advanceTimersByTime(waitSec * 1000);
    await ping(DURATION_SEC); // single jump-to-end ping, now affordable

    expect((await finish()).status).toBe(200);
    // The honest framing: the bypass costs real minutes rather than milliseconds.
    // "Cannot be skipped instantly" is the guarantee; "cannot be faked" is not.
    expect(waitSec).toBeGreaterThan(DURATION_SEC / MAX_PLAYBACK_RATE);
  });
});
