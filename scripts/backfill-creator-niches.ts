/**
 * One-shot niche backfill for popular creators that have none.
 *
 * THE GAP (owner follow-up on #1090, 2026-07-26): the manual-promote +
 * auto-reconcile pass took the popular-creator count from 43 to 164, but
 * niche assignment has ALWAYS been admin-manual (`setCreatorPopular` in
 * lib/inspiration/popular-creators.ts) or campaign-derived — auto-promotion
 * (lib/popular-creator-sync.ts / lib/inspiration/auto-popularity-reconcile.ts,
 * both #1090) never sets `popularNicheId` either. Of the 121 newly-promoted
 * creators, 69 have no niche — they only surface under the public
 * Inspiration page's "All" filter and are invisible behind every niche
 * filter chip.
 *
 * THE FIX: classify each niche-less popular creator from data we ALREADY
 * hold — captions, hooks, and transcripts off their own `PublicCreatorVideo`
 * rows (see lib/inspiration/enrich.ts — every popular creator's videos are
 * enriched with these fields already; no new scrape, no new paid API call
 * beyond the classification itself) — against the admin's existing `Niche`
 * taxonomy (lib/inspiration/niches.ts).
 *
 * WHY AN LLM CALL HERE, WHEN lib/inspiration/classify.ts DELIBERATELY HAS
 * NONE: that module's docstring is explicit about why format classification
 * is a pure heuristic — it runs on EVERY ingested video, "far too
 * high-volume to spend a Claude subscription quota on". This script runs
 * ONCE, on the (currently 69, bounded to the popular-creator corpus,
 * never per-video) creators missing a niche — a completely different cost
 * profile. Reuses the plain-`fetch` OpenAI chat-completions pattern already
 * established in lib/inspiration/format-discovery.ts's
 * `judgeStructuralDuplicateViaLLM` / lib/ultra/generate-script.ts's
 * `generatePersonalizedScript` (JSON-mode response, metered via
 * lib/usage/meter.ts under a `system:*` attribution key) rather than
 * inventing a new call shape.
 *
 * SAFETY: `--dry-run` (the only mode this script has actually been run in —
 * see the unit tests for coverage instead) prints every proposed
 * classification without writing anything. Without `--dry-run` it applies
 * ONLY `popularNicheId` on rows the model returned a confident id for —
 * never `isPopular`, `popularRank`, or `popularCampaignId` (those are
 * untouched, exactly like `setCreatorPopular`'s niche-only manual-pick path).
 * A creator the model can't confidently place is left null, not guessed —
 * silence beats a wrong niche.
 *
 * Run with:
 *   npx dotenv -e .env.local -- npx tsx scripts/backfill-creator-niches.ts --dry-run
 *   npx dotenv -e .env.local -- npx tsx scripts/backfill-creator-niches.ts
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import { meterUsage } from "@/lib/usage/meter";
import { systemAttributionKey } from "@/lib/usage/attribution";

const TAG = "[backfill-creator-niches]";

const LLM_MODEL = "gpt-4o-mini";
const LLM_BASE = "https://api.openai.com/v1";

/** Per-creator cap on videos pulled for text signal — highest-viewed first (most representative). */
export const MAX_VIDEOS_PER_CREATOR = 8;
/** Per-field character cap so one caption/transcript can't crowd out the rest of the prompt. */
const MAX_FIELD_CHARS = 400;

export interface NicheOption {
  id: string;
  name: string;
  description: string | null;
}

export interface CreatorForClassification {
  id: string;
  platform: string;
  username: string;
  displayName: string | null;
}

export interface VideoTextSignal {
  caption: string | null;
  hook: string | null;
  transcript: string | null;
}

// ─── Pure helpers (unit-tested in isolation — no I/O below this line) ──────

/**
 * Build the text blob a creator gets classified from: caption/hook/transcript
 * across up to {@link MAX_VIDEOS_PER_CREATOR} of their own videos, each field
 * truncated so a single long transcript can't starve the others out of the
 * prompt. Returns `null` when the creator has genuinely no text signal at
 * all (e.g. every video un-enriched) — the caller skips classification
 * rather than asking the model to guess from nothing.
 */
