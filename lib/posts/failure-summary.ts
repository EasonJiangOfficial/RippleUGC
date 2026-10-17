/**
 * THE one place that turns a raw provider failure into a sentence a creator
 * can actually read.
 *
 * ═══ THE BUG THIS FIXES ════════════════════════════════════════════════════
 * A PostLog row is written by the publish paths with the FULL provider error
 * appended, and the post-detail Activity Log rendered that string verbatim.
 * A real creator's row read:
 *
 *   Retry failed for target cmti8tzfq0003jv04jyj88ozn: POST_FOR_ME publish
 *   failed: Failed to post to Youtube: Failed to start YouTube resumable
 *   upload session: 429 Too Many Requests. { "error": { "code": 429,
 *   "message": "Quota exceeded for quota metric 'Video Uploads' ... for
 *   consumer 'project_number:823315471809'", ... } }
 *
 * ~900 characters of Google RPC internals, our own Google Cloud project
 * number, and an internal database id, in a panel a creator reads. Owner:
 * *"for errors it shouldnt give these big scary looking errors to users, just
 * give a summary of what went wrong when posting"*.
 *
 * ═══ WHY THIS IS A READ-TIME MAPPING, NOT A WRITE-TIME ONE ════════════════
 * The obvious move is to write nicer text into `PostLog.message`. That is the
 * WRONG move here, twice over:
 *
 *   1. It DESTROYS the diagnostics. Every PostLog row is the only forensic
 *      record of a publish failure that exists — there is no second copy, no
 *      provider-response column, no log drain. Support and the admin debug
 *      tab (app/admin/components/AdminDebugTab.tsx) read `message` raw, and
 *      the failure CLASSIFIERS read it too: stampNeedsReauthIfHardFailure,
 *      postNeedsAccountReconnect, retry-publish's stale-latch escape hatch
 *      and `isTikTokRateCapError` all match on this exact string. Rewriting
 *      it at write time silently breaks all of them.
 *   2. It does NOT fix the row the owner is looking at. Every failure already
 *      in the database keeps its scary blob forever.
 *
 * So: the DB keeps the full payload, unchanged, and the two creator-facing
 * Activity Log renderers (app/posts/[id]/page.tsx and
 * components/posts/PlannerSlideout.tsx) call {@link summarizePostLogMessage}
 * and show `summary`, with `detail` (the untouched original) behind a
 * collapsed "Technical details" toggle. Historical rows are humanised too.
 *
 * ═══ WHAT A SUMMARY MUST ANSWER ═══════════════════════════════════════════
 * Three things, in plain words: WHAT happened, WHOSE problem it is, and
 * WHETHER the creator has to do anything. A sentence that leaves any of the
 * three out sends the creator to support, which is the cost this is paying
 * down.
 *
 * ═══ NEVER LEAK AN INTERNAL IDENTIFIER ════════════════════════════════════
 * No `target cmti…` database ids, no Google Cloud project numbers, no
 * `consumer` / `quota_metric` internals, no fbtrace ids. This repo already
 * shipped this exact class of bug once (a transcription error that showed a
 * creator a raw database id). Unrecognised provider text is only ever passed
 * through when {@link looksSafeForCreator} says it carries none of those
 * shapes; otherwise the creator gets the generic sentence and the raw text
 * stays behind the toggle.
 *
 * PURE + DEPENDENCY-FREE (only ./session-invalidated, which is itself pure)
 * so a client component can import it without dragging axios/prisma into the
 * browser bundle — the same reason lib/providers/pfm-errors.ts exists.
 */
import {
  isHardCredentialFailureMessage,
  isMetaIdentityConfirmationMessage,
  isNeverGrantedPagePermissionMessage,
} from "./session-invalidated";

