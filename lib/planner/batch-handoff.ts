/**
 * lib/planner/batch-handoff.ts — MAY THIS CREATOR SEND **THESE N VIDEOS** TO
 * THEIR EDITOR, AND IS IT ONE ANSWER?
 *
 * The organiser next door (`lib/planner/material-groups.ts`) decides which clip
 * belongs to which video. This module decides whether the resulting pile may be
 * handed over AT ALL, and it exists for exactly one reason:
 *
 *   ⛳ A BATCH IS REFUSED AS ONE THING, BEFORE ANYTHING IS CREATED.
 *
 * Every per-item rule on main fires ONE ROW AT A TIME. `canCreatePost`
 * (lib/plan.ts) is the clearest case: a creator with three posts left who marks
 * ten videos would succeed three times and be refused seven, having already
 * committed three posts and three hand-offs they cannot undo in one press. The
 * whole batch is measured here, quoted here, and refused here.
 *
 * PURE — no Prisma, no fetch, no React. That is not tidiness: the number the
 * creator is shown BEFORE they press and the number the server proves AFTER
 * they press must come from one function fed one shape, or they are two rules.
 *
 * ── Ported from V2's `lib/planner/batch-plan.ts`, with the money removed ─────
 *
 * V2's `evaluateBatchEditAssign` priced a batch in CREDITS. Main has no credit
 * system and is not getting one, so each credit rule was either replaced with
 * the rule main actually has or dropped:
 *
 *   V2 `PLAN_NOT_ELIGIBLE` + `ACCOUNT_FROZEN` → {@link NO_ASSIGNED_EDITOR}.
 *       Main's authorization is `resolveSendClipsAccess().allowed`
 *       (lib/editor/editing-access.ts) and it is BINARY, so the two V2 reasons
 *       collapse into one. It outranks everything: nothing else can help until
 *       an editor exists.
 *
 *   V2 `INSUFFICIENT_CREDITS` → {@link DAILY_POST_CAP}, the same "priced as one
 *       thing" argument applied to `PLAN_LIMITS[plan].postsPerDay`.
 *       ⚠️ READ {@link BatchHandoffGate.remainingPostsToday} BEFORE RELYING ON
 *       IT — on today's group shape it does not bite, and that is a finding,
 *       not an oversight.
 *
 *   V2 `TRIAL_EDIT_LIMIT` → DROPPED. Main's trial ceiling is `effectivePlan`
 *       collapsing an undecided trial to FREE, which IS the daily cap above. A
 *       separate "free edits remaining" counter would be a credit balance with
 *       a different name.
 *
 *   V2 `NO_REFERENCE_VIDEO` → DROPPED. Main's reference video is optional; V2
 *       needed it because its `EditRequest.referenceVideoId` was NOT NULL.
 *
 *   V2 `batchEditCostNote` → DELETED. A batch hand-off costs nothing, so there
 *       is no total to quote and no sentence to write.
 *
 * KEPT VERBATIM: `TOO_MANY_VIDEOS`, `MATERIAL_IN_TWO_VIDEOS`, the results
 * model, and the ordering rule below.
 *
 * DROPPED 2026-08-23: V2's `VIDEO_WITHOUT_MATERIAL`. See the long note at the
 * removal site — it is the gate that split one batch feature into two cards.
 *
 * NEW, not a port: {@link BATCH_TOO_LARGE} — see
 * {@link MAX_BATCH_HANDOFF_TOTAL_BYTES}.
 *
 * ── ORDER IS THE CONTRACT ───────────────────────────────────────────────────
 *   1. GATE UNKNOWN     — fail closed while the fetch is in flight.
 *   2. NO EDITOR        — binary, outranks everything.
 *   3. THE DAY CAP      ┐ QUANTITATIVE. A creator who is over a hard number
 *   4. THE BYTE CEILING ┘ must be told THAT, first.
 *   5. TOO MANY VIDEOS  ┐ ASSEMBLY. Reported LAST, always, so a quantitative
 *   6. CLIP IN TWO      ┘ blocker is never hidden behind a fixable layout slip.
 *
 * ⚠️ NO TAILWIND CLASS NAMES LIVE HERE. `tailwind.config.ts`'s `content` globs
 * cover ./app and ./components only; a class literal in lib/ is silently
 * purged. Copy and numbers here, pixels in the component.
 */
