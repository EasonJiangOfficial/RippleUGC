"use client";

/**
 * THE DOSSIER — the rendering half of /review/[token], the anonymous public
 * brand review page.
 *
 * WHO READS IT: a brand or client the creator sent a link to. They are outside
 * the product, have no account, and may never see Ripple again. Their entire
 * job is one confident decision: approve this video, or deny it.
 *
 * THE THESIS: the page is a case file handed to a decision-maker. The ask is
 * stamped at the top at display scale, the four facts that BOUND the decision
 * sit on a ledger strip directly under it, and then the evidence — the
 * submission, and when there is one the reference video it was modelled on —
 * under matching exhibit rules. Structure is carried by hairline rules and
 * inverted ground, never by five identical rounded cards, which is what made
 * the previous page read flat.
 *
 * THE DECISION IS PINNED AT EVERY WIDTH. That is the one change from the
 * candidate this grew out of, and it is the whole point: the buttons live in a
 * fixed bar carrying the consequence sentence, so a reviewer never scrolls
 * hunting for the only two controls the page exists for. The candidate pinned
 * it on phones only, which left desktop — the widest, most comfortable
 * viewport — with Approve about 800px below the fold and no way to reach it
 * without leaving the evidence behind.
 *
 * WHY THIS PAGE MAY LOOK LIKE THIS AND NO OTHER MAY. The product is
 * deliberately minimal and Linear-faithful, and `__tests__/design/
 * interaction-contract.test.ts` exempts exactly this route: "the brand's
 * public link page: a standalone, deliberately un-themed surface outside the
 * app shell." It is the one page an external person sees. Do not copy this
 * treatment into the app.
 *
 * PRIVACY: everything rendered here comes off `PublicReviewView`, which is
 * built by one allowlist-only mapper (lib/review-link/public-view.ts) pinned
 * by an exact-object-equality test. Platform ENUMS only, never a connected
 * account handle; display names only, never an email; no raw PostStatus, no
 * ids, no money, no brand-internal notes.
 */

import { useMemo, useState } from "react";
import Link from "next/link";
import { formatReferenceMetric } from "@/lib/planner/reference-video";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import type { PublicReviewView } from "@/lib/review-link/types";

const PLATFORM_LABEL: Record<string, string> = {
  INSTAGRAM: "Instagram",
  TIKTOK: "TikTok",
  YOUTUBE: "YouTube",
};

/**
 * Deterministic across server render and hydration: a fixed locale and a
 * fixed zone, so the markup cannot differ between the two passes. The zone is
 * spelled out in the label rather than silently assumed.
 */
function fmtDate(iso: string | null, withTime: boolean): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("en-GB", {
    weekday: withTime ? "short" : undefined,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: withTime ? "2-digit" : undefined,
    minute: withTime ? "2-digit" : undefined,
    timeZone: "UTC",
    hour12: false,
  }).format(d);
}

/** The stamp at the top. Two short words beat one long one at display scale. */
export function verdict(
  status: PublicReviewView["status"],
): readonly [string, string?] {
  switch (status) {
    case "PENDING":
      return ["Decision", "required"];
    case "APPROVED":
      return ["Approved"];
    case "DENIED":
      return ["Denied"];
    case "ALREADY_PUBLISHED":
      return ["Already", "live"];
    case "CHANGES_REQUESTED":
      return ["Notes", "sent"];
    case "CLOSED":
      return ["File", "closed"];
    default:
      return ["No action", "needed"];
  }
}

/** What section 03 says once the answer is in. Never a repeat of the lede. */
function settled(status: PublicReviewView["status"]): string {
  switch (status) {
    case "APPROVED":
      return "Answered through this link. The record is closed and the creator has been told.";
    case "DENIED":
      return "Answered through this link. The video will not be published.";
    case "CHANGES_REQUESTED":
      return "Answered through this link. Your notes went to the creator.";
    case "ALREADY_PUBLISHED":
      return "Nothing was asked of you. The video went out before this file was opened.";
    case "CLOSED":
      return "This file is closed. No answer is being asked for.";
    default:
      return "No answer was ever needed. This UGC deal publishes without review.";
  }
}

function lede(review: PublicReviewView): string {
  const who = review.creatorName ?? "A creator";
  const where = review.campaignName ? ` for ${review.campaignName}` : "";
  switch (review.status) {
    case "PENDING":
      return `${who} submitted one video${where}. Everything you need to judge it is on this page, and the two answers stay with you as you read.`;
    case "APPROVED":
      return `You approved this video${where}. The creator has been told and nothing else is needed from you.`;
    case "DENIED":
      return `This video was denied and will not be published. ${who} has been told.`;
    case "ALREADY_PUBLISHED":
      return `This video is already live on the creator's account, so there is no decision left to make. The file is here for reference.`;
    case "CHANGES_REQUESTED":
      return `Your notes went to ${who}. Nothing else is needed from you right now.`;
    case "CLOSED":
      return `This video is no longer awaiting review. The file is here for reference.`;
    default:
      return `This video did not require review before publishing, so there is nothing needed from you.`;
  }
}

