/**
 * lib/email/editor-marketplace.ts — THE EDITING-MARKETPLACE EMAIL TEMPLATES.
 *
 * Owner, 2026-08-08, three statements this file serves:
 *   · "is there notifications for editing job finished for the creator to their
 *      email, implement notifications for each step"
 *   · "also make sure editors get email notifications too"
 *   · "for jobs editors should be able to see when the creator has it scheduled
 *      and it should tell them how much time they have to edit it"
 *
 * ═══ PURE BUILDERS. NO PRISMA, NO OUTBOX, NO PROVIDER. ═════════════════════
 * Every export here is `(params) => { subject, html }` and nothing else — the
 * same shape as lib/email/creator-todos.ts, lib/email/roadmap.ts,
 * lib/email/weekly-goals.ts and lib/email/post-milestone.ts. Sending lives in
 * lib/editor/request-emails.ts (recipient resolution + preference + outbox);
 * the SEND is what has failure modes, so keeping the COPY separable means the
 * wording is testable without mocking a transport, and a template can never
 * accidentally acquire a database read.
 *
 * ⚠️ EVERY CALLER-SUPPLIED STRING IS ESCAPED HERE, AT THE POINT OF
 * INTERPOLATION. `emailShell`/`emailParagraph`/`emailButton` take RAW HTML by
 * contract (see lib/email/brand.ts's own docblock: "callers must escape any
 * user-controlled content"). A request title, a creator's display name and an
 * editor's delivery note are all user-controlled and all end up in these
 * bodies, so `escapeHtml` wraps each one individually rather than the composed
 * string — escaping the composite would destroy the markup we just built.
 *
 * ═══ TIME IS RENDERED TWICE, ON PURPOSE ════════════════════════════════════
 * An editor is not necessarily in the creator's timezone, and an email has no
 * `Intl` runtime on the reader's side — whatever we bake in is what they see.
 * So every deadline in these emails is rendered as an ABSOLUTE UTC instant
 * ("Sat, Aug 9, 14:00 UTC") *and* as a RELATIVE span ("in 2d 6h"). The absolute
 * form is unambiguous; the relative form is the one a person actually acts on.
 * The board (components/editor/EditorMarketplaceBoard.tsx) renders the same two
 * instants in the *viewer's local* zone, because there `Intl` is available.
 */
import { emailShell, emailButton, emailFootnote, EMAIL_BRAND } from "@/lib/email/brand";
import { escapeHtml } from "@/lib/email/video-card";
import { appUrl } from "@/lib/email/app-url";
import { formatCredits } from "@/lib/credits/cash-value";

/** What every builder returns. Deliberately the same tuple the outbox takes. */
export interface MarketplaceEmail {
  readonly subject: string;
  readonly html: string;
}

/**
 * The two clocks an editor lives under, as the SEND layer hands them over.
 *
 * `deliveryDeadlineAt` is the SLA (claim + EDIT_REQUEST_DELIVERY_WINDOW_MS).
 * `scheduledAt` is the creator's planned publish instant, when the request was
 * raised from a planner row. EITHER may be absent, and they may disagree — see
 * `describeDeadlines` for what we do about that.
 */
export interface JobClocks {
  readonly deliveryDeadlineAt?: Date | null;
  readonly scheduledAt?: Date | null;
}

// ═══════════════════════════════════════════════════════════════════════════
// TIME FORMATTING — shared by every template below
// ═══════════════════════════════════════════════════════════════════════════

/**
 * An UNAMBIGUOUS absolute instant. Always UTC, always labelled `UTC`.
 *
 * ⚠️ `timeZone: "UTC"` is not a default, it is a REQUIREMENT. Without it
 * `toLocaleString` uses the SENDING PROCESS's zone — a worker running on
 * Railway in whatever region it happens to be in — so the same email would
 * render differently depending on where it was generated, and would silently be
 * wrong for every reader. The existing `fmtDate` in creator-todos.ts pins
 * `timeZone: "UTC"` for exactly this reason.
 */
export function formatInstantUtc(d: Date): string {
  if (Number.isNaN(d.getTime())) return "an unknown time";
  return d.toLocaleString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  }) + " UTC";
}

/**
 * A coarse relative span: `2d 6h` / `4h 20m` / `18m`.
 *
 * Matches `formatDuration` in components/editor/EditorMarketplaceBoard.tsx
 * character-for-character so the email and the board never disagree about how
 * long is left. Deliberately coarse — a to-the-second countdown inside an email
 * is stale before it is read.
 */