export function buildCreatorTextSignal(videos: VideoTextSignal[]): string | null {
  const lines: string[] = [];
  for (const v of videos.slice(0, MAX_VIDEOS_PER_CREATOR)) {
    const parts: string[] = [];
    if (v.hook) parts.push(`Hook: ${v.hook.slice(0, MAX_FIELD_CHARS)}`);
    if (v.caption) parts.push(`Caption: ${v.caption.slice(0, MAX_FIELD_CHARS)}`);
    if (v.transcript) {
      parts.push(`Transcript: ${v.transcript.slice(0, MAX_FIELD_CHARS)}`);
    }
    if (parts.length > 0) lines.push(parts.join(" | "));
  }
  if (lines.length === 0) return null;
  return lines.join("\n");
}

/** Build the classification prompt for one creator. Pure — no I/O. */
export function buildClassifyPrompt(
  creator: CreatorForClassification,
  textSignal: string,
  niches: NicheOption[],
): string {
  const nicheBlock = niches
    .map((n) => `- id: ${n.id}\n  name: ${n.name}${n.description ? `\n  description: ${n.description}` : ""}`)
    .join("\n");

  return `You are classifying a short-form video creator into ONE niche from a fixed list, based on samples of their own video content.

Creator: @${creator.username} (${creator.platform})${creator.displayName ? ` — "${creator.displayName}"` : ""}

Content samples from this creator's own videos:
${textSignal}

Available niches:
${nicheBlock}

Pick the SINGLE best-fitting niche id for this creator. If none of the niches plausibly fit (the content is off-topic, empty, or ambiguous across unrelated niches), return null rather than guessing.

Reply JSON { "nicheId": <one of the ids above> | null, "reason": <short string> }.
Return ONLY the JSON.`;
}

/**
 * Parse + validate the model's JSON response. Returns the chosen niche id
 * only when it is a non-null string present in `validNicheIds` — any other
 * shape (malformed JSON, missing field, an id the model hallucinated that
 * isn't in the list we sent it) is treated as "no confident answer", never
 * thrown.
 */
export function parseClassifyResponse(
  content: string | null | undefined,
  validNicheIds: ReadonlySet<string>,
): { nicheId: string | null; reason: string | null } {
  if (!content) return { nicheId: null, reason: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return { nicheId: null, reason: null };
  }
  if (typeof parsed !== "object" || parsed === null) {
    return { nicheId: null, reason: null };
  }
  const obj = parsed as Record<string, unknown>;
  const reason = typeof obj.reason === "string" ? obj.reason : null;
  const nicheId = obj.nicheId;
  if (typeof nicheId !== "string" || !validNicheIds.has(nicheId)) {
    return { nicheId: null, reason };
  }
  return { nicheId, reason };
}

export interface ClassifyResult {
  creatorId: string;
  username: string;
  nicheId: string | null;
  nicheName: string | null;
  reason: string | null;
}

// ─── I/O ────────────────────────────────────────────────────────────────────

/**
 * Classify one creator via an OpenAI chat completion. Returns `{ nicheId:
 * null, reason: null }` on ANY failure (no key, HTTP error, bad JSON,
 * timeout) — classification is best-effort; a creator we can't classify
 * simply stays niche-less for a future run, same as today.
 */