/** One injected stylesheet, shared by the file and the notice screens. */
function DossierStyles() {
  return <style dangerouslySetInnerHTML={{ __html: CSS }} />;
}

/** The wordmark + brand-contact row. Present on EVERY state of this route. */
function DossierTopbar() {
  return (
    <div className="dsr-topbar">
      <Link href="/" aria-label="Ripple home" className="dsr-mark">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo-white.webp" alt="" width={1353} height={341} />
      </Link>
      <Link href="/register/brand" className="dsr-contact">
        Contact for brands
      </Link>
    </div>
  );
}

/**
 * Every NON-file screen: loading, and the four dead-link outcomes.
 *
 * It is the masthead and nothing else — same inverted ground, same display
 * ramp, same lede column. A person holding a dead link lands somewhere that
 * plainly belongs to the same page they were sent, and can still tell WHICH
 * kind of dead it is from the two words stamped across it, which is the whole
 * reason these screens were split apart in the first place.
 */
export function DossierNotice({
  line1,
  line2,
  body,
  children,
}: {
  line1: string;
  line2?: string;
  body?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="dsr-root dsr-notice" data-pending="0">
      <DossierStyles />
      <header className="dsr-masthead dsr-masthead-tall">
        <div className="dsr-wrap">
          <DossierTopbar />
          <p className="dsr-eyebrow dsr-rise" style={{ animationDelay: "40ms" }}>
            Review file
          </p>
          {/* The two words are separate blocks so the second can be indented.
              That leaves the accessible name as one run-together token
              ("Decisionrequired"), so the label spells it properly. */}
          <h1 className="dsr-display" aria-label={[line1, line2].filter(Boolean).join(" ")}>
            <span className="dsr-rise" style={{ animationDelay: "90ms" }}>
              {line1}
            </span>
            {line2 && (
              <span className="dsr-rise" style={{ animationDelay: "170ms" }}>
                {line2}
              </span>
            )}
          </h1>
          {body && (
            <p className="dsr-lede dsr-rise" style={{ animationDelay: "250ms" }}>
              {body}
            </p>
          )}
          {children}
        </div>
      </header>
    </div>
  );
}

export interface DossierReviewProps {
  readonly review: PublicReviewView;
  /**
   * Fires with the reviewer's optional note. Optional so the visual harness
   * (/review/harness/dossier) can render every state without a button on a
   * screenshot ever being able to approve a real post.
   */
  readonly onDecide?: (action: "approve" | "deny", feedback: string) => void;
  readonly submitting?: boolean;
  readonly actionError?: string | null;
}