export function formatSpan(ms: number): string {
  const totalMinutes = Math.max(0, Math.floor(ms / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${minutes}m`;
}

/**
 * ═══ THE BINDING DEADLINE — the answer to "how much time do I have?" ═══════
 *
 * Owner, 2026-08-08: *"it should tell them how much time they have to edit
 * it."* There are up to TWO answers and they can disagree, so this returns the
 * one that actually binds plus an explanation of the other.
 *
 *   · the SLA (`deliveryDeadlineAt`) — claim time + 72h. Miss it and the Q14
 *     sweep takes the job back (lib/editor/request-sweep.ts).
 *   · the creator's SCHEDULED TIME (`scheduledAt`) — when they wanted it live.
 *
 * THE BINDING ONE IS THE EARLIER ONE, and when the scheduled time is the
 * earlier one that fact is stated rather than implied: an SLA that runs past
 * the moment the creator wanted to post invites an editor to deliver work at
 * hour 71 that the creator can no longer use on the day they planned.
 *
 * ⚠️ MISSING THE SCHEDULED TIME IS NOT THE SAME AS MISSING THE SLA, AND THE
 * COPY SAYS SO. A sibling lane's edit gates HOLD a post whose edit has not
 * landed rather than publishing it late (lib/posts/edit-gates.ts), and the
 * creator is then asked to pick a new time (`notifyCreatorPostNeedsReschedule`).
 * So a late-but-delivered edit is RECOVERABLE — it costs the creator a
 * reschedule, not the video. Telling an editor the post is "lost" at
 * `scheduledAt` would be false, and would make them abandon a job that is still
 * worth finishing. Hence "the creator wanted this live by X", not "expires X".
 *
 * PURE. No `Date.now()` — `now` is a parameter so the copy is deterministic in
 * a test and identical for every recipient of one batch.
 */
export interface DeadlineDescription {
  /** The earlier of the two live clocks, or null when neither is known. */
  readonly bindingAt: Date | null;
  /** Which clock bound. `null` when there is no clock at all. */
  readonly binding: "SLA" | "SCHEDULED" | null;
  /** One sentence, ready to interpolate. Never empty. */
  readonly sentence: string;
}

export function describeDeadlines(clocks: JobClocks, now: Date): DeadlineDescription {
  const sla = validDate(clocks.deliveryDeadlineAt);
  const sched = validDate(clocks.scheduledAt);

  if (!sla && !sched) {
    return {
      bindingAt: null,
      binding: null,
      sentence:
        "This job has no delivery clock running yet: it starts the moment you claim it.",
    };
  }

  // Only the creator's plan is known: the job is not claimed (or the SLA has
  // been cleared), so there is no SLA to compare against.
  if (!sla && sched) {
    return {
      bindingAt: sched,
      binding: "SCHEDULED",
      sentence: `The creator has this scheduled to go live ${formatInstantUtc(sched)} (${relativeClause(sched, now)}).`,
    };
  }

  if (sla && !sched) {
    return {
      bindingAt: sla,
      binding: "SLA",
      sentence: `You have until ${formatInstantUtc(sla)} to deliver (${relativeClause(sla, now)}). The creator has not scheduled a post time for this one.`,
    };
  }

  // Both known. The EARLIER one binds.
  const slaFirst = sla!.getTime() <= sched!.getTime();
  if (slaFirst) {
    return {
      bindingAt: sla!,
      binding: "SLA",
      sentence: `You have until ${formatInstantUtc(sla!)} to deliver (${relativeClause(sla!, now)}). The creator has it scheduled for ${formatInstantUtc(sched!)}, which is after your delivery deadline, so the deadline is what binds.`,
    };
  }
  return {
    bindingAt: sched!,
    binding: "SCHEDULED",
    sentence: `The creator wants this live ${formatInstantUtc(sched!)} (${relativeClause(sched!, now)}), sooner than your ${formatInstantUtc(sla!)} delivery deadline, so aim for the post time. If it lands late the post is held rather than published late, and the creator is asked to pick a new time.`,
  };
}

/** `in 2d 6h` / `2d 6h ago`. */
function relativeClause(at: Date, now: Date): string {
  const ms = at.getTime() - now.getTime();
  return ms >= 0 ? `in ${formatSpan(ms)}` : `${formatSpan(-ms)} ago`;
}

function validDate(d: Date | null | undefined): Date | null {
  if (!d) return null;
  return Number.isNaN(d.getTime()) ? null : d;
}

// ═══════════════════════════════════════════════════════════════════════════
// SHARED CHROME
// ═══════════════════════════════════════════════════════════════════════════

function firstName(name: string | null | undefined): string {
  return name?.trim().split(/\s+/)[0] || "there";
}

/** A job's human label, already escaped. Never empty. */
function jobLabel(title: string | null | undefined): string {
  const t = title?.trim();
  return escapeHtml(t && t.length > 0 ? t : "an edit request");
}

function para(html: string): string {
  return `<p style="color:${EMAIL_BRAND.body};margin:0 0 16px;line-height:1.55;font-size:15px;">${html}</p>`;
}

function heading(text: string): string {
  return `<h1 style="margin:0 0 10px;font-family:Georgia,'Times New Roman',serif;font-size:26px;font-weight:400;color:${EMAIL_BRAND.ink};line-height:1.25;">${escapeHtml(text)}</h1>`;
}

function eyebrow(text: string, color: string = EMAIL_BRAND.accent): string {
  return `<p style="margin:0 0 6px;color:${color};font-size:12px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;">${escapeHtml(text)}</p>`;
}

/**
 * The EDITOR footer. Names the opt-out that actually exists
 * (`EditorProfile.emailOnNewJobs`) and where it lives, because a footer that
 * promises an unsubscribe the product does not have is worse than none.
 */
function editorFootnote(optOutable: boolean): string {
  return emailFootnote(
    optOutable
      ? `You're getting this because you're an active editor in the Ripple editing marketplace. You can turn these new-job emails off from your editor settings; the messages about jobs you already hold will keep coming.`
      : `You're getting this because it's about a job you claimed in the Ripple editing marketplace.`,
  );
}

/** The CREATOR footer. These are all about a request the creator paid for. */
function creatorFootnote(): string {
  return emailFootnote(
    "You're getting this because of an editing request on your RippleUGC account.",
  );
}

function link(path: string): string {
  return escapeHtml(`${appUrl()}${path}`);
}

// ═══════════════════════════════════════════════════════════════════════════
// EDITOR-FACING
// ═══════════════════════════════════════════════════════════════════════════

export interface EditorJobAvailableEmail {
  editorName: string | null;
  title: string | null;
  creatorName: string | null;
  clocks: JobClocks;
  marketplacePath: string;
  now: Date;
}

/**
 * ═══ ONE EMAIL PER NEW JOB, PER IN-SCOPE EDITOR ════════════════════════════
 *
 * Owner, 2026-08-14: *"they should get an email for every job and they can
 * choose to disable that in their settings"* / *"make it opt out"*.
 *
 * REPLACES the batched digest (`buildEditorJobDigestEmail`, retired). The
 * digest existed because the per-request IN-APP fan-out
 * (`notifyEditorsRequestAvailable`) cannot afford a `User.findUnique` + an
 * outbox insert PER EDITOR on the critical path of a paid creator submit — so
 * the email half was moved to a periodic worker sweep instead of the inline
 * fan-out. That constraint is UNCHANGED, and this template still ships from a
 * worker tick (`worker/editor-job-notify.ts`), just a near-real-time one
 * (every few minutes) sending ONE job per message instead of batching a
 * window's worth into one. See that worker's docblock for the send-side
 * bounds (per-job recipient cap, per-tick job cap, per-recipient failure
 * isolation) and the idempotency key that makes a retried/overlapping tick
 * safe.
 *
 * Gated on `EditorProfile.emailOnNewJobs` at the SEND layer
 * (`lib/editor/request-emails.ts`'s `sendEditorJobAvailableEmail`), not here —
 * this builder is a pure `(params) => {subject, html}` like every other
 * template in this file.
 */
export function buildEditorJobAvailableEmail(
  p: EditorJobAvailableEmail,
): MarketplaceEmail {
  const d = describeDeadlines(p.clocks, p.now);
  const label = p.title?.trim() || "an edit request";
  const inner = [
    eyebrow("Editing marketplace"),
    heading("A new edit job is open"),
    para(`Hi ${escapeHtml(firstName(p.editorName))},`),
    para(
      `<strong style="color:${EMAIL_BRAND.ink};">${jobLabel(p.title)}</strong> from ${escapeHtml(p.creatorName ?? "a Ripple creator")} just entered the pool. First editor to claim it owns it.`,
    ),
    para(escapeHtml(d.sentence)),
    emailButton(link(p.marketplacePath), "Claim this job"),
    editorFootnote(true),
  ].join("");

  return { subject: `New edit job: “${label}”`, html: emailShell(inner) };
}

export interface EditorClaimConfirmedEmail {
  editorName: string | null;
  title: string | null;
  creatorName: string | null;
  clocks: JobClocks;
  /**
   * How many jobs the editor holds AFTER this claim.
   *
   * ⚠️ OPTIONAL, AND AN ABSENT VALUE MUST PRODUCE NO CAPACITY SENTENCE AT ALL.
   * The claim transaction counts this under the advisory lock and passes it
   * through; a caller that does not have it has NO number, and inventing one
   * (defaulting to the max, say) would tell a working editor "that's your
   * limit" on their first job. Saying nothing is the only honest fallback.
   */
  activeClaims?: number;
  maxActiveClaims: number;
  assetCount: number;
  marketplacePath: string;
  now: Date;
}

/**
 * THE CLAIM CONFIRMATION — the durable half of winning a race.
 *
 * Not opt-out-able, and that is deliberate: this is about work the editor now
 * OWNS and is on a 72-hour clock for. The digest they can silence; a deadline
 * they have accepted, they cannot.
 */
export function buildEditorClaimConfirmedEmail(
  p: EditorClaimConfirmedEmail,
): MarketplaceEmail {
  const d = describeDeadlines(p.clocks, p.now);
  const label = p.title?.trim() || "an edit request";
  const inner = [
    eyebrow("Editing marketplace"),
    heading("The job is yours"),
    para(`Hi ${escapeHtml(firstName(p.editorName))},`),
    para(
      `You claimed <strong style="color:${EMAIL_BRAND.ink};">${jobLabel(p.title)}</strong> for ${escapeHtml(p.creatorName ?? "a Ripple creator")}. Nobody else can take it now.`,
    ),
    para(escapeHtml(d.sentence)),
    p.assetCount > 0
      ? para(
          `${p.assetCount} ingredient file${p.assetCount === 1 ? "" : "s"} came with it. Download them from the job on your marketplace board.`,
        )
      : para(
          "No ingredient files came with this one, so work from the reference video on the job.",
        ),
    typeof p.activeClaims === "number"
      ? para(
          `Active jobs: ${p.activeClaims} of ${p.maxActiveClaims} allowed.` +
            (p.activeClaims >= p.maxActiveClaims
              ? " That's your limit: deliver one to free a slot."
              : ""),
        )
      : "",
    emailButton(link(p.marketplacePath), "Open the job"),
    editorFootnote(false),
  ].join("");
  return { subject: `You claimed “${label}”`, html: emailShell(inner) };
}

export type EditorClaimReturnedCause =
  | "CLOCK"
  | "CREATOR_REPOOL"
  | "CREATOR_REFUND"
  | "VOLUNTARY"
  | "ADMIN";

export interface EditorClaimReturnedEmail {
  editorName: string | null;
  title: string | null;
  /** TRUE ⇒ the request was cancelled outright, not re-offered. */
  cancelled: boolean;
  /** Why the editor lost the claim. Defaults to the clock running out. */
  cause?: EditorClaimReturnedCause;
  /** Display amount forfeited, e.g. `"3.50"`. Always stated. */
  forfeitedCredits?: string;
  marketplacePath: string;
}

/**
 * ⚠️ THE MESSAGE THAT DID NOT EXIST IN ANY TRANSPORT.
 *
 * When the Q14 sweep takes an abandoned claim back, `sweepAbandonedClaims` told
 * the CREATOR (`notifyCreatorRequestReturnedToPool`) and re-offered the job to
 * the POOL — and said nothing at all to the editor whose job it was. From their
 * seat the row simply disappeared. An editor who was mid-edit and missed the
 * deadline by an hour has to be told, both so they stop working on something
 * that is no longer theirs and so a missed deadline is a visible event rather
 * than a silent one.
 */
export function buildEditorClaimReturnedEmail(
  p: EditorClaimReturnedEmail,
): MarketplaceEmail {
  const label = p.title?.trim() || "an edit request";
  const cause = p.cause ?? "CLOCK";
  const pay = p.forfeitedCredits ? `$${p.forfeitedCredits}` : "$3.50";
  const headingText =
    cause === "VOLUNTARY"
      ? "You handed this job back"
      : cause === "CREATOR_REFUND"
        ? "The creator cancelled this job"
        : cause === "CREATOR_REPOOL"
          ? "The creator sent this job back to the pool"
          : cause === "ADMIN"
            ? "Ripple took this job back"
            : "Your claim expired";
  const why =
    cause === "VOLUNTARY"
      ? `You released <strong style="color:${EMAIL_BRAND.ink};">${jobLabel(p.title)}</strong> back to the pool.`
      : cause === "CREATOR_REFUND"
        ? `The creator cancelled <strong style="color:${EMAIL_BRAND.ink};">${jobLabel(p.title)}</strong> after you missed the deadline.`
        : cause === "CREATOR_REPOOL"
          ? `The creator sent <strong style="color:${EMAIL_BRAND.ink};">${jobLabel(p.title)}</strong> back to the pool after you missed the deadline.`
          : cause === "ADMIN"
            ? `Ripple sent <strong style="color:${EMAIL_BRAND.ink};">${jobLabel(p.title)}</strong> back to the pool after you flagged a revision.`
            : `The delivery window on <strong style="color:${EMAIL_BRAND.ink};">${jobLabel(p.title)}</strong> ran out before a cut came back, so it is no longer yours.`;
  const next =
    cause === "VOLUNTARY"
      ? "Another editor can pick it up. You keep no claim on it."
      : p.cancelled
        ? "It had already been re-offered once, so it has now been cancelled and the creator refunded. There is nothing further to deliver."
        : "It has gone back into the pool for another editor to pick up. If you still want it, you can claim it again, but so can anyone else.";
  const inner = [
    eyebrow("Editing marketplace", EMAIL_BRAND.warning),
    heading(headingText),
    para(`Hi ${escapeHtml(firstName(p.editorName))},`),
    para(why),
    para(
      `You forfeit <strong style="color:${EMAIL_BRAND.ink};">${pay}</strong> of pay on this job.`,
    ),
    para(next),
    para("This also frees one of your active job slots."),
    emailButton(link(p.marketplacePath), "Open the marketplace"),
    editorFootnote(false),
  ].join("");
  return {
    subject:
      cause === "VOLUNTARY"
        ? `You handed “${label}” back — ${pay} forfeited`
        : cause === "CREATOR_REFUND"
          ? `“${label}” was cancelled — ${pay} forfeited`
          : cause === "CREATOR_REPOOL" || cause === "ADMIN"
            ? `“${label}” went back to the pool — ${pay} forfeited`
            : p.cancelled
              ? `“${label}” was cancelled: the delivery window ran out`
              : `“${label}” went back to the pool`,
    html: emailShell(inner),
  };
}

export interface EditorRevisionRequestedEmail {
  editorName: string | null;
  creatorName: string | null;
  title: string | null;
  /** 1-based round this feedback opened. */
  revisionNumber: number;
  /** The creator's own words. Rendered verbatim, escaped. */
  note: string;
  /** When round N is due back, or null if no deadline was set. */
  deliveryDeadlineAt: Date | null;
  marketplacePath: string;
}

/**
 * "THE CREATOR ASKED FOR CHANGES" — the remake alert (owner, 2026-08-14:
 * *"revisions dont cost money for editors so yes unlimited free revisions"*).
 *
 * ⚠️ THIS FOLLOWS THE CLAIM-CONFIRMED PRECEDENT, NOT THE NEW-JOB ONE, AND THE
 * DISTINCTION IS NOT COSMETIC. `EditorProfile.emailOnNewJobs` gates exactly one
 * thing — `sendEditorJobAvailableEmail`, the fan-out advertising work an editor
 * has NOT taken. This is a 1:1 message about a job they already hold and are
 * still on the hook for, which is the same category as "you claimed this" and
 * "your claim expired", neither of which consults that opt-out. Gating a remake
 * request on a new-job preference would let an editor silently opt out of being
 * told their delivered work was rejected, while the clock on it kept running.
 *
 * ⚠️ IT SAYS THE ROUND IS FREE, PLAINLY. The editor is paid once per job no
 * matter how many rounds (`EditorEarning.editRequestId` is @unique), and an
 * editor who discovers that on round four rather than round one has every right
 * to feel misled. Saying it in the message is the honest version of a fact the
 * schema already enforces.
 *
 * ⚠️ AND IT NEVER IMPLIES A CAP. No "revision 2 of 3", no "final round" — the
 * count is stated as a plain ordinal because there is no maximum to compare it
 * against.
 */
export function buildEditorRevisionRequestedEmail(
  p: EditorRevisionRequestedEmail,
): MarketplaceEmail {
  const label = p.title?.trim() || "an edit request";
  const due = p.deliveryDeadlineAt
    ? `Round ${p.revisionNumber} is due back by ${formatInstantUtc(p.deliveryDeadlineAt)}.`
    : `Round ${p.revisionNumber} has no deadline set.`;
  const inner = [
    eyebrow("Editing marketplace", EMAIL_BRAND.warning),
    heading("Changes requested"),
    para(`Hi ${escapeHtml(firstName(p.editorName))},`),
    para(
      `${escapeHtml(p.creatorName ?? "The creator")} looked at your cut of <strong style="color:${EMAIL_BRAND.ink};">${jobLabel(p.title)}</strong> and asked for changes. The job is still yours: it has gone back to in-progress with you, not into the pool.`,
    ),
    para("What they asked for:"),
    // The creator's verbatim words, set apart so they cannot be mistaken for
    // Ripple's copy. Escaped: this is untrusted creator input in an HTML email.
    `<blockquote style="margin:0 0 16px 0;padding:12px 16px;border-left:3px solid ${EMAIL_BRAND.warning};color:${EMAIL_BRAND.ink};">${escapeHtml(p.note)}</blockquote>`,
    para(escapeHtml(due)),
    para(
      "Revisions are free: you are paid once for this job, and asking for changes does not change what you earn on it.",
    ),
    emailButton(link(p.marketplacePath), "Open the job"),
    editorFootnote(false),
  ].join("");
  return {
    subject: `Changes requested on “${label}”`,
    html: emailShell(inner),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// CREATOR-FACING
// ═══════════════════════════════════════════════════════════════════════════

export interface CreatorRequestClaimedEmail {
  creatorName: string | null;
  title: string | null;
  editorName: string | null;
  clocks: JobClocks;
  linkPath: string;
  now: Date;
  /**
   * Credits this job actually took. The "your credits go back" sentence is
   * rendered ONLY when this is above 0: editing is included in Pro and Max, so
   * most requests moved no money and the sentence would be false for them.
   */
  creditsCharged?: number;
}

/**
 * "AN EDITOR PICKED UP YOUR REQUEST" — also new in every transport.
 *
 * The creator paid 4 credits and then heard nothing until delivery. The gap
 * between "submitted" and "delivered" is up to 24h of claim window plus 72h of
 * editing; a creator with no signal in that gap cannot tell a working
 * marketplace from a broken one, and the ONE thing that resolves it is "someone
 * took it, and here is when it is due".
 */
export function buildCreatorRequestClaimedEmail(
  p: CreatorRequestClaimedEmail,
): MarketplaceEmail {
  const d = describeDeadlines(p.clocks, p.now);
  const inner = [
    eyebrow("Editing"),
    heading("An editor picked up your request"),
    para(`Hi ${escapeHtml(firstName(p.creatorName))},`),
    para(
      `<strong style="color:${EMAIL_BRAND.ink};">${jobLabel(p.title)}</strong> has been claimed by ${escapeHtml(p.editorName ?? "a Ripple editor")} and is being worked on now.`,
    ),
    para(escapeHtml(d.sentence)),
    para(
      (p.creditsCharged ?? 0) > 0
        ? "If it doesn't come back in time, we return it to the pool automatically and tell you, and if nobody else takes it, your credits go back."
        : "If it doesn't come back in time, we return it to the pool automatically and tell you.",
    ),
    emailButton(link(p.linkPath), "View the request"),
    creatorFootnote(),
  ].join("");
  return { subject: "An editor picked up your edit request", html: emailShell(inner) };
}

export interface CreatorRequestDeliveredEmail {
  creatorName: string | null;
  title: string | null;
  editorName: string | null;
  deliveryNote: string | null;
  scheduledAt?: Date | null;
  linkPath: string;
  now: Date;
}

/**
 * THE ONE THE OWNER NAMED EXPLICITLY: *"is there notifications for editing job
 * finished for the creator to their email."*
 *
 * Carries the delivery NOTE verbatim (escaped). The editor wrote it for the
 * creator and it is usually the difference between "a file arrived" and "here
 * are two hook options, I used the second".
 */
export function buildCreatorRequestDeliveredEmail(
  p: CreatorRequestDeliveredEmail,
): MarketplaceEmail {
  const sched = validDate(p.scheduledAt);
  const late = sched !== null && sched.getTime() < p.now.getTime();
  const inner = [
    eyebrow("Editing", EMAIL_BRAND.success),
    heading("Your edited video is ready"),
    para(`Hi ${escapeHtml(firstName(p.creatorName))},`),
    para(
      `${escapeHtml(p.editorName ?? "Your editor")} delivered <strong style="color:${EMAIL_BRAND.ink};">${jobLabel(p.title)}</strong>. It's waiting on the post.`,
    ),
    p.deliveryNote?.trim()
      ? `<div style="border-left:3px solid ${EMAIL_BRAND.border};padding:2px 0 2px 14px;margin:0 0 16px;">
           <div style="font-size:12px;letter-spacing:1px;text-transform:uppercase;color:${EMAIL_BRAND.faint};margin-bottom:4px;">Note from your editor</div>
           <div style="font-size:15px;color:${EMAIL_BRAND.body};line-height:1.55;white-space:pre-wrap;">${escapeHtml(p.deliveryNote.trim())}</div>
         </div>`
      : "",
    sched
      ? para(
          late
            ? `This one was scheduled for ${escapeHtml(formatInstantUtc(sched))}, which has already passed: the post was held rather than published without the edit, so pick a new time when you add the cut.`
            : `You have this scheduled for ${escapeHtml(formatInstantUtc(sched))}, so there's still time to get it on the post.`,
        )
      : "",
    emailButton(link(p.linkPath), "Watch the edit"),
    creatorFootnote(),
  ].join("");
  return { subject: "Your edited video is ready", html: emailShell(inner) };
}

