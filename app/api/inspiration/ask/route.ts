/**
 * GET  /api/inspiration/ask — paginated list of the caller's past Ask queries.
 * POST /api/inspiration/ask — LightReel-style RAG chat (async).
 *
 * GET: Returns the current user's TrendAskQuery rows newest-first, up to 50
 * per page. Supports cursor-based pagination via the `before` query param
 * (pass the `createdAt` ISO string of the last item you received). The
 * existing @@index([userId, createdAt]) makes this efficient.
 *
 * POST: The metered LLM call routinely runs for minutes (see
 * lib/inspiration/ask-budgets.ts — the worker's lock duration is 18 min), far
 * past any Vercel serverless execution budget, so the LLM step is async via
 * the Railway worker. This route:
 *   1. Embeds the question + retrieves the top-K most similar TrendVideos.
 *   1b. Scans the question text for pasted TikTok/Instagram/YouTube links
 *       (lib/inspiration/ask-links.ts#extractVideoUrls) — pure text scan, no
 *       fetch. The actual fetch + transcription happens on the worker (needs
 *       yt-dlp), never here.
 *   2. Creates a pending TrendAskQuery row.
 *   3. Enqueues an inspiration-ask job carrying the question + retrieved
 *      context + any detected video links.
 *   4. Returns the row id — the client polls GET /api/inspiration/ask/[id].
 *
 * Both routes are Max-gated. POST degrades gracefully:
 *  - 503 when INSPIRATION_ASK_DISABLED (owner kill switch — see
 *    lib/feature-flags.ts) — returned BEFORE any TrendAskQuery row is created
 *    or job enqueued, so disabled means fail-fast, not an orphaned "pending"
 *    row the client polls forever.
 *  - 503 when OPENAI_API_KEY is missing (no embeddings → no retrieval).
 *  - When retrieval finds nothing AND no video link was pasted, the job is
 *    STILL enqueued (2026-07-24 security-fix follow-up, verifier finding
 *    M1) — flagged `corpusEmpty: true` so the worker threads
 *    `ASK_EMPTY_CORPUS_NOTE` into the prompt and forces the generative
 *    (web-capable) tier, instead of returning a static "no data" refusal.
 *    Matches the owner's standing directive that the agent must think/use
 *    the web rather than refuse just because the internal index is empty.
 *    A pasted link alone (zero corpus hits) already enqueued the job before
 *    this fix too — the agent was never meant to be limited to the corpus.
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
// PRO-OR-ABOVE, not Max-only (2026-08). The research agent used to be the
// headline MAX-only feature; the owner has since directed that PRO and MAX
// carry the SAME feature access ("insp section, auto editing, auto posting, all
// the features"), and both tiers currently bill at the same legacy $49/mo. The
// client twin is components/inspiration/InspirationCreatorsPage.tsx, which
// gates the Ask console on `isPro` — the two moved in the same commit and must
// never diverge, or a PRO user gets a live button that 403s. FREE and LITE are
// still refused by PRO_TIER_PLANS.
import { requireSoftwareFeatureUser } from "@/lib/plan";
import {
  EFFECTIVE_PLAN_SELECT,
  isProTierFeatureEligible,
  type EffectivePlanUser,
} from "@/lib/plan-entitlement";
import {
  capAskContext,
  LIMITED_ASK_CITATION_CAP,
} from "@/lib/agent/ripple-agent-route";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { inspirationAskQueue } from "@/lib/queue";
import type { InspirationAskJobData } from "@/lib/queue";
import { retrieveAskContext } from "@/lib/inspiration/ask";
import {
  campaignNameTokens,
  matchAskCampaign,
  type AskCampaignScope,
} from "@/lib/inspiration/ask-intent";
import { extractVideoUrls } from "@/lib/inspiration/ask-links";
import { parseAskTimeWindow } from "@/lib/inspiration/ask-time";
import { MissingOpenAIKeyError } from "@/lib/inspiration/search";
import { INSPIRATION_ASK_DISABLED } from "@/lib/feature-flags";

const askSchema = z.object({
  question: z.string().trim().min(3, "Question is too short").max(1000),
  nicheId: z.string().trim().min(1).optional(),
  /**
   * Optional explicit campaign scope. The panel posts free text today, so the
   * usual path is name resolution from the question (see `resolveAskCampaign`);
   * this exists so a future chip/selector can pass the id directly. Always
   * re-verified against the caller's own campaigns before use — never trusted.
   */
  campaignId: z.string().trim().min(1).optional(),
  /**
   * The caller's `new Date().getTimezoneOffset()` (minutes), used to resolve
   * a time phrase in the question — "this week" — against the USER'S local
   * calendar rather than the server's UTC one (see
   * lib/inspiration/ask-time.ts).
   *
   * Same field, same convention and the same −840..840 real-world bound as
   * `POST /api/posts/ensure-daily` (lib/posts/ensure-daily-rows.ts), which
   * takes it for exactly the same reason: the stored instant is UTC and the
   * question is about local days. OPTIONAL so a client that predates it (or a
   * server-side caller) still works — it then resolves against UTC, which the
   * returned window records rather than hiding.
   */
  tzOffsetMinutes: z.number().int().min(-840).max(840).optional(),
});

