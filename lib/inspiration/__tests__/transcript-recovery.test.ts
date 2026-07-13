/**
 * Tests for lib/inspiration/transcript-recovery.ts — the shared re-scrape +
 * retry-ASR core behind both the durable worker fix and the backfill.
 *
 * All I/O is injected (scraper, transcriber, DB writers) so the suite runs with
 * zero network / DB traffic. The decision matrix is the load-bearing logic:
 * NO branch writes `unEnrichable` mid-flow — every POSITIVELY-permanent outcome
 * (dead / no-speech) emits `markedUnEnrichable:false` and DEFERS its dead-letter
 * to the caller's post-settle write, and every AMBIGUOUS/transient outcome
 * (still-unfetchable / scrape- or ASR-transient) is left retryable; and — the
 * mutation-smoke property — a NON-media-fetch failure must NEVER trigger a
 * re-scrape.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// The module imports prisma (for its default writers) + scrape helpers. We mock
// prisma so an accidental fall-through to a default writer can't touch a DB;
// every test injects explicit writer mocks so these are belt-and-suspenders.
vi.mock("@/lib/prisma", () => ({
  prisma: { publicCreatorVideo: { update: vi.fn() } },
}));
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  fetchInstagramPostViaRapidApi: vi.fn(),
}));

import {
  recoverFreshMediaUrl,
  recoverAndRetryTranscript,
  recoverAwareTranscribe,
  RECOVERY_REASON,
  type RecoveryRow,
  type RecoverAndRetryDeps,
} from "@/lib/inspiration/transcript-recovery";
import type { TranscriptionOutcome } from "@/lib/inspiration/transcribe";
import { Looter2BudgetExhaustedError } from "@/lib/scrape/looter2-budget";

const SILENT = { log: () => {}, warn: () => {} };

function row(overrides: Partial<RecoveryRow> = {}): RecoveryRow {
  return {
    id: "row-1",
    platform: "INSTAGRAM",
    postUrl: "https://www.instagram.com/reel/ABC123/",
    platformVideoId: "ig-vid-1",
    ...overrides,
  };
}

/** A deps bundle with every writer as a mock and the key present. */
function deps(overrides: Partial<RecoverAndRetryDeps> = {}): RecoverAndRetryDeps {
  return {
    scrapeInstagramPost: vi.fn(),
    transcribe: vi.fn(),
    persistMediaUrl: vi.fn(async () => {}),
    markUnEnrichable: vi.fn(async () => {}),
    hasRapidApiKey: () => true,
    isPermanentScrapeError: () => false,
    logger: SILENT,
    ...overrides,
  };
}

const ok = (t: string): TranscriptionOutcome => ({ status: "ok", transcript: t });
const unfetchable: TranscriptionOutcome = {
  status: "media-unfetchable",
  message: "403 failed to retrieve media",
};