export interface CreatorRequestReturnedEmail {
  creatorName: string | null;
  title: string | null;
  linkPath: string;
  /** See {@link CreatorRequestClaimedEmail.creditsCharged}: the credit sentences need > 0. */
  creditsCharged?: number;
}

export function buildCreatorRequestReturnedEmail(
  p: CreatorRequestReturnedEmail,
): MarketplaceEmail {
  const inner = [
    eyebrow("Editing", EMAIL_BRAND.warning),
    heading("Your edit request is back in the pool"),
    para(`Hi ${escapeHtml(firstName(p.creatorName))},`),
    para(
      `The editor who claimed <strong style="color:${EMAIL_BRAND.ink};">${jobLabel(p.title)}</strong> didn't deliver in time, so it's been reopened for another editor to pick up.`,
    ),
    para(
      (p.creditsCharged ?? 0) > 0
        ? "<strong>You were not charged again.</strong> If nobody claims it this time round, it's cancelled and your credits go back automatically."
        : "If nobody claims it this time round, it's cancelled.",
    ),
    emailButton(link(p.linkPath), "View the request"),
    creatorFootnote(),
  ].join("");
  return {
    subject: "Your edit request is back in the pool",
    html: emailShell(inner),
  };
}

/**
 * WHY an edit request ended cancelled-and-refunded.
 *
 * ⚠️ `CREATOR` IS A THIRD CAUSE, NOT A RESKIN OF A TIMEOUT (2026-08-15). A
 * creator withdrawing their own unclaimed request
 * (`cancelEditRequestByCreator`) refunds exactly like the two Q14 timeouts and
 * was, until now, the only one of the three that told them NOTHING — no bell
 * row, no email. Filing it under `CLAIM_TIMEOUT` would have been the cheap fix
 * and would have mailed a creator "no editor picked this up in time" about a
 * job they cancelled themselves thirty seconds earlier.
 */