async function classifyCreatorNiche(
  creator: CreatorForClassification,
  textSignal: string,
  niches: NicheOption[],
): Promise<{ nicheId: string | null; reason: string | null }> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) return { nicheId: null, reason: null };

  const prompt = buildClassifyPrompt(creator, textSignal, niches);
  const validNicheIds = new Set(niches.map((n) => n.id));

  try {
    // Captured BEFORE the provider call (cost-dashboard meter.ts contract).
    const occurredAt = new Date();
    const res = await fetch(`${LLM_BASE}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: LLM_MODEL,
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [{ role: "user", content: prompt }],
      }),
      signal: AbortSignal.timeout(30_000),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      console.warn(
        `${TAG} classify HTTP ${res.status} for @${creator.username}: ${detail.slice(0, 200)}`,
      );
      return { nicheId: null, reason: null };
    }

    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };

    const attributionKey = systemAttributionKey("creator-niche-backfill");
    const promptTokens = json.usage?.prompt_tokens;
    const completionTokens = json.usage?.completion_tokens;
    await meterUsage({
      attributionKey,
      occurredAt,
      provider: "openai",
      operation: "chat",
      model: LLM_MODEL,
      unit: "input_token",
      quantity: promptTokens ?? Math.ceil(prompt.length / 4),
      estimatedQty: promptTokens === undefined,
    });
    if (completionTokens !== undefined) {
      await meterUsage({
        attributionKey,
        occurredAt,
        provider: "openai",
        operation: "chat",
        model: LLM_MODEL,
        unit: "output_token",
        quantity: completionTokens,
        estimatedQty: false,
      });
    }

    const content = json.choices?.[0]?.message?.content;
    return parseClassifyResponse(content, validNicheIds);
  } catch (err) {
    console.warn(
      `${TAG} classify threw for @${creator.username}:`,
      err instanceof Error ? err.message : String(err),
    );
    return { nicheId: null, reason: null };
  }
}

/**
 * Compute proposed classifications for every popular-but-niche-less creator,
 * WITHOUT writing anything — shared by `--dry-run` and the real run so the
 * two modes can never drift apart on what counts as "confidently
 * classified".
 */
async function computeProposals(): Promise<ClassifyResult[]> {
  const [creators, niches] = await Promise.all([
    prisma.publicCreator.findMany({
      where: { isPopular: true, popularNicheId: null },
      select: { id: true, platform: true, username: true, displayName: true },
    }),
    prisma.niche.findMany({ select: { id: true, name: true, description: true } }),
  ]);

  if (creators.length === 0) {
    console.log(`${TAG} No popular creators are missing a niche. Nothing to do.`);
    return [];
  }
  if (niches.length === 0) {
    console.log(`${TAG} No niches exist yet — nothing to classify against.`);
    return [];
  }

  const nicheById = new Map(niches.map((n) => [n.id, n]));
  const results: ClassifyResult[] = [];

  for (const creator of creators) {
    const videos = await prisma.publicCreatorVideo.findMany({
      where: { creatorId: creator.id, thumbnailDeadAt: null },
      orderBy: { viewCount: "desc" },
      take: MAX_VIDEOS_PER_CREATOR,
      select: { caption: true, hook: true, transcript: true },
    });

    const textSignal = buildCreatorTextSignal(videos);
    if (!textSignal) {
      results.push({
        creatorId: creator.id,
        username: creator.username,
        nicheId: null,
        nicheName: null,
        reason: "no text signal (no enriched videos)",
      });
      continue;
    }

    const { nicheId, reason } = await classifyCreatorNiche(
      creator,
      textSignal,
      niches,
    );
    results.push({
      creatorId: creator.id,
      username: creator.username,
      nicheId,
      nicheName: nicheId ? (nicheById.get(nicheId)?.name ?? null) : null,
      reason,
    });
  }

  return results;
}

async function dryRun(): Promise<void> {
  const results = await computeProposals();
  const classified = results.filter((r) => r.nicheId);
  const unclassified = results.filter((r) => !r.nicheId);

  console.log(`${TAG} DRY RUN — nothing written.`);
  console.log(
    `${TAG} scanned=${results.length} would_classify=${classified.length} left_niche_less=${unclassified.length}`,
  );
  for (const r of classified) {
    console.log(`${TAG}   @${r.username} → ${r.nicheName} (${r.nicheId})${r.reason ? ` — ${r.reason}` : ""}`);
  }
  for (const r of unclassified) {
    console.log(`${TAG}   @${r.username} → (no confident niche)${r.reason ? ` — ${r.reason}` : ""}`);
  }
}

async function main(): Promise<void> {
  if (process.argv.includes("--dry-run")) {
    await dryRun();
    return;
  }

  const results = await computeProposals();
  const classified = results.filter((r) => r.nicheId);

  for (const r of classified) {
    await prisma.publicCreator.update({
      where: { id: r.creatorId },
      data: { popularNicheId: r.nicheId },
    });
  }

  console.log(
    `${TAG} scanned=${results.length} classified=${classified.length} left_niche_less=${results.length - classified.length}`,
  );
}

main()
  .catch((err) => {
    console.error(`${TAG} FAILED:`, err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