/**
 * TikTok's `reached_active_user_cap`.
 *
 * WHAT THIS CAP IS — corrected 2026-08-15 against TikTok's Content Posting API
 * guidelines. The previous description called it "a rolling 24-hour
 * active-creator cap … resets within ~24h", and that was wrong in a way that
 * shipped both a useless retry cadence AND false copy to creators:
 *
 *   - It limits the number of DISTINCT USERS that may post through ONE API
 *     CLIENT in a 24-hour window (5 for an UNAUDITED client). The quota is
 *     SHARED across every creator posting through Post for Me's TikTok client.
 *   - It is NOT a limit on how often one creator posts, and it is NOT that
 *     creator's account being restricted.
 *   - It is lifted by getting the client AUDITED / requesting a quota increase
 *     — NOT by waiting. There is no reset time we can promise anyone.
 *
 * Production proof the old model was wrong: one target failed on Aug 13, Aug 14
 * AND Aug 15. Under a per-creator 24h window, one of those would have gone out.
 *
 * A retry minutes later CAN still succeed (slots free up as other creators' 24h
 * windows roll off), which is why lib/posts/cap-retry.ts retries in minutes with
 * backoff instead of once a day — but a saturated quota needs a human at Ripple.
 *
 * Lives HERE rather than in lib/providers/post-for-me.ts (which re-exports it
 * for its existing importers) so the creator-facing renderers can reach it
 * without importing the whole axios-bearing provider module.
 */
export function isTikTokRateCapError(message: string): boolean {
  return /reached_active_user_cap|active[_ ]user[_ ]cap/i.test(message);
}

/**
 * YouTube's `Video Uploads per day` quota (HTTP 429 / `RESOURCE_EXHAUSTED`).
 *
 * ⚠️ NOT the same shape of problem as TikTok's cap, and the difference decides
 * the copy AND the retry cadence:
 *   - TikTok's is a POOL OF CREATOR SLOTS that frees up continuously as other
 *     creators' individual 24h windows roll off, so retrying in minutes has a
 *     real chance (lib/posts/cap-retry.ts).
 *   - YouTube's is a PROJECT-WIDE DAILY quota on Ripple's Google Cloud project,
 *     shared by every Ripple creator, that does NOT free up continuously — it
 *     resets on Google's daily boundary. Retrying in minutes would just hammer
 *     an exhausted counter.
 * The publish paths already keep these apart (see the cadence note in the
 * module docblock of lib/posts/transient-retry.ts): the cap cadence is gated on
 * `isTikTokRateCapError`, and a YouTube quota failure arrives as a plain Error
 * (PFM returns HTTP 200 with a failed result), so `isTransientPublishError`
 * (axios-only) is false, so neither minutes-cadence path touches it. Instead
 * it gets its OWN once-a-day deferral to just after the midnight-Pacific reset
 * (lib/posts/youtube-quota-defer.ts). Do not fold YouTube into the TikTok cap
 * or transient cadences.
 */
export function isYouTubeUploadQuotaError(message: string): boolean {
  if (!/youtube/i.test(message)) return false;
  return /quota\s*exceeded|quotaExceeded|Video Uploads per day|RESOURCE_EXHAUSTED|rateLimitExceeded|429/i.test(
    message,
  );
}

/**
 * User-facing copy while the bounded automatic TikTok-cap retries are still
 * running. Promises only that Ripple keeps trying — never a reset time, which
 * we cannot guarantee — and never blames the creator's account or video.
 */
export const TIKTOK_RATE_CAP_MESSAGE =
  "TikTok caps how many creators can post through Ripple's TikTok app in a 24-hour window, and that cap is full right now. Nothing is wrong with your account or your video. Ripple keeps retrying this post in the background. If it still can't get through, Ripple has to raise the cap with TikTok, which isn't something you can fix.";

/**
 * User-facing copy once the automatic retries are spent. Honest terminal state:
 * Ripple has stopped, and RIPPLE is who has to act next.
 */
export const TIKTOK_RATE_CAP_EXHAUSTED_MESSAGE =
  "TikTok's cap on how many creators can post through Ripple's TikTok app stayed full, so Ripple has stopped retrying this post. Nothing is wrong with your account or your video: Ripple has to raise that cap with TikTok before the post can go out. Contact Ripple if this one is time-sensitive.";

/**
 * YouTube's project-wide daily upload quota is full. Ripple's to lift (a quota
 * increase with Google), and unlike the TikTok cap it does have a real daily
 * reset, so saying so is honest rather than a false promise. The publish paths
 * defer the target to just after that reset (lib/posts/youtube-quota-defer.ts),
 * which is why this copy promises an automatic post.
 */
