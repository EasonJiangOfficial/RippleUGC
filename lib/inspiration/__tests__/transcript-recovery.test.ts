/**
 * Tests for lib/inspiration/transcript-recovery.ts — the shared re-scrape +
 * retry-ASR core behind both the durable worker fix and the backfill.
 *
 * All I/O is injected (scraper, transcriber, DB writers) so the suite runs with
 * zero network / DB traffic. The decision matrix is the load-bearing logic:
 * every terminal branch (dead / still-unfetchable / no-speech) must mark
 * unEnrichable EXACTLY once; every transient branch must leave the row alone;
 * and — the mutation-smoke property — a NON-media-fetch failure must NEVER
 * trigger a re-scrape.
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

  it("dead when the scrape returns null AND a key is configured (post gone)", async () => {
    const d = deps({ scrapeInstagramPost: vi.fn().mockResolvedValue(null) });
    const res = await recoverFreshMediaUrl(row(), d);
    expect(res).toEqual({ status: "dead", reason: RECOVERY_REASON.DEAD });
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

  it("still-unfetchable: fresh URL but retry STILL 403 → marked unEnrichable, not looped", async () => {
    const d = deps({
      scrapeInstagramPost: vi.fn().mockResolvedValue({ mediaUrl: "https://fresh/v.mp4" }),
      transcribe: vi.fn().mockResolvedValue(unfetchable),
    });
    const res = await recoverAndRetryTranscript(row(), d);

    expect(res.decision).toBe("still-unfetchable");
    expect(res.transcript).toBeNull();
    expect(res.markedUnEnrichable).toBe(true);
    expect(d.markUnEnrichable).toHaveBeenCalledWith("row-1", RECOVERY_REASON.STILL_UNFETCHABLE);
    // Bounded: one scrape, one retry — never a second scrape/retry.
    expect(d.scrapeInstagramPost).toHaveBeenCalledTimes(1);
    expect(d.transcribe).toHaveBeenCalledTimes(1);
  });

  it("recovered-no-speech: fresh URL, retry empty → marked unEnrichable", async () => {
    const d = deps({
      scrapeInstagramPost: vi.fn().mockResolvedValue({ mediaUrl: "https://fresh/v.mp4" }),
      transcribe: vi.fn().mockResolvedValue({ status: "empty" } as TranscriptionOutcome),
    });
    const res = await recoverAndRetryTranscript(row(), d);

    expect(res.decision).toBe("recovered-no-speech");
    expect(d.markUnEnrichable).toHaveBeenCalledWith("row-1", RECOVERY_REASON.NO_SPEECH);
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

  it("dead: post gone → marked unEnrichable, no persistMediaUrl", async () => {
    const d = deps({
      scrapeInstagramPost: vi.fn().mockResolvedValue(null),
      transcribe: vi.fn(),
    });
    const res = await recoverAndRetryTranscript(row(), d);

    expect(res.decision).toBe("dead");
    expect(d.markUnEnrichable).toHaveBeenCalledWith("row-1", RECOVERY_REASON.DEAD);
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

  it("does NOT re-scrape on an empty (no-speech) transcript", async () => {
    const scrape = vi.fn();
    const transcribe = vi.fn().mockResolvedValue({ status: "empty" } as TranscriptionOutcome);
    const d = deps({ scrapeInstagramPost: scrape, transcribe });

    const out = await recoverAwareTranscribe(
      { id: "row-1", mediaUrl: "https://stored/v.mp4", platform: "INSTAGRAM", postUrl: row().postUrl, platformVideoId: "x" },
      d,
    );
    expect(out).toBeNull();
    expect(scrape).not.toHaveBeenCalled();
  });
});
