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
 * lib/inspiration/ask-budgets.ts — the worker's lock duration is 30 min since
 * the `propose_planner_rows` tool loop made an ask cost up to two calls), far
 * past any Vercel serverless execution budget, so the LLM step is async via
 * the Railway worker. This route:
 *   1. Scans the question text for pasted TikTok/Instagram/YouTube links
 *      (lib/inspiration/ask-links.ts#extractVideoUrls) — pure text scan, no
 *      fetch. The actual fetch + transcription happens on the worker (needs
 *      yt-dlp), never here.
 *   1b. Embeds the question + retrieves the top-K most similar TrendVideos —
 *       UNLESS the ask is LINK-ONLY (a pasted link plus a question about that
 *       video and nothing else, e.g. "give me the transcript of this"). Then
 *       retrieval is skipped outright: see lib/agent/ripple-agent-route.ts's
 *       `referencesSpecificVideos`. The citations column is left empty here and written
 *       by the worker once the pasted links resolve.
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
// ⚠️ RESEARCH-AGENT GATE, NOT THE SOFTWARE GATE (owner, 2026-08-31:
// *"Allow the new pro plan to have the inspiration page but don't allow them to
// have the ripple agent"*). This route WAS on the SOFTWARE guard,
// which admits LITE and PRO; the whole Ask surface now needs
// `requireResearchAgentUser()` (MAX / ADMIN / active trial). LITE and PRO keep
// every other /api/inspiration/* route — the library is not gated by this.
// ⛔ Still NOT the tombstoned Max-tier guard in lib/plan.ts, which keeps its
// zero non-test callers: a new rule gets its own named set and guard. Pinned by
// lib/__tests__/plan-pro-max-feature-parity.test.ts, which fails on the name.
import { requireResearchAgentUser } from "@/lib/plan";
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
import { retrieveAskContext, type AskRetrievalContext } from "@/lib/inspiration/ask";
import {
  campaignNameTokens,
  extractAskCreatorHandles,
  extractAskPlatform,
  extractAskQuantity,
  matchAskCampaign,
  matchAskNiche,
  type AskCampaignScope,
  type AskNicheScope,
} from "@/lib/inspiration/ask-intent";
import { extractVideoUrls } from "@/lib/inspiration/ask-links";
import { parseAskTimeWindow } from "@/lib/inspiration/ask-time";
import { findScripts, type AskScript } from "@/lib/inspiration/ask-scripts";
import { MissingOpenAIKeyError } from "@/lib/inspiration/search";
import { INSPIRATION_ASK_DISABLED } from "@/lib/feature-flags";

/**
 * The context a LINK-ONLY ask carries: no retrieval, and the deal the question
 * named. Its own named builder rather than an inline literal so the two array
 * fields stay the SAME array, exactly as `retrieveAskContext` builds them
 * (`contextBlocks` is documented as an alias of `videoBlocks`, not a copy).
 *
 * It takes the campaign name because a pasted link changes what is RETRIEVED,
 * never which deal the creator asked for — see the field's own note below.
 */
function emptyAskContext(campaignName: string | null): AskRetrievalContext {
  const blocks: string[] = [];
  return {
    citations: [],
    videoBlocks: blocks,
    contextBlocks: blocks,
    // Not "retrieval padded its results" — retrieval never ran. False is the
    // honest value: the worker reads this to decide whether the corpus really
    // answered, and a link-only ask has no corpus claim to weaken.
    widened: false,
    /**
     * ⛳ THE DEAL SURVIVES A PASTED LINK. Retrieval is what this branch skips;
     * the deal the creator named is not part of retrieval and never was. This
     * used to be a frozen constant with no `campaignName` at all, so *"add
     * these to Phrasly"* with a link in it reached the worker's propose tool
     * with `ctx.campaignName === undefined` — and #1449's fallback, which is
     * the whole defence against a model that writes its own wording, had
     * nothing to fall back TO. The rows landed with no deal under an answer
     * that had just named one, which is the exact symptom #1442 and #1449 were
     * each filed for on the retrieval branch.
     */
    campaignName,
  };
}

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

/**
 * Resolve the NICHE an Ask question is scoped to.
 *
 * Owner report 2026-08-16: *"Find the top 10 viral videos in Ai tool from this
 * week"* came back with a college video, a coding video, a gym video and a
 * study video. `nicheId` was read ONLY from `parsed.data.nicheId` — the
 * dropdown — and nothing parsed the niche out of the typed words, so the
 * search ran with no niche at all.
 *
 * Same shape as {@link resolveAskCampaign} deliberately, including
 * re-verifying an explicitly posted id against the table rather than trusting
 * it: an id that names no row must not become a filter (or a scope-note claim)
 * of its own.
 *
 * ⚠️ AN EXPLICIT `nicheId` WINS. A dropdown choice is a statement of intent;
 * a match against prose is a guess, and a guess must never override the
 * statement. Only when the client sent nothing do the typed words decide.
 *
 * `Niche` is a small global table (17 rows in production), so reading all of
 * it is cheaper than the round trip that would narrow it.
 */
async function resolveAskNiche(
  question: string,
  requestedNicheId?: string,
): Promise<AskNicheScope | null> {
  const niches = await prisma.niche.findMany({ select: { id: true, name: true } });
  if (requestedNicheId) {
    const row = niches.find((n) => n.id === requestedNicheId);
    return row
      ? { id: row.id, name: row.name, nameTokens: campaignNameTokens(row.name) }
      : null;
  }
  return matchAskNiche(question, niches);
}

/**
 * One retrieved script as a prompt block.
 *
 * ⚠️ SCRIPT BLOCKS ARE NOT CITATIONS, AND MUST NOT BE NUMBERED LIKE THEM.
 * `AskRetrievalContext.citations[i]` and `.videoBlocks[i]` are stitched
 * together in one pass with a single 1-based numbering (see `capAskContext`'s
 * doc), and the agent's `[n]` markers — and the `propose_planner_rows` tool's
 * `refs` — resolve against exactly that numbering. Appending script blocks to
 * `videoBlocks` would shift it, so these ride in their own prompt section with
 * NO `[n]` marker at all. A script is evidence to quote, not a row to cite or
 * to plan.
 *
 * `postUrl` is included so the answer can still link the source; the truncation
 * marker is added HERE rather than in `excerptScript`, which returns data and
 * deliberately no prose (see ./ask-scripts.ts).
 */
function formatAskScriptBlock(s: AskScript): string {
  const lines = [
    `@${s.creatorHandle} (${s.platform}) — ${s.viewCount.toLocaleString()} views`,
    `  url: ${s.postUrl}`,
  ];
  if (s.hook) lines.push(`  hook: ${s.hook}`);
  if (s.format) lines.push(`  format: ${s.format}`);
  lines.push(
    `  script: ${s.transcript ?? "(none)"}${s.transcriptTruncated ? " […truncated]" : ""}`,
  );
  return lines.join("\n");
}

/**
 * The script section threaded into the prompt for a script-shaped ask.
 *
 * Returns null when there is nothing to say, so an ask that retrieved no
 * scripts produces a byte-identical prompt to one that never asked for them.
 * A SHORTFALL is stated out loud rather than hidden — `findScripts` reports
 * `requestedLimit`/`appliedLimit` precisely so the answer does not claim to
 * have read 50 scripts when 25 is the cap and 9 had transcripts.
 */
function buildAskScriptNote(
  outcome: { items: AskScript[]; requestedLimit: number; appliedLimit: number },
): string | null {
  if (outcome.items.length === 0) return null;
  const notes: string[] = [];
  if (outcome.appliedLimit < outcome.requestedLimit) {
    notes.push(
      `the question asked for ${outcome.requestedLimit} but the cap is ${outcome.appliedLimit}`,
    );
  }
  if (outcome.items.length < outcome.appliedLimit) {
    notes.push(
      `only ${outcome.items.length} of the ${outcome.appliedLimit} requested had a usable transcript`,
    );
  }
  const caveat = notes.length > 0 ? ` (${notes.join("; ")} — say so)` : "";
  return (
    `Scripts retrieved for this question${caveat}. These are the real spoken ` +
    `words from our corpus — quote them rather than paraphrasing, and do NOT ` +
    `give them [n] citation numbers (they are not in the numbered list above):` +
    `\n\n${outcome.items.map(formatAskScriptBlock).join("\n\n")}`
  );
}

/**
 * INTEGRATION SEAM (2026-08-16) — branch-local widening of the job payload's
 * retrieval context, the same shape and for the same reason as the worker's
 * own `AskContextWithWidenFlag`: `lib/queue.ts` and `lib/inspiration/ask.ts`
 * belong to another unit, so this route declares the two fields it adds
 * locally instead of editing them. Both OPTIONAL, so a job enqueued before
 * this shipped still type-checks and reads as the pre-change behaviour
 * ("no scripts, cannot propose").
 */
type AskContextWithAgentGrants = AskRetrievalContext & {
  /** Script prompt section, PRO/MAX only. See {@link buildAskScriptNote}. */
  scriptNote?: string;
};

const PAGE_SIZE = 50;

/**
 * GET /api/inspiration/ask
 *
 * Returns the current user's Ask history, newest-first, 50 per page.
 * Cursor-based pagination: pass `?before=<ISO createdAt>` to get the next
 * page. Only returns the caller's own rows (Pro-gated).
 */
export async function GET(req: NextRequest) {
  const { userId, error } = await requireResearchAgentUser();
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
  const { userId, error } = await requireResearchAgentUser();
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

  // ═══ DEPTH SPLIT — NOW ALWAYS TRUE ON THE LIVE PATH (2026-08-31) ══════════
  // This used to read "LITE can look, PRO/MAX can act": admission was
  // `requireSoftwareFeatureUser`, LITE was admitted, and this predicate capped
  // its citations (`LIMITED_ASK_CITATION_CAP`) and withheld transcription,
  // script retrieval and proposals. Admission is now
  // `requireResearchAgentUser` (MAX / ADMIN / trial), so everyone who reaches
  // this line is PRO-tier-or-better and `fullAgent` is true.
  //
  // It is KEPT rather than hard-coded because it is the belt to the guard's
  // braces: if the admission set is ever widened again, the depth split still
  // answers from the same predicate the client reads, instead of silently
  // handing a newly-admitted tier the full agent.
  const entitlement = await prisma.user.findUnique({
    where: { id: userId! },
    select: EFFECTIVE_PLAN_SELECT,
  });
  const fullAgent = entitlement
    ? isProTierFeatureEligible(entitlement as EffectivePlanUser)
    : false;

  try {
    // 1. Detect pasted video links FIRST — pure text scan, no I/O, safe on
    //    Vercel. Actual fetch + transcription happens on the worker (needs
    //    yt-dlp — see lib/inspiration/ask-links.ts). A question can be
    //    answerable from a pasted link ALONE, with zero corpus hits, so this
    //    feeds the `corpusEmpty` flag below too.
    //
    //    It runs before retrieval, rather than after it as it used to, because
    //    step 1b now needs the answer to decide whether retrieval runs at all.
    //
    // ⚠️ NO PASTED-LINK TRANSCRIPTION BELOW THE FULL AGENT. Pasting a link is
    // the ONLY way a transcript enters an answer — corpus video blocks carry
    // `hook` and `caption`, never a transcript. So "LITE gets no script
    // retrieval" is exactly this: the links are DROPPED before the job is
    // enqueued (so the worker's yt-dlp fetch + ASR spend never happens), and
    // the question is still answered, from the corpus.
    const detected = extractVideoUrls(parsed.data.question);
    const videoUrls = fullAgent ? detected.urls : [];
    const excess = fullAgent ? detected.excess : [];

    // 1b. REFERENCED-VIDEO SCOPE: the question references specific videos, so
    //     those videos are the ONLY sources. Skip retrieval entirely — no
    //     embedding, no pgvector query, no citations. The DEAL is still
    //     resolved (step 1c) — a pasted link changes what is retrieved, not
    //     which deal the creator named.
    //     The worker fills the Sources strip with the referenced videos once
    //     it has resolved them.
    //
    //     ⚠️ THE PREDICATE IS THE PRESENCE OF A REFERENCE, AND NOTHING ELSE.
    //     The 2026-08-20 fix gated this on an allowlist of read-the-clip verbs
    //     ("transcript", "summarise", "break this down") and let any
    //     comparative/freshness word veto it, on the theory that withholding
    //     the corpus from a question that wanted comparison was the worse bug.
    //     The owner reported the SAME defect again on 2026-08-23 — *"if I
    //     refernce one or a few videos only those videos should load, it
    //     shouldnt use and show other videos as sources"* — so the default is
    //     now the other way round. Do not reintroduce a phrasing allowlist
    //     here: every phrasing it fails to anticipate brings back the strip of
    //     eight strangers. See lib/agent/ripple-agent-route.ts.
    //
    //     `videoUrls` is the authoritative server-side parse
    //     (`extractVideoUrls` → `parseVideoUrl`), so the scope decision and
    //     the set of videos it scopes to can never disagree.
    const linkOnly = videoUrls.length > 0;

    // 1c. Resolve campaign + niche scope, then retrieve grounding context.
    //     Retrieval is popular-creator-gated in SQL regardless; the campaign
    //     and niche narrow it further when the question names them.
    //
    //     ⛳ THE CAMPAIGN IS RESOLVED ON BOTH BRANCHES, AND THAT IS THE POINT.
    //     It is hoisted out of the retrieval branch because it answers a
    //     different question — "which deal did the creator name?" — from the
    //     one the link-only branch is skipping ("what should we retrieve?").
    //     Its `ids` still only ever reach `retrieveAskContext`, so a link-only
    //     ask retrieves exactly as little as it did before.
    const campaign = await resolveAskCampaign(
      userId!,
      parsed.data.question,
      parsed.data.campaignId,
    );

    // The niche comes from the DROPDOWN **or** the typed words — see
    // `resolveAskNiche`, including why an explicitly posted id is re-verified
    // against the table rather than trusted. Everything downstream reads
    // `niche?.id`, never `parsed.data.nicheId`, so the two cannot drift.
    const niche = await resolveAskNiche(
      parsed.data.question,
      parsed.data.nicheId,
    );

    // 1d. The TIME window the question asked about, against the CALLER'S local
    //     calendar (owner report: *"if I ask for formats this week ... it
    //     shouldnt be referencing things weeks ago"*). Pure text + arithmetic,
    //     no I/O. An untimed question resolves to no window and retrieval is
    //     left exactly as it was.
    const timeWindow = parseAskTimeWindow(parsed.data.question, {
      now: new Date(),
      tzOffsetMinutes: parsed.data.tzOffsetMinutes,
    });

    const retrieved = linkOnly
      ? emptyAskContext(campaign?.name ?? null)
      : await retrieveAskContext(parsed.data.question, {
          nicheId: niche?.id,
          campaignIds: campaign?.ids,
          campaignName: campaign?.name ?? null,
          nicheName: niche?.name ?? null,
          timeWindow: timeWindow.window,
          // A token that resolved to a campaign is a SCOPE, not a keyword — it
          // must never re-enter retrieval as an ILIKE predicate. Leaving
          // "phrasly" in is what zeroed the format retrieval and produced the
          // Phrasly.AI web answer (2026-07-31 owner report). A niche name
          // resolved from the prose is consumed for the SAME reason: "tool"
          // must not come back as a mandatory caption predicate inside the
          // Ai-tool niche.
          consumedTokens: [
            ...(campaign?.nameTokens ?? []),
            ...(niche?.nameTokens ?? []),
          ],
        });

    // LOWER RESULT CAP for a LIMITED (paying LITE) account — a genuine prefix
    // of the same ranked set, so the [n] markers still resolve. See
    // `capAskContext`.
    const capped = fullAgent
      ? retrieved
      : capAskContext(retrieved, LIMITED_ASK_CITATION_CAP);

    // 1e. SCRIPTS — the one door corpus transcript text comes through
    //     (lib/inspiration/ask-scripts.ts). ⛔ PRO/MAX ONLY, on `fullAgent`,
    //     the SAME boolean the pasted-link drop above uses — a second
    //     entitlement check here is a second thing that can disagree with
    //     `GET /api/user/plan`'s `proFeaturesAvailable`.
    //
    //     Only for a SCRIPT-SHAPED ask (`intent.aspect`), and never on the
    //     link-only path, which has its own sources. Retrieval is
    //     DETERMINISTIC and happens HERE: the model chooses what to propose,
    //     never what to fetch, which is what caps the worker's tool loop at one
    //     extra round trip.
    const wantsScripts =
      !linkOnly && fullAgent && retrieved.intent?.aspect === "script";
    const scriptOutcome = wantsScripts
      ? await findScripts({
          nicheId: niche?.id,
          platform: extractAskPlatform(parsed.data.question),
          creatorHandles: extractAskCreatorHandles(parsed.data.question),
          limit: extractAskQuantity(parsed.data.question),
          // The SAME window the corpus retrieval above was filtered to — a
          // second time parser is exactly the drift ask-time.ts exists to
          // prevent. Half-open [start, end), matching `findScripts`.
          postedAfter: timeWindow.window?.start,
          postedBefore: timeWindow.window?.end,
        })
      : null;

    const context: AskContextWithAgentGrants = {
      ...capped,
      ...(scriptOutcome
        ? { scriptNote: buildAskScriptNote(scriptOutcome) ?? undefined }
        : {}),
    };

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
    //    touches only {answer, status} and never this column — with one
    //    exception, the LINK-ONLY path, where there was no retrieval to
    //    persist and the citations are the pasted videos the worker resolves.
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
        linkOnly: linkOnly || undefined,
        // ⛔ PRO/MAX ONLY. A proposal WRITES PLANNER ROWS, and "LITE can look,
        // PRO/MAX can act" is the line. Carried onto the queue so the worker
        // grants the `propose_planner_rows` tool from the SAME predicate
        // (`isProTierFeatureEligible`) instead of re-deciding entitlement — and
        // so a LITE ask never pays for the second round trip either. It is
        // NOT the admission gate: admission is `requireSoftwareFeatureUser`,
        // which admits LITE on purpose. See `canPropose` on
        // InspirationAskJobData.
        canPropose: fullAgent,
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