export const YOUTUBE_UPLOAD_QUOTA_MESSAGE =
  "YouTube's daily upload limit for Ripple's YouTube app is used up for today. Nothing is wrong with your channel or your video: this limit is shared by everyone who posts through Ripple. It resets at midnight Pacific time, and Ripple posts this video automatically after the reset, so there is nothing you need to do.";

/** A dead or revoked login for the account. Reconnecting genuinely fixes it. */
export const CREDENTIAL_FAILURE_MESSAGE =
  "Ripple could not sign in to this account, so the post did not go out. The login for it has expired or was turned off on the platform's side. Reconnect the account in Settings, then press Retry.";

/** Meta identity checkpoint. Reconnecting can NEVER fix this one. */
export const META_IDENTITY_MESSAGE =
  "Facebook wants the person who manages this Page to confirm their identity before it will publish anything. Reconnecting will not clear it. Confirm your identity in Meta Account Quality, then press Retry.";

/** Page permissions the creator never ticked in Facebook's consent dialog. */
export const PAGE_PERMISSION_MESSAGE =
  "Facebook did not give Ripple all the permissions it needs to post to this Page. Reconnect the account and approve every permission Facebook asks for, then press Retry.";

/** The provider was busy. Ripple's retry machinery already covers it. */
export const PROVIDER_BUSY_MESSAGE =
  "The platform was busy and turned this post away. Nothing is wrong with your account or your video. Ripple retries this on its own, so there is nothing for you to do right now.";

/** Nothing recognised. Never guess whose fault it is. */
export const UNCLASSIFIED_FAILURE_MESSAGE =
  "The platform refused this post and did not give a reason we can put in plain words. Press Retry to try again. If it keeps failing, send Ripple the technical details below and we will look into it.";

/**
 * The provider HAS the post and is still finishing it. Deliberately NOT a
 * failure sentence: these rows are the deferred-to-reconciliation state, and
 * "could not post" would flatly contradict them.
 */
export const SETTLING_MESSAGE =
  "The platform has this post and is still finishing it. Ripple checks back automatically, so there is nothing for you to do.";

/** A crashed publish that never reached the platform at all. */
export const CRASHED_MID_PUBLISH_MESSAGE =
  "This post stopped part way through and never reached the platform. Ripple marked it failed so you can send it again. Press Retry.";

export interface PostLogSummary {
  /** The sentence a creator reads. Never contains an internal identifier. */
  summary: string;
  /**
   * The ORIGINAL, untouched message, for the collapsed "Technical details"
   * toggle. `null` when the row needed no rewriting, so the caller renders no
   * toggle at all.
   */
  detail: string | null;
}

/** Prisma's `Platform` enum values, lowercased, to their display spelling. */
const PLATFORM_NAMES: Readonly<Record<string, string>> = {
  tiktok: "TikTok",
  instagram: "Instagram",
  youtube: "YouTube",
  facebook: "Facebook",
  threads: "Threads",
  linkedin: "LinkedIn",
  pinterest: "Pinterest",
  x: "X",
};

/**
 * Shapes that must never reach a creator: cuid database ids, our Google Cloud
 * project number, Google RPC internals, Meta trace ids, raw JSON, URLs, and
 * the `| HTTP nnn | API: {…}` tail every publish path appends.
 */
const UNSAFE_FOR_CREATOR =
  /[{}[\]]|https?:\/\/|\bAPI:|\bHTTP \d|\bc[a-z0-9]{20,}\b|project_number|quota_metric|quota_unit|consumer|fbtrace|@type|error_subcode|meta_code|external_id|providerPostId|status \d{3}/i;

/**
 * True when a scrap of provider text is short and plain enough to show a
 * creator as-is (e.g. "Video is too long for TikTok"). Conservative on
 * purpose: a false positive here is the whole bug coming back.
 */
function looksSafeForCreator(text: string): boolean {
  const t = text.trim();
  return t.length > 0 && t.length <= 160 && !UNSAFE_FOR_CREATOR.test(t);
}

/** "TIKTOK @spc_x" / "youtube @chan" → "TikTok @spc_x". Never an id. */
function prettyLabel(rawLabel: string): string | null {
  const m = /^([A-Za-z]+)\s*(@\S+)?/.exec(rawLabel.trim());
  if (!m) return null;
  const name = PLATFORM_NAMES[m[1].toLowerCase()];
  if (!name) return null;
  return m[2] ? `${name} ${m[2]}` : name;
}