describe("recoverFreshMediaUrl — classification", () => {
  beforeEach(() => vi.clearAllMocks());

  it("refreshed when the single-post scrape returns a mediaUrl", async () => {
    const d = deps({
      scrapeInstagramPost: vi.fn().mockResolvedValue({ mediaUrl: "https://fresh/v.mp4" }),
    });
    const res = await recoverFreshMediaUrl(row(), d);
    expect(res).toEqual({ status: "refreshed", mediaUrl: "https://fresh/v.mp4" });
  });

  it("dead (no-media) when the post exists but exposes no video URL", async () => {
    const d = deps({ scrapeInstagramPost: vi.fn().mockResolvedValue({ mediaUrl: null }) });
    const res = await recoverFreshMediaUrl(row(), d);
    expect(res).toEqual({ status: "dead", reason: RECOVERY_REASON.NO_MEDIA });
  });

  it("transient (NOT dead) when the scrape returns an ambiguous null even WITH a key (R5)", async () => {
    // The scrape layer collapses a genuinely-deleted post AND a transient
    // 429/5xx/timeout to the SAME null, so an ambiguous null must NEVER
    // dead-letter a possibly-recoverable row — it is transient, retried later.
    const d = deps({ scrapeInstagramPost: vi.fn().mockResolvedValue(null) });
    const res = await recoverFreshMediaUrl(row(), d);
    expect(res.status).toBe("transient");
    expect(res.status).not.toBe("dead");
  });

  it("dead ONLY on a CONFIRMED-permanent condition (ambiguous null → transient, permanent throw → dead)", async () => {
    // Ambiguous null → transient (recoverable).
    const nullRes = await recoverFreshMediaUrl(
      row(),
      deps({ scrapeInstagramPost: vi.fn().mockResolvedValue(null) }),
    );
    expect(nullRes.status).toBe("transient");
    // A POSITIVELY-detected permanent error (404 / not-found) → dead.
    const permRes = await recoverFreshMediaUrl(
      row(),
      deps({
        scrapeInstagramPost: vi.fn().mockRejectedValue(new Error("404 not found")),
        isPermanentScrapeError: () => true,
      }),
    );
    expect(permRes).toEqual({ status: "dead", reason: RECOVERY_REASON.DEAD });
  });

  it("transient (NOT dead) when the scrape returns null but NO key is configured", async () => {
    const d = deps({
      scrapeInstagramPost: vi.fn().mockResolvedValue(null),
      hasRapidApiKey: () => false,
    });
    const res = await recoverFreshMediaUrl(row(), d);
    expect(res.status).toBe("transient");
  });

  it("transient on a Looter2BudgetExhaustedError (never dead-letter)", async () => {
    const d = deps({
      scrapeInstagramPost: vi
        .fn()
        .mockRejectedValue(new Looter2BudgetExhaustedError("bulk", 800, 1000)),
    });
    const res = await recoverFreshMediaUrl(row(), d);
    expect(res.status).toBe("transient");
  });

  it("dead on a permanent scrape error (404 / not found)", async () => {
    const d = deps({
      scrapeInstagramPost: vi.fn().mockRejectedValue(new Error("404 not found")),
      isPermanentScrapeError: () => true,
    });
    const res = await recoverFreshMediaUrl(row(), d);
    expect(res).toEqual({ status: "dead", reason: RECOVERY_REASON.DEAD });
  });

  it("transient on a non-permanent scrape throw", async () => {
    const d = deps({
      scrapeInstagramPost: vi.fn().mockRejectedValue(new Error("socket hang up")),
      isPermanentScrapeError: () => false,
    });
    const res = await recoverFreshMediaUrl(row(), d);
    expect(res.status).toBe("transient");
  });

  it("unsupported for a non-Instagram platform (no scrape attempted)", async () => {
    const scrape = vi.fn();
    const res = await recoverFreshMediaUrl(row({ platform: "TIKTOK" }), deps({ scrapeInstagramPost: scrape }));
    expect(res.status).toBe("unsupported");
    expect(scrape).not.toHaveBeenCalled();
  });

  it("unsupported when the row has no postUrl (cannot build a request)", async () => {
    const scrape = vi.fn();
    const res = await recoverFreshMediaUrl(row({ postUrl: null }), deps({ scrapeInstagramPost: scrape }));
    expect(res.status).toBe("unsupported");
    expect(scrape).not.toHaveBeenCalled();
  });
});