/**
 * Resolve the campaign an Ask question is scoped to.
 *
 * Owner ruling 2026-07-29: *"It should know which campaign the creator is
 * attached to"* — a question like *"the most popular vids for Phrasly right
 * now"* must restrict retrieval to creators attached to the Phrasly campaign
 * (`PublicCreator.popularCampaignId`), not search the whole popular corpus.
 *
 * Visibility is scoped to `userId` + not archived, so this can never resolve
 * to, or echo the name of, a campaign the caller cannot already see. An
 * explicitly posted `campaignId` is filtered through the SAME query rather than
 * trusted. Failing to resolve is safe: retrieval stays popular-creator-gated,
 * just not campaign-narrowed.
 *
 * ─── Masters are deliberately INCLUDED ─────────────────────────────────────
 * Unlike `GET /api/campaigns` (which sets `isMaster: false` because a master is
 * not a row the creator manages in the list UI), this query keeps masters. A
 * read-only production probe on 2026-07-29 found ALL 15 creators attached to
 * "Phrasly" carrying `popularCampaignId` = the MASTER campaign
 * (`cmr5dy6bd0001ky04iz1u5wn2`), while the same owner separately has a
 * non-master row also named "Phrasly" with ZERO attachments. Copying the list
 * route's `isMaster: false` filter here would have resolved to that empty row
 * and made the agent report no Phrasly data at all — a worse failure than the
 * one being fixed. `matchAskCampaign` returns the whole same-named group (each
 * row's id plus its `masterCampaignId`) for the same reason.
 */
async function resolveAskCampaign(
  userId: string,
  question: string,
  requestedCampaignId?: string,
): Promise<AskCampaignScope | null> {
  const campaigns = await prisma.campaign.findMany({
    where: { userId, archivedAt: null },
    select: { id: true, name: true, masterCampaignId: true },
  });
  if (campaigns.length === 0) return null;
  if (requestedCampaignId) {
    const owned = campaigns.find((c) => c.id === requestedCampaignId);
    if (!owned) return null;
    const ids = new Set<string>([owned.id]);
    if (owned.masterCampaignId) ids.add(owned.masterCampaignId);
    return {
      name: owned.name,
      ids: Array.from(ids),
      nameTokens: campaignNameTokens(owned.name),
    };
  }
  return matchAskCampaign(question, campaigns);
}

const PAGE_SIZE = 50;

/**
 * GET /api/inspiration/ask
 *
 * Returns the current user's Ask history, newest-first, 50 per page.
 * Cursor-based pagination: pass `?before=<ISO createdAt>` to get the next
 * page. Only returns the caller's own rows (Pro-gated).
 */