import { SEND_CLIPS_NO_EDITOR_REASON } from "@/lib/editor/send-clips-copy";
import {
  formatBytes,
  MAX_EDIT_ASSET_TOTAL_BYTES,
} from "@/lib/editing/edit-assets";
import {
  MAX_BATCH_HANDOFF_ITEMS,
  type MaterialVideo,
  type StagedMaterial,
} from "@/lib/planner/material-groups";

// ═══════════════════════════════════════════════════════════════════════════
// THE ONE NEW BOUND
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The most bytes ONE batch hand-off may carry, across every video in it.
 *
 * ⚠️ NEW ON MAIN, NOT PORTED, AND IT IS A BLAST-RADIUS BOUND RATHER THAN A
 * PRODUCT LIMIT. `MAX_EDIT_ASSET_TOTAL_BYTES` is 1 GB PER POST and the server
 * enforces it per post at upload admission (`admitEditAssetUpload`). Nothing
 * looks at the SUM: ten groups each just under their own ceiling is 10 GB in
 * one press, which is the same runaway the per-post cap exists to stop, one
 * level up. The per-post cap's own docblock makes the argument for us: "without
 * it, ten files each individually under the 500 MB video cap total 5 GB for one
 * hand-off".
 *
 * 4 GB, i.e. four full hand-offs' worth rather than ten. Deliberately NOT 1 GB
 * (the batch would then carry LESS than a single hand-off already may, and a
 * batch that is worse than doing it one at a time is not a feature) and
 * deliberately not 10 GB (that is the runaway, not a bound).
 *
 * ponytail: one flat ceiling on the whole tray, not a per-plan allowance. If
 * MAX creators need more headroom than FREE ones, key it off the plan the same
 * way `PLAN_LIMITS` does; until someone asks, one number is the whole rule.
 */
export const MAX_BATCH_HANDOFF_TOTAL_BYTES = 4 * MAX_EDIT_ASSET_TOTAL_BYTES;

// ═══════════════════════════════════════════════════════════════════════════
// THE GATE
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Everything {@link evaluateBatchHandoff} needs, and nothing that would drag
 * Prisma into this module.
 *
 * Structurally satisfied by BOTH the server's `resolveSendClipsAccess` result
 * plus `remainingPostsToday` (lib/plan.ts) and the browser's
 * `SendClipsAccessState` (components/posts/SendClipsAccess.tsx) — which is the
 * point: the refusal shown before the button and the refusal proved after it
 * come from one function fed one shape.
 */
export interface BatchHandoffGate {
  /**
   * `resolveSendClipsAccess().allowed` — an assigned editor OR a Pro-tier plan
   * (lib/editor/editing-access.ts `canUseEditing`). Never recomputed from a
   * plan string here; the server owns that rule and this module reads its
   * answer.
   */
  readonly allowed: boolean;
  /**
   * Posts this creator may still create today, or `null` for an uncapped plan.
   * `PLAN_LIMITS[plan].postsPerDay` minus `countPostsCreatedToday` — see
   * `remainingPostsToday` in lib/plan.ts.
   *
   * ⛳ ON TODAY'S GROUP SHAPE THIS NUMBER NEVER BITES, AND THAT IS DELIBERATE
   * TO STATE RATHER THAN TO HIDE. `countPostsCreatedToday` counts
   * `scheduledPost` rows with `videoId: { not: null }`. A batch group is RAW
   * CLIPS and no finished cut: the rows it mints carry `videoId = null` and
   * their `PostEditAsset` clips instead (see the `hasStagedClips` branch in
   * `PATCH /api/posts/[id]`, which exists precisely because "a creator drops
   * five raw clips and no finished video" is the normal case). Such a row costs
   * ZERO quota, exactly as `POST /api/posts/draft` already documents.
   *
   * So the day cap is charged LATER — when the editor's cut lands and a
   * `videoId` is attached — not when the batch is sent. The rule is kept and
   * quoted anyway for two reasons: it costs one number, and it is the honest
   * answer the moment a group carries a finished video. But
   * {@link MAX_BATCH_HANDOFF_TOTAL_BYTES} is the gate that actually refuses a
   * runaway batch today.
   */
  readonly remainingPostsToday: number | null;
}