export type CreatorRequestCancelledCause =
  | "CLAIM_TIMEOUT"
  | "DELIVERY_TIMEOUT"
  | "CREATOR";

export interface CreatorRequestCancelledEmail {
  creatorName: string | null;
  title: string | null;
  refundedCredits: number;
  cause: CreatorRequestCancelledCause;
  linkPath: string;
}

/**
 * ⚠️ THE THREE OUTCOMES GET DIFFERENT COPY, exactly as the in-app notification
 * does. "Nobody wanted it", "somebody took it and vanished" and "you took it
 * back" lead a creator to three different next actions, and flattening them
 * into one "cancelled" is the mistake lib/editor/notifications.ts calls out by
 * name.
 *
 * The CREATOR arm is a RECEIPT, not an apology: they know why it was cancelled,
 * so the only fact this message carries that they do not already have is the
 * money one — which is precisely why it exists.
 */
export function buildCreatorRequestCancelledEmail(
  p: CreatorRequestCancelledEmail,
): MarketplaceEmail {
  // The refund paragraph exists only when money moved. At 0 there is nothing
  // to report, and saying "nothing was charged" is a sentence about credits
  // the creator never saw.
  const refund =
    p.refundedCredits > 0
      ? `<strong style="color:${EMAIL_BRAND.ink};">${p.refundedCredits} credit${p.refundedCredits === 1 ? "" : "s"}</strong> went straight back to your balance.`
      : null;
  const delivery = p.cause === "DELIVERY_TIMEOUT";
  const byCreator = p.cause === "CREATOR";
  const title = byCreator
    ? refund
      ? "Edit request withdrawn, and refunded"
      : "Edit request withdrawn"
    : delivery
      ? "Edit request cancelled: the editor didn't deliver"
      : "Edit request cancelled: nobody claimed it";
  const inner = [
    eyebrow("Editing", byCreator ? EMAIL_BRAND.accent : EMAIL_BRAND.danger),
    heading(title),
    para(`Hi ${escapeHtml(firstName(p.creatorName))},`),
    para(
      byCreator
        ? `You withdrew <strong style="color:${EMAIL_BRAND.ink};">${jobLabel(p.title)}</strong> before any editor claimed it, so nobody worked on it and nothing is owed.`
        : delivery
          ? `An editor claimed <strong style="color:${EMAIL_BRAND.ink};">${jobLabel(p.title)}</strong> and the delivery window ran out before a cut came back. It had already been re-offered once, so it's now cancelled.`
          : `<strong style="color:${EMAIL_BRAND.ink};">${jobLabel(p.title)}</strong> sat in the pool until its claim window ran out and no editor took it.`,
    ),
    refund ? para(refund) : "",
    para(
      byCreator
        ? "This is just your receipt — there is nothing for you to do. Send the clips again whenever you are ready."
        : delivery
          ? "You can raise it again whenever you like: it goes back to the front of an empty queue rather than behind the editor who dropped it."
          : "Raising it again with a shorter brief, or fewer ingredients, usually gets it claimed faster.",
    ),
    emailButton(link(p.linkPath), byCreator ? "Open your editing queue" : "Raise it again"),
    creatorFootnote(),
  ].join("");
  return { subject: title, html: emailShell(inner) };
}