/** Platform mentioned anywhere in the message, for the lead-in sentence. */
function platformFrom(message: string): string | null {
  const m = /\b(tiktok|instagram|youtube|facebook|threads|linkedin|pinterest)\b/i.exec(
    message,
  );
  return m ? PLATFORM_NAMES[m[1].toLowerCase()] : null;
}

/**
 * The cause sentence for a raw provider error. Order matters: the specific,
 * actionable classes are tested before the generic rate-limit and fallback
 * ones, so a TikTok cap never reads as "the platform was busy".
 */
function causeFor(fullMessage: string, rest: string): string {
  if (isTikTokRateCapError(fullMessage)) return TIKTOK_RATE_CAP_MESSAGE;
  if (isYouTubeUploadQuotaError(fullMessage)) return YOUTUBE_UPLOAD_QUOTA_MESSAGE;
  if (isMetaIdentityConfirmationMessage(fullMessage)) return META_IDENTITY_MESSAGE;
  if (isNeverGrantedPagePermissionMessage(fullMessage)) return PAGE_PERMISSION_MESSAGE;
  if (isHardCredentialFailureMessage(fullMessage)) return CREDENTIAL_FAILURE_MESSAGE;
  if (/\b(429|too many requests|rate limit|503|502|504|timeout|ETIMEDOUT|ECONNRESET)\b/i.test(fullMessage)) {
    return PROVIDER_BUSY_MESSAGE;
  }
  // Unrecognised, but short and clean enough to be worth showing verbatim —
  // a real provider sentence beats a generic one when it costs nothing.
  if (looksSafeForCreator(rest)) return rest.trim().replace(/\s*[.]?$/, ".");
  return UNCLASSIFIED_FAILURE_MESSAGE;
}

/**
 * The failure-line templates the publish paths write.
 *
 * ⚠️ EVERY pattern here is ANCHORED at `^` and every capture is BOUNDED
 * (`[^:\n]{1,120}` for a label, an explicit ceiling on any lazy run). These
 * run over UNTRUSTED third-party payloads of unbounded length — the YouTube
 * blob in the report is ~900 chars and PFM nests its envelopes — so an
 * unbounded lazy quantifier followed by a literal is a catastrophic-backtracking
 * hazard on a long NON-matching string. Keep new patterns anchored and bounded;
 * never add a nested quantifier over an unbounded run.
 */
const TEMPLATES: readonly {
  re: RegExp;
  /** Which capture group holds the "PLATFORM @handle" label, if any. */
  label?: number;
  /** Which capture group holds the raw provider text. */
  rest: number;
  /** Fixed summary that ignores the provider text entirely. */
  fixed?: string;
  /**
   * "failed" (default) leads with "Could not post to X."; "neutral" leads with
   * just "X:" — for the rows that are NOT a failure the creator must act on
   * (the post reached the platform and is still settling), where a
   * "could not post" lead-in would flatly contradict the sentence after it.
   */
  lead?: "failed" | "neutral";
}[] = [
  // worker/index.ts — the orphan-adoption WARN. Not a failure the creator has
  // to act on at all: the post DID reach the provider, so it is deliberately
  // left for the reconciliation cron rather than retried (which would
  // double-post). The raw line carries the provider error AND our external_id.
  {
    re: /^(?:\[\d+\/\d+\]\s*)?([^:\n]{1,120}): the provider errored \([^\n]{0,4000}?\) but a post exists upstream[\s\S]*$/i,
    label: 1,
    rest: 0,
    lead: "neutral",
    fixed:
      "The first attempt hit an error, but the post did reach the platform. Ripple is confirming it with the platform and will finish it automatically. Nothing for you to do.",
  },
  // lib/posts/retry-publish.ts — accepted upstream, still settling.
  {
    re: /^Retry left\s+([^\n]{1,120}?)\s+PUBLISHING for reconciliation[\s\S]*$/i,
    label: 1,
    rest: 0,
    lead: "neutral",
    fixed: SETTLING_MESSAGE,
  },
  // lib/posting/batch-publish.ts — the batch path's same settling state.
  {
    re: /^(?:\[\d+\/\d+\]\s*)?([^\n]{1,120}?) still processing\s*[—-]\s*leaving PUBLISHING for reconciliation cron[\s\S]*$/i,
    label: 1,
    rest: 0,
    lead: "neutral",
    fixed: SETTLING_MESSAGE,
  },
  // worker/index.ts — same state, logged without an account label.
  {
    re: /^\[publish\] left PUBLISHING for reconciliation cron[\s\S]*$/i,
    rest: 0,
    lead: "neutral",
    fixed: SETTLING_MESSAGE,
  },
  // lib/posting/publish-recovery.ts — the crashed-worker sweep.
  {
    re: /^Recovered stuck\s+([^\n]{1,120}?)\s+[—-]\s*(was PUBLISHING with no provider post id[\s\S]*)$/i,
    label: 1,
    rest: 2,
    fixed: CRASHED_MID_PUBLISH_MESSAGE,
  },
  // lib/posting/publish-recovery.ts — PFM settled it as a failure.
  {
    re: /^Recovered stuck\s+([^\n]{1,120}?)\s+[—-]\s*PFM reports failure:\s*([\s\S]*)$/i,
    label: 1,
    rest: 2,
  },
  // worker/index.ts — the publish loop's per-target failure.
  { re: /^(?:\[\d+\/\d+\]\s*)?Failed\s+([^:\n]{1,120}):\s*([\s\S]*)$/i, label: 1, rest: 2 },
  // worker/index.ts — the retry-job failure, which carries only an internal id.
  { re: /^Retry failed for target\s+\S+:\s*([\s\S]*)$/i, rest: 1 },
  // lib/posts/retry-publish.ts — the manual / email / cron retry failure.
  { re: /^Retry failed for\s+([^:\n]{1,120}):\s*([\s\S]*)$/i, label: 1, rest: 2 },
];