export type BatchHandoffBlockedReason =
  | "DAILY_POST_CAP"
  | "BATCH_TOO_LARGE"
  | "TOO_MANY_VIDEOS"
  | "MATERIAL_IN_TWO_VIDEOS";

/**
 * The hand-off cannot be offered to this creator at all, and WHY, in words the
 * screen can print.
 *
 * ⚠️ THE `detail` LIVES HERE, NOT IN THE COMPONENT, and it is rendered as
 * VISIBLE TEXT next to a disabled control, never only as a tooltip and never as
 * a blank space. A control that vanishes with no reason is the defect this area
 * has already shipped twice (see lib/editor/send-clips-copy.ts).
 */
export interface BatchHandoffUnavailable {
  readonly offered: false;
  /** `GATE_UNKNOWN` while the access fetch is in flight — fail closed. */
  readonly reason: "GATE_UNKNOWN" | "NO_ASSIGNED_EDITOR";
  readonly detail: string;
}

export type BatchHandoffOffer =
  | BatchHandoffUnavailable
  | {
      readonly offered: true;
      readonly blocked: {
        readonly reason: BatchHandoffBlockedReason;
        readonly detail: string;
      } | null;
      /** How many videos this batch would hand over. */
      readonly videoCount: number;
      /** Bytes of every clip that is IN a video. Unassigned clips are not sent. */
      readonly totalBytes: number;
      readonly remainingPostsToday: number | null;
      /** `videoCount - remainingPostsToday`, floored at 0. */
      readonly shortfallPosts: number;
    };

/**
 * ⛳ MAY THIS CREATOR HAND **THESE VIDEOS** TO THEIR EDITOR?
 *
 * @param gate `null` while the access fetch is in flight → not offered.
 * @param videos the board, from `lib/planner/material-groups.ts`.
 * @param material the tray, for the byte sizes the board only names by path.
 */
