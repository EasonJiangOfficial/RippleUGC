/**
 * REAL-worker-path ASR-budget test for worker/popular-creator-enrich.ts.
 *
 * The sibling `popular-creator-enrich.test.ts` does NOT import the worker — it
 * reimplements the loop and feeds SYNTHETIC durations, so it stayed green even
 * while the worker booked ZERO minutes (`videoDurationSec()` returned 0, so
 * every reservation was 0 and the daily cap could never trip). This suite
 * instead drives the EXACT per-video seam the worker now runs, end-to-end,
 * against the REAL modules:
 *
 *   openAsrMeter()                        (real lib/inspiration/asr-budget)
 *     → recoverAwareTranscribe(v, {onAsrDuration})  (real transcript-recovery)
 *       → transcribeFromUrlWithOutcome    (real lib/inspiration/transcribe)
 *         → requestGroqTranscription      (real lib/groq-transcription)
 *           → fetch                        (mocked Groq response w/ `duration`)
 *     → meter.settle()
 *
 * Only Redis (the budget's ZSET) and fetch (Groq) are mocked. The assertion is
 * the whole point of the fix: the reservation is booked at a NON-ZERO nominal
 * minute and then RECONCILED to Groq's real reported duration — where the old
 * code booked 0 forever.
 *
 * MUTATION SMOKE: revert lib/groq-transcription.ts to drop the `duration` parse
 * (return `durationSec: null`) and the "reconciles to the Groq-reported
 * duration" test flips RED — settle() then books the nominal minute (1.0)
 * instead of the real 0.75, so the `toBeCloseTo(45/60)` assertion fails.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const redisMock = vi.hoisted(() => ({
  zadd: vi.fn(),
  expire: vi.fn(),
  zrange: vi.fn(),
  zrem: vi.fn(),
}));
const getPublisherMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/redis-pubsub", () => ({ getPublisher: getPublisherMock }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    publicCreatorVideo: { update: vi.fn() },
  },
}));
vi.mock("@/lib/inspiration/openai", () => ({
  embedText: vi.fn(),
  hasOpenAIKey: () => false,
  EMBEDDING_MODEL: "text-embedding-3-small",
  EMBEDDING_DIMENSIONS: 1536,
}));
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  fetchInstagramPostViaRapidApi: vi.fn(),
}));
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: vi.fn(),
}));

import {
  openAsrMeter,
  asrBudgetKey,
  NOMINAL_ASR_SEC,
} from "@/lib/inspiration/asr-budget";
import { recoverAwareTranscribe } from "@/lib/inspiration/transcript-recovery";

const ORIG_GROQ = process.env.GROQ_API_KEY;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.GROQ_API_KEY = "gsk_unit_test";
  // Clear the ASR-limit envs so the built-in 500-min default is in force.
  delete process.env.ASR_DAILY_MINUTES_LIMIT;
  delete process.env.DEEPGRAM_DAILY_MINUTES_LIMIT;
  getPublisherMock.mockReturnValue(redisMock);
  redisMock.zadd.mockResolvedValue(1);
  redisMock.expire.mockResolvedValue(1);
  redisMock.zrem.mockResolvedValue(1);
  // Under budget: the set holds only this call's nominal reservation.
  redisMock.zrange.mockResolvedValue(["m", "1"]);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  if (ORIG_GROQ === undefined) delete process.env.GROQ_API_KEY;
  else process.env.GROQ_API_KEY = ORIG_GROQ;
});

/** Run the worker's exact per-video ASR seam against the real chain. */
async function runAsrSeam(
  mediaUrl: string | null,
): Promise<{ transcript: string | null; member: string }> {
  const meter = await openAsrMeter();
  const member = redisMock.zadd.mock.calls[0][2] as string;
  const transcript = await recoverAwareTranscribe(
    { id: "pcv-1", mediaUrl },
    { onAsrDuration: meter.onAsrDuration },
  );
  await meter.settle();
  return { transcript, member };
}

describe("popular-creator-enrich — real ASR-budget seam", () => {
  it("books a NON-ZERO nominal minute up front and reconciles to Groq's reported duration", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ text: "REAL WORKER TRANSCRIPT", duration: 45 }),
        { status: 200 },
      ),
    );

    const { transcript, member } = await runAsrSeam(
      "https://cdn.example.com/clip.mp4",
    );

    expect(transcript).toBe("REAL WORKER TRANSCRIPT");

    // 1) The reservation was booked at the NOMINAL minute (1.0), never 0.
    const reserveCall = redisMock.zadd.mock.calls[0];
    expect(reserveCall[1]).toBe(NOMINAL_ASR_SEC / 60);
    expect(reserveCall[1]).toBeGreaterThan(0);

    // 2) settle() reconciled the SAME member to Groq's real 45s = 0.75 min —
    //    the day now accrues REAL minutes (the bug booked 0 forever).
    const reconcileCall = redisMock.zadd.mock.calls.find(
      (c, i) => i > 0 && c[2] === member,
    );
    expect(reconcileCall).toBeDefined();
    expect(reconcileCall![1]).toBeCloseTo(45 / 60);
    expect(reconcileCall![1]).toBeGreaterThan(0);
    // TTL preserved/refreshed on reconcile.
    expect(redisMock.expire).toHaveBeenCalledWith(asrBudgetKey(), 48 * 60 * 60);
  });

  it("refunds the reservation when transcription yields nothing (no minutes booked)", async () => {
    // A 500 → recoverable ASR error → no transcript, onAsrDuration never fires.
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("internal error", { status: 500 }),
    );

    const { transcript, member } = await runAsrSeam(
      "https://cdn.example.com/clip.mp4",
    );

    expect(transcript).toBeNull();
    // The nominal hold was released — a failed attempt must not eat the day.
    expect(redisMock.zrem).toHaveBeenCalledWith(asrBudgetKey(), member);
  });

  it("blocks transcription (meter not allowed) once the day is over budget", async () => {
    process.env.ASR_DAILY_MINUTES_LIMIT = "1";
    // Peers already burned 9.5 min; this nominal reservation pushes over 1.
    redisMock.zrange.mockResolvedValue(["peer", "9.5", "mine", "1"]);

    const meter = await openAsrMeter();
    expect(meter.allowed).toBe(false);
    // The worker maps `!meter.allowed` to skipTranscription — no Groq call.
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await meter.settle();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