describe("recoverAndRetryTranscript — full orchestration", () => {
  beforeEach(() => vi.clearAllMocks());

  it("recovered: fresh URL persisted + retry transcribes (NO unEnrichable)", async () => {
    const d = deps({
      scrapeInstagramPost: vi.fn().mockResolvedValue({ mediaUrl: "https://fresh/v.mp4" }),
      transcribe: vi.fn().mockResolvedValue(ok("RECOVERED TRANSCRIPT")),
    });
    const res = await recoverAndRetryTranscript(row(), d);

    expect(res.decision).toBe("recovered");
    expect(res.transcript).toBe("RECOVERED TRANSCRIPT");
    expect(d.persistMediaUrl).toHaveBeenCalledWith("row-1", "https://fresh/v.mp4");
    expect(d.markUnEnrichable).not.toHaveBeenCalled();
    // Exactly ONE re-scrape + ONE ASR retry.
    expect(d.scrapeInstagramPost).toHaveBeenCalledTimes(1);
    expect(d.transcribe).toHaveBeenCalledTimes(1);
  });

  it("still-unfetchable: fresh URL but retry STILL 403 → left RETRYABLE, NOT dead-lettered (ambiguous)", async () => {
    const d = deps({
      scrapeInstagramPost: vi.fn().mockResolvedValue({ mediaUrl: "https://fresh/v.mp4" }),
      transcribe: vi.fn().mockResolvedValue(unfetchable),
    });
    const res = await recoverAndRetryTranscript(row(), d);

    expect(res.decision).toBe("still-unfetchable");
    expect(res.transcript).toBeNull();
    // A fresh URL Groq still can't fetch is AMBIGUOUS (geo / private / a transient
    // CDN 403 that slipped the exclusion filter), NOT proof the post is gone — so
    // the row is left retryable and is NEVER marked unEnrichable (no mid-flow
    // write, and the caller does not defer a mark either). Marking it here would
    // both strand the row on a later transient enrichVideo throw AND permanently
    // drop a still-live post.
    expect(res.markedUnEnrichable).toBe(false);
    expect(d.markUnEnrichable).not.toHaveBeenCalled();
    // The fresh URL WAS persisted so a later retry is cheap.
    expect(res.mediaUrl).toBe("https://fresh/v.mp4");
    expect(d.persistMediaUrl).toHaveBeenCalledWith("row-1", "https://fresh/v.mp4");
    // Bounded: one scrape, one retry — never a second scrape/retry.
    expect(d.scrapeInstagramPost).toHaveBeenCalledTimes(1);
    expect(d.transcribe).toHaveBeenCalledTimes(1);
  });

  it("recovered-no-speech (R6 + Round 3): fresh URL, retry empty → DEFERS the mark (no mid-flow write)", async () => {
    const d = deps({
      scrapeInstagramPost: vi.fn().mockResolvedValue({ mediaUrl: "https://fresh/v.mp4" }),
      transcribe: vi.fn().mockResolvedValue({ status: "empty" } as TranscriptionOutcome),
    });
    const res = await recoverAndRetryTranscript(row(), d);

    expect(res.decision).toBe("recovered-no-speech");
    // Round 3 (anti-stranding, symmetric to the stored-no-speech Finding 1): the
    // terminal mark is DEFERRED — NOT written mid-flow. Writing unEnrichable=true
    // here would strand the row in the LIVE worker if a later enrichVideo step
    // threw transiently (the worker's `enrichedAt IS NULL AND unEnrichable=false`
    // selector would exclude an already-flipped row forever). The CALLER
    // dead-letters post-settle.
    expect(res.markedUnEnrichable).toBe(false);
    expect(d.markUnEnrichable).not.toHaveBeenCalled();
    // The reason is still carried on the decision so the caller writes it verbatim.
    expect(res.reason).toBe(RECOVERY_REASON.NO_SPEECH);
    // The fresh URL WAS persisted, so a post-settle retry is cheap (no re-scrape).
    expect(res.mediaUrl).toBe("https://fresh/v.mp4");
    expect(d.persistMediaUrl).toHaveBeenCalledWith("row-1", "https://fresh/v.mp4");
    // Bounded: exactly one re-scrape + one ASR retry.
    expect(d.scrapeInstagramPost).toHaveBeenCalledTimes(1);
    expect(d.transcribe).toHaveBeenCalledTimes(1);
  });

  it("retry-transient: fresh URL, retry rate-limited → NOT dead-lettered", async () => {
    const d = deps({
      scrapeInstagramPost: vi.fn().mockResolvedValue({ mediaUrl: "https://fresh/v.mp4" }),
      transcribe: vi.fn().mockResolvedValue({ status: "error", message: "429 rate limit" } as TranscriptionOutcome),
    });
    const res = await recoverAndRetryTranscript(row(), d);

    expect(res.decision).toBe("retry-transient");
    expect(res.markedUnEnrichable).toBe(false);
    expect(d.markUnEnrichable).not.toHaveBeenCalled();
    // Fresh URL WAS persisted so the next pass retries cheaply.
    expect(d.persistMediaUrl).toHaveBeenCalledWith("row-1", "https://fresh/v.mp4");
  });

  it("dead: post CONFIRMED gone (permanent 404 throw) → DEFERS the mark (no mid-flow write), no persistMediaUrl", async () => {
    const d = deps({
      scrapeInstagramPost: vi.fn().mockRejectedValue(new Error("404 not found")),
      isPermanentScrapeError: () => true,
      transcribe: vi.fn(),
    });
    const res = await recoverAndRetryTranscript(row(), d);

    expect(res.decision).toBe("dead");
    // Positively-permanent, but the dead-letter is DEFERRED to post-settle
    // (symmetric to no-speech): writing unEnrichable=true here would strand the
    // row if a later enrichVideo step (persistScalars/persistEmbedding) threw
    // transiently. The reason is carried on the decision so the CALLER writes it
    // verbatim after a clean settle.
    expect(res.markedUnEnrichable).toBe(false);
    expect(res.reason).toBe(RECOVERY_REASON.DEAD);
    expect(d.markUnEnrichable).not.toHaveBeenCalled();
    // No re-scrape retry against a dead post; no fresh URL to persist.
    expect(d.persistMediaUrl).not.toHaveBeenCalled();
    expect(d.transcribe).not.toHaveBeenCalled();
  });

  it("scrape-transient (NOT dead): an ambiguous null scrape leaves the row recoverable (R5)", async () => {
    const d = deps({
      scrapeInstagramPost: vi.fn().mockResolvedValue(null),
      transcribe: vi.fn(),
    });
    const res = await recoverAndRetryTranscript(row(), d);

    // The whole point of R5: a null scrape must NOT dead-letter the row.
    expect(res.decision).toBe("scrape-transient");
    expect(res.markedUnEnrichable).toBe(false);
    expect(d.markUnEnrichable).not.toHaveBeenCalled();
    expect(d.persistMediaUrl).not.toHaveBeenCalled();
    expect(d.transcribe).not.toHaveBeenCalled();
  });

  it("scrape-transient: transient scrape error → row left untouched", async () => {
    const d = deps({
      scrapeInstagramPost: vi.fn().mockRejectedValue(new Error("timeout")),
      isPermanentScrapeError: () => false,
      transcribe: vi.fn(),
    });
    const res = await recoverAndRetryTranscript(row(), d);

    expect(res.decision).toBe("scrape-transient");
    expect(d.markUnEnrichable).not.toHaveBeenCalled();
    expect(d.persistMediaUrl).not.toHaveBeenCalled();
    expect(d.transcribe).not.toHaveBeenCalled();
  });

  it("fires onDecision exactly once with the result", async () => {
    const onDecision = vi.fn();
    const d = deps({
      scrapeInstagramPost: vi.fn().mockResolvedValue({ mediaUrl: "https://fresh/v.mp4" }),
      transcribe: vi.fn().mockResolvedValue(ok("T")),
      onDecision,
    });
    await recoverAndRetryTranscript(row(), d);
    expect(onDecision).toHaveBeenCalledTimes(1);
    expect(onDecision.mock.calls[0][0].decision).toBe("recovered");
  });
});