export function evaluateBatchHandoff(
  gate: BatchHandoffGate | null,
  videos: readonly MaterialVideo[],
  material: readonly StagedMaterial[],
): BatchHandoffOffer {
  // 1. FAIL CLOSED. An in-flight gate is not a permissive gate: offering the
  //    control now and refusing on press is the enabled-then-403 shape this
  //    repo has shipped three times.
  if (!gate) {
    return {
      offered: false,
      reason: "GATE_UNKNOWN",
      detail: "Checking who your editor is…",
    };
  }

  // 2. BINARY, AND IT OUTRANKS EVERYTHING. Fixing the board cannot help a
  //    creator with nobody to send it to, so no assembly problem is worth
  //    reporting ahead of this one.
  if (!gate.allowed) {
    return {
      offered: false,
      reason: "NO_ASSIGNED_EDITOR",
      detail: SEND_CLIPS_NO_EDITOR_REASON,
    };
  }

  const sizeByPath = new Map(material.map((m) => [m.storagePath, m.sizeBytes]));
  const videoCount = videos.length;
  let totalBytes = 0;
  for (const video of videos) {
    for (const path of video.materialPaths) {
      totalBytes += sizeByPath.get(path) ?? 0;
    }
  }

  const remainingPostsToday = gate.remainingPostsToday;
  const shortfallPosts =
    remainingPostsToday === null
      ? 0
      : Math.max(0, videoCount - Math.max(0, remainingPostsToday));

  const base = {
    offered: true as const,
    videoCount,
    totalBytes,
    remainingPostsToday,
    shortfallPosts,
  };

  // An empty board is not a refusal. A creator who has not built anything yet
  // is mid-flow, and shouting a rule about a thing they have not done is noise.
  // The caller disables its own submit on `videoCount === 0`.
  if (videoCount === 0) return { ...base, blocked: null };

  // ── 3. QUANTITATIVE, FIRST ────────────────────────────────────────────────
  if (shortfallPosts > 0) {
    const left = Math.max(0, remainingPostsToday ?? 0);
    return {
      ...base,
      blocked: {
        reason: "DAILY_POST_CAP",
        detail:
          left === 0
            ? `You have used all of today's posts, and this batch has ${videoCount}. Send them tomorrow.`
            : `You can post ${left} more ${left === 1 ? "video" : "videos"} today and this batch has ${videoCount}. Take out ${shortfallPosts}, or send the rest tomorrow.`,
      },
    };
  }

  if (totalBytes > MAX_BATCH_HANDOFF_TOTAL_BYTES) {
    return {
      ...base,
      blocked: {
        reason: "BATCH_TOO_LARGE",
        detail: `These clips add up to ${formatBytes(totalBytes)} and one batch can carry ${formatBytes(MAX_BATCH_HANDOFF_TOTAL_BYTES)}. Take some clips out, or send them in a second batch.`,
      },
    };
  }

  // ── 4. ASSEMBLY, LAST ─────────────────────────────────────────────────────
  if (videoCount > MAX_BATCH_HANDOFF_ITEMS) {
    const over = videoCount - MAX_BATCH_HANDOFF_ITEMS;
    return {
      ...base,
      blocked: {
        reason: "TOO_MANY_VIDEOS",
        detail: `One batch can send at most ${MAX_BATCH_HANDOFF_ITEMS} videos to your editor. Take out ${over} and send ${over === 1 ? "it" : "them"} in a second batch.`,
      },
    };
  }

  // ⛳ AN EMPTY VIDEO IS A PLANNED ROW, NOT A MISTAKE — REMOVED 2026-08-23.
  //
  // This used to be `VIDEO_WITHOUT_MATERIAL`, refusing the whole batch with
  // "2 of these videos have no clips in them. Put a clip in each, or take them
  // off the board." It is gone, and it is the reason this module changed at
  // all. Owner: *"for batching flow dont make the person uplaod a videos or a
  // video … for batching combine those 2 options of having vids vs not"*.
  //
  // The rule assumed a batch is always footage looking for an editor. On the
  // PLAN path that is backwards: planning is what you do BEFORE you film, so
  // the gate made the batch flow unusable for its own path, and the product
  // grew a second entry point ("Videos I already have") purely to route around
  // it. Two cards, one job, and the owner read them as duplicates.
  //
  // Nothing downstream needs the guarantee. A video with no material creates a
  // planner row with no material, which is exactly `POST /api/posts/draft` and
  // is a shape the planner has always carried. The hand-off simply has nothing
  // to send for that row.
  //
  // ⚠️ The rules BELOW and ABOVE are untouched. Removing "you must upload"
  // is not removing "one clip cannot be in two videos" (a real corruption) or
  // any of the quantitative ceilings.

  // `assignMaterial` removes a path from every video before adding it to the
  // target, so a board built by that function CANNOT reach this state. The
  // check stays because a board can also arrive from somewhere else — restored
  // from storage, or a client payload the server is checking — and one clip
  // filed under two videos would send the same footage twice under two names.
  const seen = new Set<string>();
  const doubled = new Set<string>();
  for (const video of videos) {
    for (const path of video.materialPaths) {
      if (seen.has(path)) doubled.add(path);
      seen.add(path);
    }
  }
  if (doubled.size > 0) {
    return {
      ...base,
      blocked: {
        reason: "MATERIAL_IN_TWO_VIDEOS",
        detail:
          doubled.size === 1
            ? "One clip is in two videos. Take it out of one of them."
            : `${doubled.size} clips are each in two videos. Take each one out of one of them.`,
      },
    };
  }

  return { ...base, blocked: null };
}

/** The submit label, for N videos. */
export function batchHandoffLabel(
  videoCount: number,
  editorName: string | null | undefined,
): string {
  const who = editorName?.trim() || "your editor";
  return videoCount === 1
    ? `Send 1 video to ${who}`
    : `Send ${videoCount} videos to ${who}`;
}

// ═══════════════════════════════════════════════════════════════════════════
// RESULTS — PARTIAL FAILURE IS THE NORMAL CASE
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Why one item did not reach the editor.
 *
 * A CODE, never a prose string, because two consumers read it: the retry button
 * (is this worth trying again?) and the copy (what do I tell them?). Matching on
 * a message is how "Rate limited" becomes un-retryable the day someone rewords
 * it.
 */