export async function GET(req: NextRequest) {
  const { userId, error } = await requireSoftwareFeatureUser();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const before = searchParams.get("before");

  // `before` must be a well-formed date if present — an unparseable value
  // (e.g. `?before=garbage`) must NOT be silently ignored (that would widen
  // the page to the caller's full history) and must NOT reach Prisma as an
  // Invalid Date (that throws PrismaClientValidationError → an unhandled
  // 500). Reject it with a clear 400 instead.
  let beforeDate: Date | undefined;
  if (before !== null) {
    const beforeMs = Date.parse(before);
    if (!Number.isFinite(beforeMs)) {
      return NextResponse.json(
        { error: "Invalid `before` cursor" },
        { status: 400 },
      );
    }
    beforeDate = new Date(beforeMs);
  }

  const rows = await prisma.trendAskQuery.findMany({
    where: {
      userId: userId!,
      ...(beforeDate ? { createdAt: { lt: beforeDate } } : {}),
    },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      question: true,
      answer: true,
      status: true,
      createdAt: true,
    },
    take: PAGE_SIZE,
  });

  const nextCursor =
    rows.length === PAGE_SIZE
      ? rows[rows.length - 1]!.createdAt.toISOString()
      : null;

  return NextResponse.json({ items: rows, nextCursor });
}

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSoftwareFeatureUser();
  if (error) return error;

  // Owner kill switch (2026-07-11): fail fast BEFORE creating any
  // TrendAskQuery row or touching the rate limit, instead of leaving the
  // client polling a row that will never resolve.
  if (INSPIRATION_ASK_DISABLED) {
    return NextResponse.json(
      {
        error:
          "The Ask research assistant is temporarily unavailable. Please try again later.",
      },
      { status: 503 },
    );
  }

  // Per-user rate limit (scenarios P0-6). Each Ask is a metered OpenAI call on
  // the worker + pgvector retrieval here — the free 7-day Pro trial is NOT an
  // abuse boundary (trials are unlimited to create), so cap regardless of
  // plan. 10/hour is generous for genuine research use.
  //
  // ⚠️ These slots are why the client must never invite a retry on a
  // still-running ask: a retry is a NEW row and a NEW job (`jobId` below is
  // per-row, so nothing dedupes), i.e. a second full-price call AND a second
  // slot burned for an answer already paid for. See the poll deadline in
  // lib/inspiration/ask-budgets.ts.
  const rl = await checkRateLimit(`inspiration-ask:${userId}`, {
    maxRequests: 10,
    windowSec: 3600,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "You've reached the hourly limit for Ask. Please try again later." },
      { status: 429 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = askSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request" },
      { status: 400 },
    );
  }

  // ═══ LITE CAN LOOK. PRO/MAX CAN ACT. ═══════════════════════════════════════
  // Admission above is `requireSoftwareFeatureUser`, which admits LITE and is
  // NOT widened here — the owner's rule is that LITE keeps the inspiration
  // library and a LIMITED agent, not that it loses the agent. What LITE does
  // not get is DEPTH: a lower citation cap and no script/transcript retrieval.
  //
  // The predicate is `isProTierFeatureEligible` (lib/plan-entitlement.ts), the
  // same one `GET /api/user/plan` reports to the client as
  // `proFeaturesAvailable` — so the panel's greyed state and this route's
  // behaviour can never disagree. It also excludes a TRIAL-FUNDED account, on
  // purpose: `effectivePlan` resolves an active trial to MAX, and the trial's
  // entitlement is auto-posting / auto-warmup / auto-editing over five videos,
  // not the research agent (owner, 2026-08-14). A trial is refused at
  // admission anyway (requirePlanAccess denies trial-funded), so this is
  // belt-and-braces rather than the live path.
  const entitlement = await prisma.user.findUnique({
    where: { id: userId! },
    select: EFFECTIVE_PLAN_SELECT,
  });
  const fullAgent = entitlement
    ? isProTierFeatureEligible(entitlement as EffectivePlanUser)
    : false;

  try {
    // 1. Resolve campaign + niche scope, then retrieve grounding context.
    //    Retrieval is popular-creator-gated in SQL regardless; the campaign and
    //    niche narrow it further when the question names them.
    const campaign = await resolveAskCampaign(
      userId!,
      parsed.data.question,
      parsed.data.campaignId,
    );
    const niche = parsed.data.nicheId
      ? await prisma.niche.findUnique({
          where: { id: parsed.data.nicheId },
          select: { name: true },
        })
      : null;
    // 1a. Resolve the TIME window the question asked about, against the
    //     CALLER'S local calendar (2026-08 owner report: *"if I ask for
    //     formats this week ... it shouldnt be referencing things weeks ago or
    //     months ago"*). Pure text + arithmetic, no I/O. A question with no
    //     time phrase resolves to `stated: false` and retrieval is left exactly
    //     as it was — narrowing an untimed question would be the same bug
    //     mirrored.
    const timeWindow = parseAskTimeWindow(parsed.data.question, {
      now: new Date(),
      tzOffsetMinutes: parsed.data.tzOffsetMinutes,
    });
    const retrieved = await retrieveAskContext(parsed.data.question, {
      nicheId: parsed.data.nicheId,
      campaignIds: campaign?.ids,
      campaignName: campaign?.name ?? null,
      nicheName: niche?.name ?? null,
      timeWindow: timeWindow.window,
      // A token that resolved to a campaign is a SCOPE, not a keyword — it
      // must never re-enter retrieval as an ILIKE predicate. Leaving
      // "phrasly" in is what zeroed the format retrieval and produced the
      // Phrasly.AI web answer (2026-07-31 owner report).
      consumedTokens: campaign?.nameTokens,
    });

    // LOWER RESULT CAP for a LIMITED (paying LITE) account — a genuine prefix
    // of the same ranked set, so the [n] markers still resolve. See
    // `capAskContext`.
    const context = fullAgent
      ? retrieved
      : capAskContext(retrieved, LIMITED_ASK_CITATION_CAP);

    // 1b. Detect pasted video links — pure text scan, no I/O, safe on
    //     Vercel. Actual fetch + transcription happens on the worker (needs
    //     yt-dlp — see lib/inspiration/ask-links.ts). A question can be
    //     answerable from a pasted link ALONE, with zero corpus hits, so
    //     this feeds the `corpusEmpty` flag below too.
    //
    // ⚠️ NO SCRIPT/TRANSCRIPT RETRIEVAL BELOW THE FULL AGENT. Pasting a link is
    // the ONLY way a transcript enters this product's answers — corpus video
    // blocks carry `hook` and `caption`, never a transcript (see
    // `formatVideoBlock`). So "LITE gets no script retrieval" is exactly this:
    // the links are dropped before the job is enqueued, and the worker's
    // yt-dlp fetch + ASR spend never happens for a LITE ask. Dropped rather
    // than refused so the question is still ANSWERED, from the corpus.
    const detected = extractVideoUrls(parsed.data.question);
    const videoUrls = fullAgent ? detected.urls : [];
    const excess = fullAgent ? detected.excess : [];

    // 2. No corpus hits AND no video links — the job is STILL enqueued
    //    (2026-07-24 security-fix follow-up, verifier finding M1: a static
    //    refusal here contradicted the owner's standing directive that the
    //    agent must think/use the web instead of refusing). `corpusEmpty`
    //    tells the worker to thread ASK_EMPTY_CORPUS_NOTE into the prompt and
    //    force the generative (web-capable) tier via
    //    classifyAskModelTier's `emptyCorpus` option.
    const corpusEmpty =
      context.videoBlocks.length === 0 && videoUrls.length === 0;

    // 3. Create the pending row, then enqueue the worker job. Citations are
    //    captured on the row NOW — the pgvector retrieval context is
    //    ephemeral and never re-derivable later, so this is the only chance
    //    to persist what the answer will cite. The worker's later update
    //    touches only {answer, status} and never this column.
    const row = await prisma.trendAskQuery.create({
      data: {
        userId: userId!,
        question: parsed.data.question,
        status: "pending",
        // AskCitation[] is valid JSON, but its discriminated-union member
        // fields (e.g. `hook: string | null`) aren't InputJsonValue by
        // Prisma's stricter typing — cast, matching the pattern in
        // lib/posts/reference-video.ts. The data is DB-bound JSON, read back
        // verbatim (through sanitizeAskCitations), never re-typed.
        citations: context.citations as unknown as Prisma.InputJsonValue,
      },
    });

    await inspirationAskQueue.add(
      "answer",
      {
        askQueryId: row.id,
        question: parsed.data.question,
        context,
        videoUrls: videoUrls.length > 0 ? videoUrls : undefined,
        excessVideoLinkCount: excess.length > 0 ? excess.length : undefined,
        corpusEmpty: corpusEmpty || undefined,
      } satisfies InspirationAskJobData,
      { jobId: `ask-${row.id}` },
    );

    // Return the citations alongside the id — the worker's answer cites these
    // by [n]. The client renders them in the Sources rail immediately, while
    // it polls for the answer text (AskPanel's `pendingCitations`). It really
    // does now: this comment described that behavior for a while before the
    // panel actually implemented it, holding the citations in memory until
    // the poll resolved.
    return NextResponse.json({
      id: row.id,
      status: row.status,
      citations: context.citations,
    });
  } catch (err) {
    if (err instanceof MissingOpenAIKeyError) {
      return NextResponse.json(
        { error: "The Ask assistant is not available: the server is missing an OpenAI key." },
        { status: 503 },
      );
    }
    console.error("[inspiration/ask] Failed:", err);
    return NextResponse.json(
      { error: "The Ask assistant failed to start. Please try again." },
      { status: 500 },
    );
  }
}