describe("recoverAwareTranscribe — the enrichVideo override", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns the transcript from the STORED url and never re-scrapes on success", async () => {
    const scrape = vi.fn();
    const d = deps({
      scrapeInstagramPost: scrape,
      transcribe: vi.fn().mockResolvedValue(ok("STORED TRANSCRIPT")),
    });
    const out = await recoverAwareTranscribe(
      { id: "row-1", mediaUrl: "https://stored/v.mp4", platform: "INSTAGRAM", postUrl: row().postUrl, platformVideoId: "x" },
      d,
    );
    expect(out).toBe("STORED TRANSCRIPT");
    expect(scrape).not.toHaveBeenCalled();
  });

  it("re-scrapes + retries ONLY on a media-fetch 403", async () => {
    const transcribe = vi
      .fn()
      .mockResolvedValueOnce(unfetchable) // stored url 403s
      .mockResolvedValueOnce(ok("RECOVERED")); // fresh url transcribes
    const scrape = vi.fn().mockResolvedValue({ mediaUrl: "https://fresh/v.mp4" });
    const d = deps({ scrapeInstagramPost: scrape, transcribe });

    const out = await recoverAwareTranscribe(
      { id: "row-1", mediaUrl: "https://expired/v.mp4", platform: "INSTAGRAM", postUrl: row().postUrl, platformVideoId: "x" },
      d,
    );
    expect(out).toBe("RECOVERED");
    expect(scrape).toHaveBeenCalledTimes(1);
    expect(transcribe).toHaveBeenCalledTimes(2);
  });

  it("does NOT re-scrape on a rate-limit / non-media-fetch error (mutation-smoke property)", async () => {
    const scrape = vi.fn();
    const transcribe = vi
      .fn()
      .mockResolvedValue({ status: "error", message: "429 rate limit" } as TranscriptionOutcome);
    const d = deps({ scrapeInstagramPost: scrape, transcribe });

    const out = await recoverAwareTranscribe(
      { id: "row-1", mediaUrl: "https://stored/v.mp4", platform: "INSTAGRAM", postUrl: row().postUrl, platformVideoId: "x" },
      d,
    );
    expect(out).toBeNull();
    expect(scrape).not.toHaveBeenCalled();
    expect(transcribe).toHaveBeenCalledTimes(1);
  });

  it("terminal no-speech (R6 + Finding 1): empty on a still-valid stored URL → DEFERS the mark, no mid-flow write, no re-scrape", async () => {
    const scrape = vi.fn();
    const transcribe = vi.fn().mockResolvedValue({ status: "empty" } as TranscriptionOutcome);
    const onDecision = vi.fn();
    const d = deps({ scrapeInstagramPost: scrape, transcribe, onDecision });

    const out = await recoverAwareTranscribe(
      { id: "row-1", mediaUrl: "https://stored/v.mp4", platform: "INSTAGRAM", postUrl: row().postUrl, platformVideoId: "x" },
      d,
    );
    expect(out).toBeNull();
    // No re-scrape — only a stale / unfetchable URL is ever re-scraped.
    expect(scrape).not.toHaveBeenCalled();
    // Finding 1 (the load-bearing anti-stranding property): the terminal mark is
    // NOT written mid-flow. Writing unEnrichable=true here would strand the row
    // in the LIVE worker if a later enrichVideo step threw transiently — the
    // worker's retry selector (enrichedAt IS NULL AND unEnrichable=false) would
    // then exclude an already-flipped row forever. The CALLER dead-letters
    // post-settle instead.
    expect(d.markUnEnrichable).not.toHaveBeenCalled();
    // A terminal-no-speech decision is emitted exactly once so the backfill can
    // tally it AND perform the deferred dead-letter after the row fully settles.
    expect(onDecision).toHaveBeenCalledTimes(1);
    expect(onDecision.mock.calls[0][0]).toMatchObject({
      decision: "stored-no-speech",
      // markedUnEnrichable is FALSE — this function performed no write.
      markedUnEnrichable: false,
      transcript: null,
      mediaUrl: null,
      reason: RECOVERY_REASON.NO_SPEECH_STORED,
    });
  });

  it("recovered no-speech via re-scrape (R6 + Round 3): stored 403 → fresh URL → empty → DEFERS the mark, no mid-flow write", async () => {
    // The WORKER path shape (recoverAwareTranscribe is what the live worker wires
    // with NO deps → the default prisma writer). The stored URL 403s → re-scrape
    // yields a fresh URL → the retry ASR finds the clip silent (empty). The
    // terminal mark must be DEFERRED (not written mid-flow) exactly like the
    // stored-no-speech case, so a later transient enrichVideo step cannot strand
    // the row in the worker. The injected markUnEnrichable mock stands in for the
    // writer that would run in production; proving it is never called proves no
    // mid-flow write regardless of which writer (default or injected) is wired.
    const scrape = vi.fn().mockResolvedValue({ mediaUrl: "https://fresh/v.mp4" });
    const transcribe = vi
      .fn()
      .mockResolvedValueOnce(unfetchable) // stored url 403s → triggers re-scrape
      .mockResolvedValueOnce({ status: "empty" } as TranscriptionOutcome); // fresh url silent
    const onDecision = vi.fn();
    const d = deps({ scrapeInstagramPost: scrape, transcribe, onDecision });

    const out = await recoverAwareTranscribe(
      { id: "row-1", mediaUrl: "https://expired/v.mp4", platform: "INSTAGRAM", postUrl: row().postUrl, platformVideoId: "x" },
      d,
    );
    expect(out).toBeNull();
    // A re-scrape DID happen here (media-fetch 403) — unlike the stored-no-speech
    // case, which never re-scrapes.
    expect(scrape).toHaveBeenCalledTimes(1);
    // Load-bearing anti-stranding property: NO mid-flow unEnrichable write.
    expect(d.markUnEnrichable).not.toHaveBeenCalled();
    // The deferred decision is emitted exactly once so the backfill can tally it
    // AND perform the post-settle dead-letter after the row fully settles.
    expect(onDecision).toHaveBeenCalledTimes(1);
    expect(onDecision.mock.calls[0][0]).toMatchObject({
      decision: "recovered-no-speech",
      markedUnEnrichable: false,
      transcript: null,
      mediaUrl: "https://fresh/v.mp4",
      reason: RECOVERY_REASON.NO_SPEECH,
    });
  });

  it("does NOT re-scrape and does NOT dead-letter on a transient stored-URL error", async () => {
    const scrape = vi.fn();
    const markUnEnrichable = vi.fn(async () => {});
    const transcribe = vi
      .fn()
      .mockResolvedValue({ status: "error", message: "429" } as TranscriptionOutcome);
    const d = deps({ scrapeInstagramPost: scrape, transcribe, markUnEnrichable });

    const out = await recoverAwareTranscribe(
      { id: "row-1", mediaUrl: "https://stored/v.mp4", platform: "INSTAGRAM", postUrl: row().postUrl, platformVideoId: "x" },
      d,
    );
    expect(out).toBeNull();
    expect(scrape).not.toHaveBeenCalled();
    // A transient ASR error must leave the row retryable — no dead-letter.
    expect(markUnEnrichable).not.toHaveBeenCalled();
  });
});