/** lib/swello/ready-post.ts's Boosted block line. Its "[CODE]" is the machine
 * field `lastSwelloBlockReason` reads back, never creator text (K20). */
const BOOSTED_BLOCK_CODE = /^(Boosted posting: not sent to the posting partner yet) \[[A-Z0-9_]{1,64}\]/;

/** worker/index.ts's benign 409 line — an internal id on a NON-failure. */
const SKIPPED = /^Retry skipped for target\s+\S+:\s*([\s\S]*)$/i;

/** The `| HTTP 429 | API: {…}` tail, and a trailing `(status 429)`. */
function stripTails(text: string): string {
  return text
    .replace(/\s*\|\s*HTTP\s+\S+[\s\S]*$/i, "")
    .replace(/\s*\(status\s+\d+\)\s*$/i, "")
    .trim();
}

/**
 * Turn one `PostLog.message` into what a creator should read, plus the
 * original for the "Technical details" toggle.
 *
 * Rows that are not publish failures (the "All 3 target(s) published
 * successfully" summaries, the plain-English cap-retry follow-ups
 * lib/posts/cap-retry.ts already writes, and everything else) come back
 * unchanged with `detail: null` — this only ever rewrites a row it recognises
 * as a raw provider failure.
 */
export function summarizePostLogMessage(message: string): PostLogSummary {
  const unchanged: PostLogSummary = { summary: message, detail: null };
  if (!message) return unchanged;
  if (BOOSTED_BLOCK_CODE.test(message)) return { summary: message.replace(BOOSTED_BLOCK_CODE, "$1"), detail: message };

  const skipped = SKIPPED.exec(message);
  if (skipped) {
    const reason = stripTails(skipped[1]);
    return {
      summary: looksSafeForCreator(reason)
        ? `No retry was needed. ${reason.replace(/\s*[.]?$/, ".")}`
        : "No retry was needed: this post was already on its way out.",
      detail: message,
    };
  }

  for (const t of TEMPLATES) {
    const m = t.re.exec(message);
    if (!m) continue;

    const rawLabel = t.label ? m[t.label] : "";
    const label = rawLabel ? prettyLabel(rawLabel) : null;
    const rest = stripTails(m[t.rest] ?? "");
    const cause = t.fixed ?? causeFor(message, rest);
    const where = label ?? platformFrom(message);
    const leadIn = !where
      ? ""
      : t.lead === "neutral"
        ? `${where}: `
        : `Could not post to ${where}. `;

    return { summary: `${leadIn}${cause}`, detail: message };
  }

  return unchanged;
}