export type BatchHandoffFailureCode =
  /** The browser could not upload a clip (network, size, refusal). */
  | "UPLOAD_FAILED"
  /** A 429 from an upstream. Guaranteed to succeed on retry. */
  | "RATE_LIMITED"
  /** No room left under `PLAN_LIMITS[plan].postsPerDay`. Retry TOMORROW. */
  | "DAY_CAP_REACHED"
  /**
   * The server ANSWERED with a refusal (a 5xx, a 409) and NOTHING was
   * committed. This code asserts "no row exists"; a failure on the RESPONSE
   * path, where the request may well have committed, is {@link UNKNOWN_COMMIT}.
   */
  | "ROW_FAILED"
  /**
   * ⛳ THE REQUEST MAY HAVE COMMITTED AND WE DO NOT KNOW — a network throw
   * after it went out, or a 2xx whose body was lost.
   *
   * ⚠️ NOT RETRYABLE ON MAIN, AND THAT IS A DELIBERATE DIVERGENCE FROM V2.
   * V2 kept this code retryable, and its own docblock says why that was safe
   * and when it stops being safe: "Both bulk routes take an NX claim on
   * (userId, batchRunId, ref) BEFORE they write… If the Redis claim is ever
   * removed, this code must leave the retryable set with it."
   *
   * Main DOES have a claim now — `BatchOperation (userId, flow, batchRunId,
   * ref)`, written by `POST /api/posts/batch-plan` in the same transaction as
   * the row, which is stronger than V2's expiring Redis lease. So a retry of a
   * committed-but-unreported ROW is safe here. This code still stays out of
   * {@link RETRYABLE_HANDOFF_FAILURE_CODES}, for a narrower reason: the batch
   * does more than mint the row (it uploads clips and PATCHes the hand-off),
   * and only the ROW is claimed. Widening the set is a separate change that has
   * to answer for the rest of the sequence, not a consequence of the claim.
   */
  | "UNKNOWN_COMMIT"
  /**
   * The server applied a RULE to this item and said no. Not retryable: it
   * re-fails identically until the creator changes something, and the refusal
   * carries the SERVER'S OWN sentence, which is the only thing on screen that
   * says what to change.
   */
  | "REFUSED"
  /** The creator pressed Stop. Not a failure; never auto-retried. */
  | "CANCELLED";

/**
 * Failure codes worth offering a "Retry the failures" button for.
 *
 * `DAY_CAP_REACHED` is excluded because the cap resets at midnight, so retrying
 * now re-fails every one of them and a button guaranteed to do nothing is worse
 * than no button. `CANCELLED` is excluded because the creator chose it.
 * `REFUSED` for the same reason as the cap. `UNKNOWN_COMMIT` because only the
 * ROW is claimed, not the clips and the hand-off after it — see its docblock.
 */
export const RETRYABLE_HANDOFF_FAILURE_CODES: ReadonlySet<BatchHandoffFailureCode> =
  new Set<BatchHandoffFailureCode>(["UPLOAD_FAILED", "RATE_LIMITED", "ROW_FAILED"]);

/** One item's final outcome. `ref` is the client's stable per-item key. */
export type BatchHandoffOutcome =
  | {
      readonly ref: string;
      readonly status: "created";
      readonly postId: string;
      /**
       * ⚠️ THE POST LANDED AND THE HAND-OFF DID NOT. Deliberately NOT a
       * `failed` outcome: the post is committed, so re-running this item would
       * mint a SECOND post for the same clips — the exact duplication
       * {@link retryableHandoffRefs} exists to prevent. It is reported on the
       * row it belongs to, with the server's own sentence, and the recovery is
       * the per-row "Send clips to {Name}" the slideout already carries.
       */
      readonly handoffFailure?: string;
      /**
       * ⛳ THERE WAS NOTHING TO SEND — not a failure, and not a success either.
       *
       * The batch no longer refuses a video with no clips in it (that gate was
       * `VIDEO_WITHOUT_MATERIAL`, and removing it is what merged the two
       * batch cards into one). So a hand-off batch can legitimately contain
       * rows that are pure planning: the row lands, and the editor is sent
       * nothing because there is nothing.
       *
       * ⚠️ COUNTED SEPARATELY FROM `handedOff` ON PURPOSE. Folding it in makes
       * the results screen say "All 3 sent to your editor" about a batch that
       * sent zero files.
       */
      readonly handoffSkipped?: true;
    }
  | {
      readonly ref: string;
      readonly status: "failed";
      /**
       * Where it died. `upload` never reached the server at all, so a results
       * model with only server outcomes would report a batch of ten as "three
       * sent" and say nothing about the seven that never made it.
       */
      readonly phase: "upload" | "post";
      readonly code: BatchHandoffFailureCode;
      /** Human sentence for THIS item's row. Never parsed. */
      readonly message: string;
    };