describe("F3 — a no-speech clip reports its PROCESSED minutes via onAsrDuration", () => {
  beforeEach(() => vi.clearAllMocks());

  it("recoverAwareTranscribe fires onAsrDuration on a stored-URL empty (Groq processed audio → book, not refund)", async () => {
    const onAsrDuration = vi.fn();
    const d = deps({
      // Stored URL fetches fine, clip is silent, Groq reports 90s.
      transcribe: vi.fn().mockResolvedValue({
        status: "empty",
        durationSec: 90,
      } as TranscriptionOutcome),
      onAsrDuration,
    });

    const out = await recoverAwareTranscribe(
      { id: "row-1", mediaUrl: "https://stored/v.mp4", platform: "INSTAGRAM", postUrl: row().postUrl, platformVideoId: "x" },
      d,
    );

    expect(out).toBeNull(); // no transcript…
    // …but the PROCESSED minutes are reported so a metered caller keeps/reconciles
    // the reservation instead of refunding it (the F3 bug: a silent clip was
    // wrongly refunded because onAsrDuration never fired).
    expect(onAsrDuration).toHaveBeenCalledTimes(1);
    expect(onAsrDuration).toHaveBeenCalledWith(90);
  });

  it("recoverAwareTranscribe reports null when Groq omitted the empty-clip duration", async () => {
    const onAsrDuration = vi.fn();
    const d = deps({
      transcribe: vi.fn().mockResolvedValue({ status: "empty" } as TranscriptionOutcome),
      onAsrDuration,
    });

    await recoverAwareTranscribe(
      { id: "row-1", mediaUrl: "https://stored/v.mp4", platform: "INSTAGRAM", postUrl: row().postUrl, platformVideoId: "x" },
      d,
    );
    // Fired with null → the meter keeps the nominal estimate (unknown length),
    // which is NOT a refund. Real audio was processed.
    expect(onAsrDuration).toHaveBeenCalledTimes(1);
    expect(onAsrDuration).toHaveBeenCalledWith(null);
  });

  it("recoverAndRetryTranscript fires onAsrDuration on a recovered (re-scraped) empty", async () => {
    const onAsrDuration = vi.fn();
    const d = deps({
      scrapeInstagramPost: vi.fn().mockResolvedValue({ mediaUrl: "https://fresh/v.mp4" }),
      transcribe: vi.fn().mockResolvedValue({
        status: "empty",
        durationSec: 33,
      } as TranscriptionOutcome),
      onAsrDuration,
    });

    const res = await recoverAndRetryTranscript(row(), d);

    expect(res.decision).toBe("recovered-no-speech");
    expect(onAsrDuration).toHaveBeenCalledTimes(1);
    expect(onAsrDuration).toHaveBeenCalledWith(33);
  });

  it("does NOT fire onAsrDuration when ASR never processed audio (media-unfetchable → still-unfetchable) — a true failure still refunds", async () => {
    const onAsrDuration = vi.fn();
    const d = deps({
      // Stored URL 403s → re-scrape yields a fresh URL → the retry STILL 403s:
      // Groq never got the bytes, so no minutes were processed.
      scrapeInstagramPost: vi.fn().mockResolvedValue({ mediaUrl: "https://fresh/v.mp4" }),
      transcribe: vi.fn().mockResolvedValue(unfetchable),
      onAsrDuration,
    });

    const out = await recoverAwareTranscribe(
      { id: "row-1", mediaUrl: "https://stored/v.mp4", platform: "INSTAGRAM", postUrl: row().postUrl, platformVideoId: "x" },
      d,
    );

    expect(out).toBeNull();
    // No audio processed → the event never fires → a metered caller RELEASES.
    expect(onAsrDuration).not.toHaveBeenCalled();
  });
});