export interface CreatorPostHeldEmail {
  creatorName: string | null;
  gateLabel: string;
  gateExplanation: string;
  linkPath: string;
}

/**
 * A Title-Case label reused mid-sentence ("…because waiting on the editor").
 *
 * ⚠️ ONLY THE FIRST CHARACTER IS LOWERED, and that is the whole point.
 * `.toLowerCase()` was safe for exactly as long as every hold label was made of
 * common nouns ("Waiting on the editor", "Waiting on approval"). The 2026-09-05
 * review MEASURED what happened when the Ripple-pool hold added the first label
 * carrying a proper noun: the subject became "Post on hold: waiting on ripple
 * editors" and the body "…because waiting on ripple editors" — Ripple's own
 * transactional email lower-casing Ripple's name, on the primary creator-facing
 * channel for a hold. `lib/posts/editor-hold.ts` had already written the rule
 * ("A LITERAL, not `label.toLowerCase()` — that would print 'ripple'") for the
 * in-app title; the email is where it was not applied.
 */
function midSentence(label: string): string {
  return label.charAt(0).toLowerCase() + label.slice(1);
}

/**
 * THE PUBLISH HOLD. A post that silently fails to publish is indistinguishable
 * from a post that vanished, and the creator's next move depends entirely on
 * WHICH gate is blocking — so the gate's own label and explanation are carried
 * verbatim from lib/posts/edit-gates.ts rather than paraphrased here.
 */