export interface BatchHandoffSummary {
  readonly total: number;
  /** Posts that committed, whether or not the hand-off then landed. */
  readonly created: number;
  readonly failed: number;
  /** How many of the failures a "Retry the failures" button would re-run. */
  readonly retryable: number;
  /** Posts that committed AND reached the editor. The number that matters. */
  readonly handedOff: number;
  /** Posts that committed and did NOT reach the editor. */
  readonly handoffFailed: number;
  /** Posts that committed with no material, so there was nothing to send. */
  readonly handoffSkipped: number;
}

export function summarizeBatchHandoff(
  outcomes: readonly BatchHandoffOutcome[],
): BatchHandoffSummary {
  let created = 0;
  let failed = 0;
  let retryable = 0;
  let handedOff = 0;
  let handoffFailed = 0;
  let handoffSkipped = 0;
  for (const o of outcomes) {
    if (o.status === "created") {
      created += 1;
      if (o.handoffFailure) handoffFailed += 1;
      else if (o.handoffSkipped) handoffSkipped += 1;
      else handedOff += 1;
      continue;
    }
    failed += 1;
    if (RETRYABLE_HANDOFF_FAILURE_CODES.has(o.code)) retryable += 1;
  }
  return {
    total: outcomes.length,
    created,
    failed,
    retryable,
    handedOff,
    handoffFailed,
    handoffSkipped,
  };
}

/**
 * The refs a retry should re-run — the failures, and ONLY the retryable ones.
 *
 * ⚠️ NEVER INCLUDES A `created` ITEM, not even one whose hand-off failed.
 * Re-running a success would mint a SECOND post for the same clips, which is
 * the failure a retry button exists in the first place to avoid ("do not lose
 * the batch because video 3 failed" must not become "get video 2 twice").
 */
export function retryableHandoffRefs(
  outcomes: readonly BatchHandoffOutcome[],
): readonly string[] {
  return outcomes
    .filter((o) => o.status === "failed" && RETRYABLE_HANDOFF_FAILURE_CODES.has(o.code))
    .map((o) => o.ref);
}

/**
 * `7 of 10 sent to your editor` — the one line above the results list.
 *
 * ⚠️ IT MUST NOT CALL A PLANNED ROW A FAILURE. Since the material step became
 * optional, a hand-off batch can plan rows with no clips in them, and the old
 * line read that as "None sent to your editor: all 2 failed" about two rows
 * that had just been created exactly as asked. The row is the thing that
 * landed; the hand-off is what happened next.
 */
export function batchHandoffSummaryLine(summary: BatchHandoffSummary): string {
  if (summary.total === 0) return "Nothing to send.";
  if (summary.created === 0) {
    return `None were created: all ${summary.total} failed.`;
  }
  // Nothing was sent because nothing was ATTACHED. Planning, not failing.
  if (summary.handoffSkipped === summary.total) {
    return `All ${summary.total} are in your planner. Add the footage on each row when you have it.`;
  }
  if (summary.handedOff === summary.total) {
    return `All ${summary.total} sent to your editor.`;
  }
  if (summary.handedOff === 0) {
    return `${summary.created} of ${summary.total} are in your planner, none sent to your editor yet.`;
  }
  const rest = summary.total - summary.handedOff;
  return `${summary.handedOff} of ${summary.total} sent to your editor, ${rest} did not make it.`;
}
