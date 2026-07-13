/**
 * F4 — ASR budget DEFERRAL in enrichVideo (lib/inspiration/enrich.ts).
 *
 * A row skipped SOLELY because the daily ASR budget is exhausted (usable media,
 * no transcript yet) must be DEFERRED — its `asrDeferredUntil` stamped to the
 * next UTC budget reset WITHOUT stamping `enrichedAt` or spending an embedding —
 * so the recurring worker re-picks and transcribes it once the budget resets,
 * with the embedding paid exactly ONCE (when the transcript finally exists) and
 * never re-spent while deferred.
 *
 * Everything else must finalize EXACTLY as before: a media-less row, a cached
 * hit, an over-duration / non-budget skip, an already-transcribed row, and any
 * caller that did NOT wire `persistBudgetDeferral` (the transcript backfill and
 * the post-detail transcribe route) — none of them defer.
 *
 * These drive the REAL `enrichVideo` with an injected `persist` (spies) so the
 * defer decision + the embedding-spend accounting are observed directly. Only
 * OpenAI (embedText) + the cross-table cache are mocked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    trendVideo: { update: vi.fn(), findUnique: vi.fn() },
    publicCreatorVideo: { update: vi.fn() },
    $executeRaw: vi.fn(),
  },
}));
const embedTextMock = vi.hoisted(() => vi.fn(async () => [0.1, 0.2, 0.3]));
vi.mock("@/lib/inspiration/openai", () => ({
  embedText: embedTextMock,
  hasOpenAIKey: () => true,
  EMBEDDING_MODEL: "text-embedding-3-small",
  EMBEDDING_DIMENSIONS: 1536,
}));
vi.mock("@/lib/inspiration/transcript-cache", () => ({
  lookupCachedEnrichment: vi.fn(async () => null),
}));
// transcribeFromUrl is only reached when NOT skipping and no override is passed;
// stub it so an accidental call is observable rather than hitting the network.
const transcribeFromUrlMock = vi.hoisted(() => vi.fn(async () => "DEFAULT-T"));
vi.mock("@/lib/inspiration/transcribe", () => ({
  transcribeFromUrl: transcribeFromUrlMock,
  hasAsrKey: () => true,
}));

import { enrichVideo, type EnrichPersist } from "@/lib/inspiration/enrich";
import { nextAsrBudgetResetAt } from "@/lib/inspiration/asr-budget";
import { lookupCachedEnrichment } from "@/lib/inspiration/transcript-cache";

function persistSpies() {
  // Type each spy with the REAL EnrichPersist member signature so vitest infers
  // the true parameter tuple — a bare `vi.fn(async () => {})` infers `[]`, which
  // makes `.mock.calls[0][0]` an out-of-bounds tuple access (TS2493).
  const persistScalars = vi.fn<EnrichPersist["persistScalars"]>(async () => {});
  const persistEmbedding = vi.fn<EnrichPersist["persistEmbedding"]>(async () => {});
  const persistBudgetDeferral =
    vi.fn<NonNullable<EnrichPersist["persistBudgetDeferral"]>>(async () => {});
  const persist: EnrichPersist = {
    persistScalars,
    persistEmbedding,
    persistBudgetDeferral,
  };
  return { persist, persistScalars, persistEmbedding, persistBudgetDeferral };
}

const MEDIA = "https://cdn.example.com/clip.mp4";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(lookupCachedEnrichment).mockResolvedValue(null as never);
});

describe("enrichVideo — F4 budget deferral", () => {
  it("DEFERS a budget-skipped row: stamps asrDeferredUntil (next UTC reset), NO enrichedAt, NO embedding spend", async () => {
    const { persist, persistScalars, persistEmbedding, persistBudgetDeferral } =
      persistSpies();

    const before = Date.now();
    const res = await enrichVideo(
      { id: "v1", caption: "a caption", mediaUrl: MEDIA, transcript: null },
      persist,
      { skipTranscription: true, budgetDeferred: true },
    );

    // Deferred: not enriched, distinct skippedReason, no transcript/embedding.
    expect(res).toEqual({
      enriched: false,
      skippedReason: "budget-deferred",
      hasTranscript: false,
      hasEmbedding: false,
    });
    // The deferral marker was stamped to the next UTC budget reset…
    expect(persistBudgetDeferral).toHaveBeenCalledTimes(1);
    const deferUntil = persistBudgetDeferral.mock.calls[0][0] as Date;
    expect(deferUntil.getTime()).toBe(nextAsrBudgetResetAt(new Date(before)).getTime());
    // …and it is strictly in the FUTURE (so the selector gates the row out today).
    expect(deferUntil.getTime()).toBeGreaterThan(before);
    // Crucially: NO finalize (would strand the row) and NO embedding spend.
    expect(persistScalars).not.toHaveBeenCalled();
    expect(persistEmbedding).not.toHaveBeenCalled();
    expect(embedTextMock).not.toHaveBeenCalled();
  });

  it("does NOT re-embed a deferred row on retry — embedding is paid exactly ONCE, when the transcript finally exists", async () => {
    const { persist, persistScalars, persistEmbedding, persistBudgetDeferral } =
      persistSpies();
    const video = { id: "v1", caption: "a caption", mediaUrl: MEDIA, transcript: null };

    // Cycle 1 — over budget: deferred, zero embedding spend.
    await enrichVideo(video, persist, {
      skipTranscription: true,
      budgetDeferred: true,
    });
    expect(embedTextMock).not.toHaveBeenCalled();
    expect(persistEmbedding).not.toHaveBeenCalled();

    // Cycle 2 — budget available (day rolled over): transcribe + enrich ONCE.
    const res = await enrichVideo(video, persist, {
      skipTranscription: false,
      budgetDeferred: false,
      transcribe: async () => "the real transcript",
    });

    expect(res.enriched).toBe(true);
    expect(res.hasTranscript).toBe(true);
    // The embedding call (which costs money) ran EXACTLY once across both
    // cycles — never during the deferral, exactly once on the real enrich.
    expect(embedTextMock).toHaveBeenCalledTimes(1);
    expect(persistEmbedding).toHaveBeenCalledTimes(1);
    // The scalar finalize (enrichedAt stamp) happened only on the real enrich.
    expect(persistScalars).toHaveBeenCalledTimes(1);
    expect(persistScalars.mock.calls[0][0]).toMatchObject({
      transcript: "the real transcript",
    });
    // The deferral marker was written once (cycle 1), never on the enrich cycle.
    expect(persistBudgetDeferral).toHaveBeenCalledTimes(1);
  });

  it("a MEDIA-LESS budget skip finalizes (caption-only) — never defers (nothing to owe)", async () => {
    const { persist, persistScalars, persistBudgetDeferral } = persistSpies();

    const res = await enrichVideo(
      { id: "v2", caption: "caption only", mediaUrl: null, transcript: null },
      persist,
      { skipTranscription: true, budgetDeferred: true },
    );

    // No media → nothing to transcribe later → finalize now, do NOT defer.
    expect(res.enriched).toBe(true);
    expect(res.skippedReason).toBeUndefined();
    expect(persistScalars).toHaveBeenCalledTimes(1);
    expect(persistScalars.mock.calls[0][0]).toMatchObject({ transcript: null });
    expect(persistBudgetDeferral).not.toHaveBeenCalled();
  });

  it("a CACHED-transcript hit finalizes via the cache short-circuit — never defers, even under budget skip", async () => {
    vi.mocked(lookupCachedEnrichment).mockResolvedValue({
      transcript: "CACHED",
      hook: "hook",
      format: "Storytime",
      embedding: [0.9, 0.8],
      source: "TrendVideo",
    } as never);
    const { persist, persistScalars, persistBudgetDeferral } = persistSpies();

    const res = await enrichVideo(
      {
        id: "v3",
        caption: "c",
        mediaUrl: MEDIA,
        transcript: null,
        platform: "INSTAGRAM",
        platformVideoId: "pv3",
      },
      persist,
      { skipTranscription: true, budgetDeferred: true },
    );

    expect(res.enriched).toBe(true);
    expect(res.skippedReason).toBe("cached");
    expect(res.hasTranscript).toBe(true);
    expect(persistScalars).toHaveBeenCalledWith(
      expect.objectContaining({ transcript: "CACHED" }),
    );
    // Cache hit precedes the defer check → never deferred.
    expect(persistBudgetDeferral).not.toHaveBeenCalled();
  });

  it("a NON-budget skip (over-duration: skipTranscription true, budgetDeferred false) finalizes — never defers", async () => {
    const { persist, persistScalars, persistBudgetDeferral, persistEmbedding } =
      persistSpies();

    const res = await enrichVideo(
      { id: "v4", caption: "long-form caption", mediaUrl: MEDIA, transcript: null },
      persist,
      { skipTranscription: true, budgetDeferred: false },
    );

    // budgetDeferred false → this is an over-duration / no-key skip → finalize
    // (caption-only hook/format/embedding), exactly as before.
    expect(res.enriched).toBe(true);
    expect(persistScalars).toHaveBeenCalledTimes(1);
    expect(persistScalars.mock.calls[0][0]).toMatchObject({ transcript: null });
    expect(persistEmbedding).toHaveBeenCalledTimes(1); // caption-only embedding
    expect(persistBudgetDeferral).not.toHaveBeenCalled();
  });

  it("an ALREADY-transcribed row finalizes (uses existing transcript, embeds) — never defers", async () => {
    const { persist, persistScalars, persistBudgetDeferral } = persistSpies();

    const res = await enrichVideo(
      { id: "v5", caption: "c", mediaUrl: MEDIA, transcript: "prior transcript" },
      persist,
      { skipTranscription: true, budgetDeferred: true },
    );

    // Row already owns a transcript → nothing owed → finalize, do NOT defer.
    expect(res.enriched).toBe(true);
    expect(persistScalars).toHaveBeenCalledWith(
      expect.objectContaining({ transcript: "prior transcript" }),
    );
    expect(persistBudgetDeferral).not.toHaveBeenCalled();
  });

  it("a caller that did NOT wire persistBudgetDeferral (backfill / route) finalizes — never defers", async () => {
    // Backfill + the transcribe route pass no persistBudgetDeferral, so even a
    // budget skip must NOT strand them in a deferred limbo — they finalize.
    const persistScalars = vi.fn(async () => {});
    const persistEmbedding = vi.fn(async () => {});
    const persist: EnrichPersist = { persistScalars, persistEmbedding };

    const res = await enrichVideo(
      { id: "v6", caption: "c", mediaUrl: MEDIA, transcript: null },
      persist,
      { skipTranscription: true, budgetDeferred: true },
    );

    expect(res.enriched).toBe(true);
    expect(res.skippedReason).toBeUndefined();
    expect(persistScalars).toHaveBeenCalledTimes(1);
  });
});