export function buildCreatorPostHeldEmail(p: CreatorPostHeldEmail): MarketplaceEmail {
  const inner = [
    eyebrow("Posting", EMAIL_BRAND.warning),
    heading("Your post is on hold"),
    para(`Hi ${escapeHtml(firstName(p.creatorName))},`),
    para(
      `It reached its scheduled time but didn't go out, because <strong style="color:${EMAIL_BRAND.ink};">${escapeHtml(midSentence(p.gateLabel))}</strong>.`,
    ),
    para(escapeHtml(p.gateExplanation)),
    para(
      "Nothing was published and nothing was lost: the post is waiting for you.",
    ),
    emailButton(link(p.linkPath), "Open the post"),
    creatorFootnote(),
  ].join("");
  return {
    subject: `Post on hold: ${midSentence(p.gateLabel)}`,
    html: emailShell(inner),
  };
}

export interface CreatorPostRescheduleEmail {
  creatorName: string | null;
  explanation: string;
  linkPath: string;
}

export function buildCreatorPostRescheduleEmail(
  p: CreatorPostRescheduleEmail,
): MarketplaceEmail {
  const inner = [
    eyebrow("Posting"),
    heading("Your edited post needs a new time"),
    para(`Hi ${escapeHtml(firstName(p.creatorName))},`),
    para(escapeHtml(p.explanation)),
    para(
      "We deliberately don't auto-publish a post whose time has already passed (posting a 9am video at 4pm is its own problem), so the call is yours.",
    ),
    emailButton(link(p.linkPath), "Pick a new time"),
    creatorFootnote(),
  ].join("");
  return {
    subject: "Your edited post needs a new time",
    html: emailShell(inner),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// EDITOR-FACING — WITHDRAWALS + APPROVAL
// ═══════════════════════════════════════════════════════════════════════════

export interface EditorWithdrawalSettledEmail {
  editorName: string | null;
  amountCents: number;
  earningsPath: string;
}

/**
 * ═══ COPY HONESTY — NON-NEGOTIABLE ═══════════════════════════════════════
 * `EDITOR_PAYOUTS_ENABLED = false`. This is a MANUAL, no-SLA, hand-paid
 * request (lib/editor/withdrawal.ts's header). "Paid" here means a human sent
 * it by hand and marked it done — never "processing", "on its way", an ETA,
 * or "your payout will arrive". See `components/editor/EditorEarningsView.tsx`
 * lines 10-15 for the register this has to match.
 */
export function buildEditorWithdrawalSettledEmail(
  p: EditorWithdrawalSettledEmail,
): MarketplaceEmail {
  const amount = formatCredits(p.amountCents);
  const inner = [
    eyebrow("Payouts", EMAIL_BRAND.success),
    heading("Your withdrawal was paid"),
    para(`Hi ${escapeHtml(firstName(p.editorName))},`),
    para(
      `Ripple paid your <strong style="color:${EMAIL_BRAND.ink};">$${amount}</strong> withdrawal to your PayPal, by hand, and it's now marked paid. There's nothing further for you to do.`,
    ),
    emailButton(link(p.earningsPath), "View your earnings"),
    editorFootnote(false),
  ].join("");
  return { subject: "Your withdrawal was paid", html: emailShell(inner) };
}

export interface EditorWithdrawalCancelledEmail {
  editorName: string | null;
  amountCents: number;
  /** The owner's free-text reason, if he gave one. Carried verbatim (escaped). */
  cancelReason: string | null;
  earningsPath: string;
}

/**
 * Same copy-honesty rule as the settled email, in the opposite direction:
 * nothing here implies a payment ever went out. The amount is simply released
 * back to the editor's available balance.
 */
export function buildEditorWithdrawalCancelledEmail(
  p: EditorWithdrawalCancelledEmail,
): MarketplaceEmail {
  const amount = formatCredits(p.amountCents);
  const reason = p.cancelReason?.trim();
  const inner = [
    eyebrow("Payouts", EMAIL_BRAND.warning),
    heading("Your withdrawal was cancelled"),
    para(`Hi ${escapeHtml(firstName(p.editorName))},`),
    para(
      `Your <strong style="color:${EMAIL_BRAND.ink};">$${amount}</strong> withdrawal request was cancelled. The full amount is available to withdraw again.`,
    ),
    reason
      ? `<div style="border-left:3px solid ${EMAIL_BRAND.border};padding:2px 0 2px 14px;margin:0 0 16px;">
           <div style="font-size:12px;letter-spacing:1px;text-transform:uppercase;color:${EMAIL_BRAND.faint};margin-bottom:4px;">Reason</div>
           <div style="font-size:15px;color:${EMAIL_BRAND.body};line-height:1.55;white-space:pre-wrap;">${escapeHtml(reason)}</div>
         </div>`
      : "",
    emailButton(link(p.earningsPath), "View your earnings"),
    editorFootnote(false),
  ].join("");
  return { subject: "Your withdrawal was cancelled", html: emailShell(inner) };
}

export interface EditorApplicationApprovedEmail {
  name: string | null;
  marketplacePath: string;
  /** Where the remaining setup steps live. See the copy rule below. */
  onboardingPath: string;
}

/**
 * THE EMAIL THAT DID NOT EXIST. `provisionMarketplaceEditor`
 * (lib/editor/provisioning.ts) sent nothing on approval, so an applicant had
 * to keep re-checking `/become-editor`. Sent from the ADMIN ROUTE, never from
 * inside `provisionMarketplaceEditor` itself — that function reads only
 * `{id}` and is not transactional, so it has no email/name to send with.
 *
 * Deliberately generic enough for BOTH provisioning paths (a self-serve
 * applicant being approved, or an admin granting editor status directly):
 * "approved" is true either way, and the two paths already collapse to one
 * write (`provisionMarketplaceEditor`'s own docblock).
 *
 * ═══ ⛔ IT MUST NOT SAY "YOU CAN CLAIM JOBS NOW" ═══════════════════════════
 * Approval is NOT the last gate. `EDITOR_ONBOARDING_BLOCKS_CLAIMING` is
 * `true` (lib/editor/onboarding.ts:32), so `acceptEditTask` refuses the claim
 * CAS until `isEditorOnboardingComplete` passes (lib/editor/pool.ts:270-279) —
 * which today already requires the PayPal payout email AND the tax form, and
 * requires the Discord link too the moment the bot is configured
 * (lib/editor/onboarding-roadmap-shared.ts). An approved editor who is told
 * they can start claiming, clicks Claim, and is refused learns that the first
 * thing Ripple told them was wrong. So this email names the setup instead of
 * promising the pool, and the button goes to the roadmap.
 */
export function buildEditorApplicationApprovedEmail(
  p: EditorApplicationApprovedEmail,
): MarketplaceEmail {
  const inner = [
    eyebrow("Editing marketplace"),
    heading("You're approved to edit on Ripple"),
    para(`Hi ${escapeHtml(firstName(p.name))},`),
    para(
      "You're now an approved editor in the Ripple editing marketplace. There are a couple of setup steps left before you can claim your first job: add the PayPal address you want to be paid at, and file your tax form.",
    ),
    para(
      "Finish those and the job pool opens up. Everything is on your editor dashboard.",
    ),
    emailButton(link(p.onboardingPath), "Finish your setup"),
    editorFootnote(false),
  ].join("");
  return { subject: "You're approved to edit on Ripple", html: emailShell(inner) };
}