export function DossierReview({
  review,
  onDecide,
  submitting = false,
  actionError = null,
}: DossierReviewProps) {
  const [feedback, setFeedback] = useState("");
  const isPending = review.status === "PENDING";
  /**
   * Recon defect (a): the live page shows Approve next to a player that
   * cannot load. A reviewer must not be able to sign off on a video they have
   * not watched, so Approve is withheld and says why. Deny stays available —
   * "I cannot see it" is a legitimate reason to refuse.
   */
  const videoPlayable = Boolean(review.videoUrl);
  const canApprove = isPending && videoPlayable && !submitting;

  const [line1, line2] = verdict(review.status);
  /**
   * The publish moment, or null when there is nothing honest to print.
   *
   * A PENDING post whose scheduled time has already passed publishes as soon
   * as it is approved — the queue does not wait for a date that is gone. So
   * the date is DROPPED rather than printed: telling a reviewer on 23 August
   * that approving publishes the video on 20 August is worse than saying
   * nothing. `whenPhrase` below carries the truthful sentence instead.
   *
   * Computed on the client, which is safe here: this branch renders only after
   * the fetch resolves in an effect, so the server never renders it and there
   * is no markup for a clock to disagree with.
   */
  const publishAt = useMemo(() => {
    if (!review.scheduledAt) return null;
    const t = new Date(review.scheduledAt).getTime();
    if (Number.isNaN(t) || t <= Date.now()) return null;
    return fmtDate(review.scheduledAt, true);
  }, [review.scheduledAt]);
  /** How the buttons and the ledger both refer to that moment. */
  const whenPhrase = publishAt ? `on ${publishAt}` : "as soon as you approve it";
  const expiresOn = useMemo(
    () => fmtDate(review.expiresAt, false),
    [review.expiresAt],
  );
  const channels = review.platforms.length
    ? review.platforms.map((p) => PLATFORM_LABEL[p] ?? p).join(", ")
    : null;
  /** Named only when we actually know where it goes — never "to Not set". */
  const destination = channels ? ` to ${channels}` : "";

  const ledger: readonly [string, string, string?][] = [
    [
      "Publishes",
      publishAt ?? (isPending ? "On approval" : "Not scheduled"),
      publishAt ? "UTC" : undefined,
    ],
    [
      "Channels",
      channels ?? "Not set",
      review.platforms.length > 1 ? "simultaneous" : undefined,
    ],
    [
      "Reference",
      review.reference ? "Attached" : "None",
      review.reference?.platform
        ? (PLATFORM_LABEL[review.reference.platform] ?? review.reference.platform)
        : undefined,
    ],
    /* Carries BOTH halves of what the old footer hint said, permanently and
       in the open rather than behind a hover: when the link dies, and that
       whoever holds it can act. A stranger should not have to discover that. */
    [
      "This link expires",
      expiresOn ?? "Unknown",
      isPending ? "anyone holding it can answer" : "anyone holding it can watch",
    ],
  ];

  const views = formatReferenceMetric(review.reference?.viewCount ?? null);
  const likes = formatReferenceMetric(review.reference?.likeCount ?? null);
  const comments = formatReferenceMetric(review.reference?.commentCount ?? null);
  const hasStats = Boolean(views || likes || comments);

  return (
    <div className="dsr-root" data-pending={isPending ? "1" : "0"}>
      <DossierStyles />

      {/* ── MASTHEAD ─────────────────────────────────────────────────────
          Inverted ground in BOTH themes. Stark contrast used as structure:
          this block is the ask, everything below it is the evidence. */}
      <header className="dsr-masthead">
        <div className="dsr-wrap">
          <DossierTopbar />

          <p className="dsr-eyebrow dsr-rise" style={{ animationDelay: "40ms" }}>
            Review file
            {review.campaignName ? ` · ${review.campaignName}` : ""}
          </p>

          {/* STATEMENT MOMENT 1 — the ask, at display scale. */}
          {/* The two words are separate blocks so the second can be indented.
              That leaves the accessible name as one run-together token
              ("Decisionrequired"), so the label spells it properly. */}
          <h1 className="dsr-display" aria-label={[line1, line2].filter(Boolean).join(" ")}>
            <span className="dsr-rise" style={{ animationDelay: "90ms" }}>
              {line1}
            </span>
            {line2 && (
              <span className="dsr-rise" style={{ animationDelay: "170ms" }}>
                {line2}
              </span>
            )}
          </h1>

          <p className="dsr-lede dsr-rise" style={{ animationDelay: "250ms" }}>
            {lede(review)}
          </p>

          {/* STATEMENT MOMENT 2 — the ledger: the four facts that bound the
              decision, above the fold, in one ruled strip. */}
          <dl className="dsr-ledger">
            {ledger.map(([k, v, note], i) => (
              <div
                key={k}
                className="dsr-cell dsr-rise"
                style={{ animationDelay: `${320 + i * 60}ms` }}
              >
                <dt className="dsr-cell-k">{k}</dt>
                <dd className="dsr-cell-v">{v}</dd>
                {note && <p className="dsr-cell-n">{note}</p>}
              </div>
            ))}
          </dl>
        </div>
      </header>

      <main className="dsr-wrap dsr-body">
        {/* ── EXHIBIT A — the submission ──────────────────────────────── */}
        <div className="dsr-exhibit-col">
          <div className="dsr-exhibit dsr-exhibit-in">
            <p className="dsr-label dsr-on-panel">
              <span>Exhibit A</span>
              <span>The submission</span>
            </p>
            {review.videoUrl ? (
              <video
                key={review.videoUrl}
                src={review.videoUrl}
                poster={review.thumbnailUrl ?? undefined}
                controls
                playsInline
                preload="metadata"
                className="dsr-video"
              />
            ) : (
              <div className="dsr-video dsr-video-dead">
                <p>
                  This video will not play. Nothing is wrong with your link.
                  The file itself is unavailable.
                </p>
              </div>
            )}
            <p className="dsr-exhibit-meta">
              Submitted by {review.creatorName ?? "the creator"}
            </p>
          </div>
        </div>

        {/* ── THE FILE ─────────────────────────────────────────────────── */}
        <div className="dsr-file">
          {/* ── What actually posts ──────────────────────────────────────
              The live page shows `description` alone, but publishing appends
              the hashtags (lib/posts/final-caption.ts). 79% of reviewable
              posts carry tags the reviewer never sees, several of them paid
              disclosure tags. They are shown here as part of one block
              because they are one block on the platform. */}
          <section className="dsr-sec">
            <p className="dsr-label">
              <span>01 · The caption</span>
              <span>exactly as it posts</span>
            </p>
            {review.caption.trim() ? (
              <p className="dsr-caption">{review.caption}</p>
            ) : (
              <p className="dsr-caption dsr-caption-empty">
                No caption. This publishes with the hashtags only.
              </p>
            )}
            {review.hashtags.length > 0 ? (
              <>
                <ul className="dsr-tags">
                  {review.hashtags.map((t) => (
                    <li key={t} className="dsr-tag">
                      {t}
                    </li>
                  ))}
                </ul>
                <p className="dsr-note">
                  {review.hashtags.length} hashtag
                  {review.hashtags.length === 1 ? "" : "s"} publish underneath
                  the caption. Read them: paid partnerships are disclosed here.
                </p>
              </>
            ) : (
              <p className="dsr-note">No hashtags on this post.</p>
            )}
          </section>

          {/* ── EXHIBIT B — the reference ────────────────────────────────
              STATEMENT MOMENT 3 lives here: evidence beside evidence. Only
              1 of 925 live links has a reference, so the absent case is the
              common one and is written as a fact, not as a broken slot. */}
          <section className="dsr-sec">
            <p className="dsr-label">
              <span>02 · Exhibit B, the reference</span>
              <span>{review.reference ? "third-party video" : "none on file"}</span>
            </p>

            {review.reference ? (
              <>
                <div className="dsr-ref">
                  {review.reference.thumbnailUrl ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      className="dsr-ref-thumb"
                      src={review.reference.thumbnailUrl}
                      alt=""
                    />
                  ) : (
                    <div className="dsr-ref-thumb" aria-hidden="true" />
                  )}
                  <div className="dsr-ref-body">
                    <p className="dsr-ref-title">
                      {review.reference.title ?? "Untitled reference"}
                    </p>
                    <p className="dsr-note">
                      {[
                        review.reference.creatorHandle
                          ? `@${review.reference.creatorHandle}`
                          : null,
                        review.reference.platform
                          ? (PLATFORM_LABEL[review.reference.platform] ??
                            review.reference.platform)
                          : null,
                        fmtDate(review.reference.postedAt, false),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                    {review.reference.hook && (
                      <p className="dsr-hook">{review.reference.hook}</p>
                    )}
                    {review.reference.postUrl && (
                      <a
                        className="dsr-out"
                        href={review.reference.postUrl}
                        target="_blank"
                        rel="noopener noreferrer nofollow"
                      >
                        Open the original
                      </a>
                    )}
                  </div>
                </div>

                {hasStats ? (
                  <dl className="dsr-stats">
                    {[
                      ["Views", views],
                      ["Likes", likes],
                      ["Comments", comments],
                    ]
                      .filter(([, v]) => Boolean(v))
                      .map(([k, v]) => (
                        <div key={k as string} className="dsr-stat">
                          <dd className="dsr-stat-v">{v}</dd>
                          <dt className="dsr-stat-k">{k}</dt>
                        </div>
                      ))}
                  </dl>
                ) : (
                  <p className="dsr-note dsr-note-sep">
                    The original post is no longer readable, so it has no
                    current numbers to show.
                  </p>
                )}
                <p className="dsr-note">
                  This is somebody else&apos;s public post, used as the model
                  for the submission above. It is not the creator&apos;s own
                  work and it is not what publishes.
                </p>
              </>
            ) : (
              <p className="dsr-empty">
                No reference video is attached to this post. The creator did
                not model it on an existing video, so Exhibit A is the whole
                of the evidence.
              </p>
            )}
          </section>

          {/* ── The decision ─────────────────────────────────────────────── */}
          <section className="dsr-sec dsr-decide">
            <p className="dsr-label">
              <span>03 · The decision</span>
              <span>{isPending ? "yours to make" : "already made"}</span>
            </p>

            {isPending ? (
              /* The BUTTONS are not here. They live in the pinned bar below,
                 which is the one place they can be at every width — see the
                 module docblock. What stays is the note, because writing one
                 is a deliberate detour and pinning it would make a thin bar
                 fat for the majority who never use it. */
              <>
                <label className="dsr-ta-label" htmlFor="dsr-feedback">
                  A note for {review.creatorName ?? "the creator"}{" "}
                  <span>optional, rides with either answer</span>
                </label>
                <textarea
                  id="dsr-feedback"
                  className="dsr-ta"
                  value={feedback}
                  maxLength={1000}
                  disabled={submitting}
                  onChange={(e) => setFeedback(e.target.value)}
                  placeholder="Anything you want them to know."
                />
              </>
            ) : (
              <>
                <p className="dsr-settled">{settled(review.status)}</p>
                {review.submittedFeedback && (
                  <>
                    <p className="dsr-note dsr-note-sep">
                      The note you left through this link
                    </p>
                    <blockquote className="dsr-quote">
                      {review.submittedFeedback}
                    </blockquote>
                  </>
                )}
              </>
            )}
          </section>
        </div>
      </main>

      {/* ── THE DECISION, PINNED ────────────────────────────────────────
          Fixed at every width, not just on phones. The reviewer builds
          confidence by reading down the file; the two answers must not be
          somewhere else when they arrive at it. The line beside the buttons
          is the consequence — Stripe Checkout's rule, that a button which
          commits you says what it commits you to — and it is the same slot
          that explains a withheld Approve, so the reason is never a screen
          away from the disabled control. */}
      {isPending && (
        <div className="dsr-bar">
          <div className="dsr-bar-wrap">
            <p className="dsr-bar-line" aria-live="polite">
              {actionError ??
                (videoPlayable
                  ? `Approving publishes this video${destination} ${whenPhrase}. Anyone holding this link can answer, once.`
                  : "Approve is switched off because this video will not play. You should not sign off on something you cannot watch.")}
            </p>
            <div className="dsr-actions">
              <button
                type="button"
                className="dsr-btn dsr-deny"
                disabled={submitting}
                onClick={() => onDecide?.("deny", feedback)}
                data-testid="review-deny"
              >
                Deny
              </button>
              <button
                type="button"
                className="dsr-btn dsr-approve"
                disabled={!canApprove}
                onClick={() => onDecide?.("approve", feedback)}
                data-testid="review-approve"
              >
                {submitting && (
                  <RippleLoader
                    variant="inline"
                    hideLabel
                    color="current"
                    label="Submitting"
                    size={14}
                  />
                )}
                Approve and publish
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Keeps the last line clear of the pinned bar. */}
      <div className="dsr-pad" aria-hidden="true" />
    </div>
  );
}

/**
 * Raw CSS rather than utility classes on purpose. Tailwind 3.4 compiles
 * `bg-[var(--x)]/NN` to nothing, and this direction needs `clamp()` display
 * ramps, `color-mix`, and a theme-token layer that a scanner cannot get
 * wrong. `.dark` is the app's documentElement class (tailwind darkMode:
 * "class"), so the theme provider drives this the same way it drives the app.
 */
const CSS = `
.dsr-root{
  --dsr-bg:#f5f4f1;
  --dsr-ink:#0c0c0d;
  --dsr-muted:#54545a;
  --dsr-rule:#d3d1ca;
  --dsr-panel:#0c0c0d;
  --dsr-panel-ink:#f5f4f1;
  --dsr-panel-muted:#a9a7a1;
  --dsr-panel-rule:#34343b;
  --dsr-accent:#0a66ed;
  --dsr-accent-ink:#ffffff;
  --dsr-sans:var(--font-inter),Inter,ui-sans-serif,system-ui,sans-serif;
  --dsr-mono:var(--font-mono),ui-monospace,SFMono-Regular,Menlo,monospace;
  min-height:100vh;
  background:var(--dsr-bg);
  color:var(--dsr-ink);
  font-family:var(--dsr-sans);
  -webkit-font-smoothing:antialiased;
  /* clip, never hidden. Hidden makes this element a scroll container, which
     silently kills position:sticky on the exhibit rail below — the video
     would scroll away exactly when the reviewer starts reading the caption
     they are judging it against. */
  overflow-x:clip;
}
.dark .dsr-root{
  --dsr-bg:#08080a;
  --dsr-ink:#f3f2ef;
  --dsr-muted:#9d9da5;
  --dsr-rule:#27272c;
  --dsr-panel:#101014;
  --dsr-panel-ink:#f3f2ef;
  --dsr-panel-muted:#a3a3ab;
  --dsr-panel-rule:#2e2e35;
}
.dsr-wrap{max-width:1280px;margin:0 auto;padding-inline:clamp(1rem,4vw,3.5rem);}
/* A dead link gets the whole screen in inverted ground rather than a stub
   band over an empty page. */
.dsr-notice{background:var(--dsr-panel);}
.dsr-masthead-tall{min-height:100vh;padding-bottom:clamp(3rem,8vw,6rem);}
.dsr-loader{margin-top:clamp(2rem,4vw,3rem);color:var(--dsr-panel-muted);}

/* ── masthead ───────────────────────────────────────────────────────── */
.dsr-masthead{
  background:var(--dsr-panel);
  color:var(--dsr-panel-ink);
  padding-top:1.5rem;
  padding-bottom:clamp(3.5rem,8vw,7rem);
}
.dsr-topbar{display:flex;align-items:center;justify-content:space-between;gap:1rem;}
.dsr-mark{display:inline-flex;border-radius:2px;}
.dsr-mark img{height:1.375rem;width:auto;}
.dsr-mark:focus-visible,.dsr-contact:focus-visible,.dsr-out:focus-visible{
  outline:2px solid var(--dsr-panel-ink);outline-offset:3px;
}
.dsr-contact{
  font-family:var(--dsr-mono);font-size:.6875rem;letter-spacing:.12em;
  text-transform:uppercase;color:var(--dsr-panel-muted);text-decoration:none;
  border-bottom:1px solid transparent;padding-bottom:2px;
  transition:color 200ms ease,border-color 200ms ease;
}
.dsr-contact:hover{color:var(--dsr-panel-ink);border-bottom-color:var(--dsr-panel-ink);}
.dsr-eyebrow{
  margin-top:clamp(2.5rem,7vw,5rem);
  font-family:var(--dsr-mono);font-size:.6875rem;letter-spacing:.2em;
  text-transform:uppercase;color:var(--dsr-panel-muted);
}
.dsr-display{
  margin:clamp(.75rem,2vw,1.25rem) 0 0;
  font-size:clamp(3rem,12.4vw,8.5rem);
  line-height:.85;font-weight:700;letter-spacing:-.045em;
  text-transform:uppercase;
}
.dsr-display span{display:block;}
.dsr-display span + span{margin-left:clamp(0px,3.2vw,3.25rem);}
.dsr-lede{
  max-width:44ch;margin-top:clamp(1.25rem,2.5vw,2rem);
  font-size:clamp(1rem,1.35vw,1.1875rem);line-height:1.55;
  color:var(--dsr-panel-muted);
}
.dsr-ledger{
  display:grid;grid-template-columns:repeat(4,minmax(0,1fr));
  margin:clamp(2.5rem,5vw,4rem) 0 0;
  border-top:1px solid var(--dsr-panel-rule);
}
.dsr-cell{padding:1.125rem 1.25rem 0 0;border-right:1px solid var(--dsr-panel-rule);}
.dsr-cell:last-child{border-right:0;}
.dsr-cell + .dsr-cell{padding-left:1.25rem;}
.dsr-cell-k{font-family:var(--dsr-mono);font-size:.625rem;letter-spacing:.16em;text-transform:uppercase;color:var(--dsr-panel-muted);}
.dsr-cell-v{margin:.5rem 0 0;font-size:clamp(.9375rem,1.15vw,1.125rem);font-weight:600;line-height:1.3;letter-spacing:-.01em;}
.dsr-cell-n{margin:.25rem 0 0;font-family:var(--dsr-mono);font-size:.625rem;letter-spacing:.08em;text-transform:uppercase;color:var(--dsr-panel-muted);}

/* ── body ───────────────────────────────────────────────────────────── */
.dsr-body{
  display:grid;
  grid-template-columns:minmax(0,390px) minmax(0,1fr);
  padding-bottom:clamp(3rem,6vw,6rem);
}
.dsr-exhibit-col{position:relative;z-index:1;margin-top:clamp(-6.5rem,-6vw,-3rem);}
.dsr-exhibit{position:sticky;top:1.5rem;}
.dsr-label{
  display:flex;justify-content:space-between;gap:1rem;margin:0 0 .75rem;
  font-family:var(--dsr-mono);font-size:.625rem;letter-spacing:.16em;
  text-transform:uppercase;color:var(--dsr-muted);
}
.dsr-on-panel{
  /* This label is the ONE element that relies on overlapping the masthead
     band: the exhibit rail is pulled up into it. Relying on that overlap for
     legibility is fragile — change the band's height and a 10px label lands
     cream-on-cream at 2.19:1. So it paints its own panel ground. Aligned with
     the band it is invisible; misaligned it is a deliberate black strip. Light
     on dark either way, which is the only property that matters. */
  color:var(--dsr-panel-muted);
  background:var(--dsr-panel);
  padding:.375rem 0 .625rem;
  margin-bottom:.375rem;
}
.dsr-video{
  display:block;width:100%;height:auto;max-height:74vh;
  border-radius:2px;background:#000;border:1px solid var(--dsr-panel-rule);
}
.dsr-video-dead{
  display:flex;align-items:center;justify-content:center;
  aspect-ratio:9/16;background:var(--dsr-panel);
  border:1px dashed var(--dsr-panel-rule);
}
.dsr-video-dead p{max-width:26ch;margin:0;padding:0 1.5rem;text-align:center;font-size:.875rem;line-height:1.55;color:var(--dsr-panel-muted);}
.dsr-exhibit-meta{
  margin:.75rem 0 0;font-family:var(--dsr-mono);font-size:.6875rem;
  letter-spacing:.1em;text-transform:uppercase;color:var(--dsr-muted);
}
.dsr-file{
  min-width:0;padding-top:clamp(1rem,3vw,2.5rem);
  /* The spine. The exhibit rail is shorter than the file by design, so the
     space under the video would otherwise read as leftover. A full-height
     hairline turns it into a ruled margin — whitespace with an edge. */
  border-left:1px solid var(--dsr-rule);
  margin-left:clamp(1.5rem,3.5vw,3.5rem);
  padding-left:clamp(1.5rem,3.5vw,3.5rem);
}
.dsr-sec{border-top:1px solid var(--dsr-rule);padding-top:1.25rem;margin-top:2.75rem;}
.dsr-sec:first-child{margin-top:0;}
.dsr-caption{
  margin:0;white-space:pre-wrap;overflow-wrap:anywhere;
  font-size:clamp(1.25rem,2.1vw,1.75rem);line-height:1.35;
  font-weight:500;letter-spacing:-.02em;
}
.dsr-caption-empty{color:var(--dsr-muted);font-weight:400;font-style:italic;}
.dsr-tags{display:flex;flex-wrap:wrap;gap:.375rem;margin:1.25rem 0 0;padding:0;list-style:none;}
.dsr-tag{
  font-family:var(--dsr-mono);font-size:.75rem;line-height:1.4;
  padding:.3125rem .5rem;border:1px solid var(--dsr-rule);border-radius:2px;
  color:var(--dsr-ink);
}
.dsr-note{margin:.875rem 0 0;font-size:.8125rem;line-height:1.6;color:var(--dsr-muted);max-width:56ch;}
.dsr-note-sep{margin-top:1.25rem;}
.dsr-empty{
  margin:0;padding:1.125rem 1.25rem;border:1px dashed var(--dsr-rule);
  border-radius:2px;font-size:.9375rem;line-height:1.6;color:var(--dsr-muted);max-width:56ch;
}
.dsr-ref{display:grid;grid-template-columns:104px minmax(0,1fr);gap:1.25rem;align-items:start;}
.dsr-ref-thumb{
  width:104px;aspect-ratio:9/16;object-fit:cover;border-radius:2px;
  border:1px solid var(--dsr-rule);background:var(--dsr-panel);
}
.dsr-ref-body{min-width:0;}
.dsr-ref-title{margin:0;font-size:1.0625rem;font-weight:600;line-height:1.35;letter-spacing:-.01em;overflow-wrap:anywhere;}
.dsr-hook{
  margin:.875rem 0 0;padding-left:.875rem;border-left:2px solid var(--dsr-rule);
  font-size:.9375rem;line-height:1.55;color:var(--dsr-ink);max-width:52ch;
}
.dsr-out{
  display:inline-block;margin-top:.875rem;font-family:var(--dsr-mono);
  font-size:.6875rem;letter-spacing:.12em;text-transform:uppercase;
  color:var(--dsr-ink);text-decoration:none;border-bottom:1px solid var(--dsr-rule);
  padding-bottom:2px;transition:border-color 200ms ease;
}
.dsr-out:hover{border-bottom-color:var(--dsr-ink);}
.dsr-out:focus-visible{outline:2px solid var(--dsr-ink);outline-offset:3px;}
.dsr-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));margin:1.5rem 0 0;border-top:1px solid var(--dsr-rule);}
.dsr-stat{padding:1rem 1rem 0 0;border-right:1px solid var(--dsr-rule);}
.dsr-stat:last-child{border-right:0;}
.dsr-stat + .dsr-stat{padding-left:1rem;}
.dsr-stat-v{margin:0;font-size:clamp(1.75rem,3.4vw,2.75rem);font-weight:700;letter-spacing:-.04em;line-height:1;}
.dsr-stat-k{margin:.375rem 0 0;font-family:var(--dsr-mono);font-size:.625rem;letter-spacing:.16em;text-transform:uppercase;color:var(--dsr-muted);}

/* ── decision ───────────────────────────────────────────────────────── */
.dsr-ta-label{display:block;font-size:.9375rem;font-weight:600;letter-spacing:-.01em;}
.dsr-ta-label span{font-weight:400;color:var(--dsr-muted);}
.dsr-ta{
  display:block;width:100%;min-height:6.5rem;resize:vertical;margin-top:.75rem;
  padding:.8125rem .9375rem;border:1px solid var(--dsr-rule);border-radius:2px;
  background:transparent;color:var(--dsr-ink);
  font-family:inherit;font-size:.9375rem;line-height:1.55;
}
.dsr-ta::placeholder{color:var(--dsr-muted);}
.dsr-ta:focus-visible{outline:2px solid var(--dsr-ink);outline-offset:2px;border-color:var(--dsr-ink);}
.dsr-actions{display:flex;gap:.75rem;}
.dsr-btn{
  flex:1;display:inline-flex;align-items:center;justify-content:center;
  min-height:3.25rem;padding:0 1.25rem;border-radius:2px;cursor:pointer;
  font-family:inherit;font-size:.9375rem;font-weight:600;letter-spacing:-.01em;
  transition:background-color 200ms ease,border-color 200ms ease,transform 200ms ease,opacity 200ms ease;
}
.dsr-btn:focus-visible{outline:2px solid var(--dsr-ink);outline-offset:3px;}
.dsr-btn:disabled{cursor:not-allowed;opacity:.45;}
.dsr-approve{background:var(--dsr-accent);border:1px solid var(--dsr-accent);color:var(--dsr-accent-ink);}
.dsr-approve:hover:not(:disabled){background:#0a5bd4;border-color:#0a5bd4;}
.dsr-deny{background:transparent;border:1px solid var(--dsr-rule);color:var(--dsr-ink);}
.dsr-deny:hover:not(:disabled){border-color:var(--dsr-ink);}
.dsr-settled{margin:0;font-size:1.0625rem;line-height:1.6;max-width:56ch;}
.dsr-quote{
  margin:.75rem 0 0;padding-left:.875rem;border-left:2px solid var(--dsr-rule);
  font-size:.9375rem;line-height:1.6;white-space:pre-wrap;max-width:56ch;
}

/* ── the pinned decision ────────────────────────────────────────────────
   Fixed at EVERY width. It is the page's only pair of buttons, so it never
   duplicates an in-flow control and can never drift out of sync with one. */
.dsr-bar{
  position:fixed;left:0;right:0;bottom:0;z-index:40;
  background:var(--dsr-bg);border-top:1px solid var(--dsr-rule);
  padding-bottom:env(safe-area-inset-bottom);
}
.dsr-bar-wrap{
  max-width:1280px;margin:0 auto;
  padding:.875rem clamp(1rem,4vw,3.5rem);
  display:flex;align-items:center;justify-content:space-between;
  gap:clamp(1rem,3vw,2.5rem);
}
.dsr-bar-line{
  margin:0;max-width:62ch;font-size:.8125rem;line-height:1.5;
  color:var(--dsr-muted);
}
.dsr-bar .dsr-actions{flex:0 0 auto;}
.dsr-bar .dsr-btn{flex:0 0 auto;min-width:9.5rem;}
/* Reserves the bar's own height so the last line of the file is readable
   rather than sitting under it. Deliberately generous: an over-reserved
   spacer costs a little whitespace, an under-reserved one hides content. */
.dsr-pad{height:0;}
.dsr-root[data-pending="1"] .dsr-pad{height:7rem;}

/* ── narrow ─────────────────────────────────────────────────────────── */
@media (max-width:899px){
  .dsr-body{grid-template-columns:minmax(0,1fr);}
  .dsr-exhibit-col{margin-top:-2.5rem;max-width:340px;}
  .dsr-exhibit{position:static;}
  .dsr-video{max-height:56vh;width:auto;max-width:100%;}
  .dsr-video-dead{width:100%;}
  .dsr-file{padding-top:.5rem;border-left:0;margin-left:0;padding-left:0;}
  .dsr-display span + span{margin-left:1.25rem;}
  /* The consequence sentence cannot sit beside the buttons at this width, so
     it stacks above them and keeps its meaning. */
  .dsr-bar-wrap{
    flex-direction:column;align-items:stretch;gap:.625rem;
    padding:.75rem clamp(1rem,4vw,3.5rem);
  }
  .dsr-bar .dsr-btn{flex:1;min-width:0;}
  .dsr-root[data-pending="1"] .dsr-pad{height:10.5rem;}
}
@media (max-width:520px){
  /* The pinned bar is narrow. "Approve and publish" restates the commitment
     (Stripe Checkout's rule) and must not wrap to two lines to do it. */
  .dsr-btn{padding:0 .625rem;font-size:.875rem;}
  .dsr-approve{flex:1.35;}
}
@media (max-width:719px){
  .dsr-ledger{grid-template-columns:repeat(2,minmax(0,1fr));}
  .dsr-cell{padding-bottom:1.125rem;border-bottom:1px solid var(--dsr-panel-rule);}
  .dsr-cell:nth-child(2n){border-right:0;}
  .dsr-cell:nth-child(n+3){border-bottom:0;padding-bottom:0;}
  .dsr-cell:nth-child(2n+1){padding-left:0;}
  .dsr-ref{grid-template-columns:80px minmax(0,1fr);gap:1rem;}
  .dsr-ref-thumb{width:80px;}
}

/* ── motion: transform + opacity only, and it collapses to nothing ───── */
@keyframes dsr-rise{from{opacity:0;transform:translate3d(0,20px,0);}to{opacity:1;transform:none;}}
@keyframes dsr-settle{from{opacity:0;transform:scale(.985);}to{opacity:1;transform:none;}}
.dsr-rise{animation:dsr-rise 640ms cubic-bezier(.16,1,.3,1) both;}
.dsr-exhibit-in{animation:dsr-settle 720ms cubic-bezier(.16,1,.3,1) 200ms both;}
@media (prefers-reduced-motion:reduce){
  .dsr-root *,.dsr-root *::before,.dsr-root *::after{
    animation:none !important;transition:none !important;
  }
  .dsr-rise,.dsr-exhibit-in{opacity:1 !important;transform:none !important;}
}
`;
