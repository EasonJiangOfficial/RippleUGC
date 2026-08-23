"use client";

/**
 * CINEMA — a redesign candidate for /review/[token], the anonymous public
 * brand review link. Built in isolation: it does NOT replace the live page.
 * It is rendered by the dev-only harness at /review/harness/cinema.
 *
 * The direction: the video is the page. A dark, full-bleed screening room
 * rather than a form with a thumbnail attached to it. The submission is
 * presented; the metadata and the decision recede until wanted.
 *
 * What the diagnosis said was wrong with the page today, and what this does
 * about each:
 *
 *  1. The video was 270px wide inside a 1440px viewport, while the largest
 *     element on the page was an empty box for an OPTIONAL note. Here the
 *     screen is the composition and the note is one collapsed link.
 *  2. Approve sat 173px BELOW the fold on a 390px phone, on a page whose own
 *     docblock says it is opened overwhelmingly on a phone. The console is
 *     fixed to the bottom of the viewport, so both decisions are reachable at
 *     zero scroll at every width.
 *  3. The caption shown was `description` alone, but what publishes is
 *     `description + "\n\n" + hashtags`. 81% of reviewable posts carry
 *     hashtags the reviewer never saw, including the disclosure tags (partner,
 *     ad) the brand is on the hook for. The brief block renders the real
 *     thing, as one artifact.
 *  4. An empty caption made the caption card vanish, so "no caption" and "we
 *     forgot to show you the caption" looked identical. Now it says so.
 *  5. A reviewer could Approve a video that would not play. Now they cannot.
 *
 * ONE VISUAL WORLD on purpose. See the header of ./cinema-styles.ts.
 */

import { useCallback, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowUpRight,
  Ban,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  Clock,
  Film,
  MessageSquare,
  Send,
  VideoOff,
} from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { formatReferenceMetric } from "@/lib/planner/reference-video";
import type { ReviewLinkState } from "@/lib/review-link/constants";
import type { PublicReviewStatus } from "@/lib/review-link/types";
import type { CinemaReviewData, ReviewPlatform } from "./cinema-types";
import { CINEMA_CSS } from "./cinema-styles";

const PLATFORM_LABEL: Record<ReviewPlatform, string> = {
  INSTAGRAM: "Instagram",
  TIKTOK: "TikTok",
  YOUTUBE: "YouTube",
};

/** The one-line orientation above the title, per status. */
const EYEBROW: Record<PublicReviewStatus, string> = {
  PENDING: "Your decision is needed",
  APPROVED: "Approved",
  SCHEDULED_NO_APPROVAL_NEEDED: "No approval needed",
  NO_APPROVAL_NEEDED: "No approval needed",
  ALREADY_PUBLISHED: "Already live",
  DENIED: "Denied",
  CHANGES_REQUESTED: "Feedback sent",
  CLOSED: "Closed",
};

/**
 * The console line for every status that is NOT pending. Same honesty rules as
 * the live page: never claim a decision nobody made, never claim a video is on
 * its way when we cannot prove it. No em dashes.
 */
const OUTCOME: Record<
  Exclude<PublicReviewStatus, "PENDING">,
  { icon: React.ReactNode; text: string }
> = {
  APPROVED: {
    icon: <CheckCircle2 className="h-4 w-4" aria-hidden />,
    text: "This video has been approved and is scheduled to publish. Nothing else is needed from you.",
  },
  SCHEDULED_NO_APPROVAL_NEEDED: {
    icon: <CalendarClock className="h-4 w-4" aria-hidden />,
    text: "This video did not require review before publishing, so it is on its way as scheduled. Nothing else is needed from you.",
  },
  NO_APPROVAL_NEEDED: {
    icon: <CalendarClock className="h-4 w-4" aria-hidden />,
    text: "This video did not require review before publishing, so there is nothing needed from you.",
  },
  ALREADY_PUBLISHED: {
    icon: <Send className="h-4 w-4" aria-hidden />,
    text: "This video is already live on the creator's account, so there is no decision left to make. You are seeing it here for reference.",
  },
  DENIED: {
    icon: <Ban className="h-4 w-4" aria-hidden />,
    text: "This video was denied and will not be published. The creator has been told.",
  },
  CHANGES_REQUESTED: {
    icon: <MessageSquare className="h-4 w-4" aria-hidden />,
    text: "Your notes have been sent to the creator.",
  },
  CLOSED: {
    icon: <AlertCircle className="h-4 w-4" aria-hidden />,
    text: "This video is no longer awaiting review. No action is needed.",
  },
};

/** Wordmark plus the one outbound link, on every screen this file renders. */
function Chrome() {
  return (
    <header className="cin-chrome">
      <Link href="/" aria-label="Ripple home">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/logo-white.webp"
          alt=""
          className="cin-mark"
          width={1353}
          height={341}
        />
      </Link>
      <Link href="/register/brand" className="cin-chrome-link">
        Contact for Brands
      </Link>
    </header>
  );
}

/**
 * The dead-link screens, in the same world. A person holding a broken link has
 * to be able to tell WHICH kind of broken it is, or they retry the wrong fix.
 */
const DEAD: Record<
  Exclude<ReviewLinkState, "OK">,
  { icon: React.ReactNode; title: string; body: string }
> = {
  EXPIRED: {
    icon: <Clock className="h-9 w-9" aria-hidden />,
    title: "This link has expired",
    body: "Review links stay active for a limited time. Nothing has happened to the video. Ask whoever sent it to generate a new link.",
  },
  REVOKED: {
    icon: <Ban className="h-9 w-9" aria-hidden />,
    title: "This link was turned off",
    body: "The team that shared it switched the link off. If you still need to review this video, ask them for a new one.",
  },
  NOT_ENABLED: {
    icon: <Ban className="h-9 w-9" aria-hidden />,
    title: "Link review is off for this video",
    body: "Link reviews have been switched off for this video. Nothing has happened to it. Please review it another way.",
  },
  NOT_READY: {
    icon: <Clock className="h-9 w-9" aria-hidden />,
    title: "The final cut is not ready",
    body: "This post is still being edited, so there is no finished video to review. Keep this link. It will show the video as soon as the final version is chosen.",
  },
};

export function CinemaDeadLink({
  state,
}: {
  state: Exclude<ReviewLinkState, "OK"> | "INVALID";
}) {
  const card =
    state === "INVALID"
      ? {
          icon: <AlertCircle className="h-9 w-9" aria-hidden />,
          title: "This link is not valid",
          body: "Double check the link you were sent. It may have been copied incompletely. If it still does not work, ask for a fresh one.",
        }
      : DEAD[state];
  return (
    <div className="cin-root">
      <style>{CINEMA_CSS}</style>
      <Chrome />
      <main className="cin-dead">
        <div>
          <div className="cin-dead-icon" style={{ display: "inline-flex" }}>
            {card.icon}
          </div>
          <h1>{card.title}</h1>
          <p>{card.body}</p>
        </div>
      </main>
    </div>
  );
}

/**
 * The reference video the creator worked from.
 *
 * Snapshot first, live stats layered on top and allowed to be absent: on
 * today's data the source row is already gone for 23% of public-creator
 * references, and there is no foreign key to stop that. So the layout must
 * read as finished with no numbers in it, which is why the stats list is a
 * sibling of the title rather than the frame around it.
 *
 * `formatReferenceMetric` returns null for zero, so a stat that reads 0 hides
 * instead of publishing a misleading number.
 */
function Reference({
  ref,
}: {
  ref: NonNullable<CinemaReviewData["reference"]>;
}) {
  const [thumbBroken, setThumbBroken] = useState(false);
  const stats = (
    [
      ["Views", ref.viewCount],
      ["Likes", ref.likeCount],
      ["Comments", ref.commentCount],
    ] as const
  )
    .map(([label, n]) => ({ label, value: formatReferenceMetric(n) }))
    .filter((s) => s.value !== null);

  const platform = ref.platform
    ? (PLATFORM_LABEL[ref.platform.toUpperCase() as ReviewPlatform] ??
      ref.platform)
    : null;
  const by = [
    ref.creatorHandle ? `@${ref.creatorHandle}` : null,
    platform ? `on ${platform}` : null,
  ]
    .filter(Boolean)
    .join(" ");

  const showThumb = ref.thumbnailUrl && !thumbBroken;

  return (
    <div className="cin-col">
      <h2 className="cin-label">Reference</h2>
      <article className="cin-ref">
        {showThumb ? (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img
            src={ref.thumbnailUrl!}
            alt=""
            className="cin-ref-thumb"
            loading="lazy"
            onError={() => setThumbBroken(true)}
          />
        ) : (
          <div className="cin-ref-fallback" aria-hidden>
            <Film className="h-5 w-5" />
          </div>
        )}
        <div className="cin-ref-body">
          <p className="cin-ref-title">{ref.title ?? "Reference video"}</p>
          {by && <p className="cin-ref-by">{by}</p>}
          {stats.length > 0 && (
            <ul className="cin-stats">
              {stats.map((s) => (
                <li key={s.label}>
                  <span className="cin-stat-n">{s.value}</span>
                  <span className="cin-stat-l">{s.label}</span>
                </li>
              ))}
            </ul>
          )}
          {ref.postUrl && (
            <a
              className="cin-ref-link"
              href={ref.postUrl}
              target="_blank"
              rel="noopener noreferrer nofollow"
            >
              Open the original
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
            </a>
          )}
        </div>
      </article>
      <p className="cin-ref-note">
        The creator worked from this video. It is somebody else&apos;s public
        post, not the video you are reviewing.
      </p>
    </div>
  );
}

export function CinemaReview({
  token,
  review,
  onReload,
}: {
  /** The capability token, used only to POST the decision. */
  token: string;
  review: CinemaReviewData;
  /** Re-fetch after a decision so the page reflects the server's own view. */
  onReload?: () => void;
}) {
  const [note, setNote] = useState("");
  const [noteOpen, setNoteOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isPending = review.status === "PENDING";
  /**
   * A reviewer must not be able to sign off on a video they cannot watch. The
   * live page renders the "unavailable" placeholder and leaves Approve and Deny
   * fully enabled next to it, with no guard anywhere. Both decisions are
   * blocked here, not just Approve: denying a video you never saw is the same
   * defect wearing the other button.
   */
  const canDecide = isPending && Boolean(review.videoUrl);

  const act = useCallback(
    async (action: "approve" | "deny") => {
      setSubmitting(true);
      setError(null);
      try {
        const res = await fetch(
          `/api/public/review/${encodeURIComponent(token)}/${action}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(note.trim() ? { feedback: note.trim() } : {}),
          },
        );
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as {
            error?: string;
          };
          setError(err.error ?? "Something went wrong. Please try again.");
          return;
        }
        onReload?.();
      } catch {
        setError("Something went wrong. Please try again.");
      } finally {
        setSubmitting(false);
      }
    },
    [token, note, onReload],
  );

  const caption = review.caption.trim();
  const tags = review.hashtags;

  const where =
    review.platforms.length > 0
      ? review.platforms.map((p) => PLATFORM_LABEL[p]).join(", ")
      : null;

  return (
    <div className="cin-root">
      <style>{CINEMA_CSS}</style>
      <Chrome />

      <main>
        {/* ── The stage ─────────────────────────────────────────────────── */}
        <section className="cin-stage">
          <div className="cin-rail">
            <p className="cin-eyebrow cin-rise cin-d1">
              {EYEBROW[review.status]}
            </p>
            <div className="cin-rail-mid">
              <h1 className="cin-title cin-rise cin-d2">
                {review.campaignName ?? "Review this video"}
              </h1>
              {/* Tense follows the status. Telling someone a video that is
                already live was "sent for your approval" claims a decision
                they never made, which is the same lie ALREADY_PUBLISHED was
                split out of APPROVED to stop. */}
              <p className="cin-sub cin-rise cin-d3">
                {isPending
                  ? review.creatorName
                    ? `${review.creatorName} sent this cut for your approval.`
                    : "This cut was sent for your approval."
                  : review.creatorName
                    ? `Submitted by ${review.creatorName}.`
                    : "Submitted for review."}
              </p>
              <ul className="cin-facts cin-rise cin-d4">
                {review.platforms.map((p) => (
                  <li key={p} className="cin-chip">
                    {PLATFORM_LABEL[p]}
                  </li>
                ))}
                {review.publishesAt && (
                  <li className="cin-when">Publishes {review.publishesAt}</li>
                )}
              </ul>
            </div>
            <a className="cin-cue" href="#brief">
              The full brief
              <ChevronDown className="h-3.5 w-3.5" aria-hidden />
            </a>
          </div>

          <div className="cin-screen">
            {review.thumbnailUrl && (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                src={review.thumbnailUrl}
                alt=""
                aria-hidden
                className="cin-glow"
              />
            )}
            {review.videoUrl ? (
              <video
                key={review.videoUrl}
                src={review.videoUrl}
                poster={review.thumbnailUrl ?? undefined}
                controls
                playsInline
                preload="metadata"
                className="cin-video"
              />
            ) : (
              <div className="cin-noscreen">
                <VideoOff className="h-7 w-7" aria-hidden />
                <p style={{ margin: 0 }}>
                  This video will not play right now, so there is nothing to
                  sign off on.
                </p>
              </div>
            )}
          </div>
        </section>

        {/* ── The brief: what actually publishes, and what it came from ───
            ALWAYS rendered, including for a post with no caption and no
            hashtags. "This publishes with no text at all" is exactly the fact a
            brand needs; the live page's condition hides it. */}
        <section
          id="brief"
          className={`cin-brief${review.reference ? "" : " cin-brief-solo"}`}
        >
          <div className="cin-col">
            <h2 className="cin-label">What publishes</h2>
            <div className="cin-post">
              {caption ? (
                <p>{caption}</p>
              ) : (
                <p className="cin-blank">
                  {tags.length > 0
                    ? "No caption. This post publishes with hashtags only."
                    : "No caption. This post publishes with no text at all."}
                </p>
              )}
              {tags.length > 0 && <p className="cin-tags">{tags.join(" ")}</p>}
            </div>
            <p className="cin-post-foot">
              This is the exact text that goes out with the video
              {where ? ` on ${where}` : ""}
              {tags.length > 0 ? `, hashtags included (${tags.length}).` : "."}
            </p>
          </div>
          {review.reference && <Reference ref={review.reference} />}
          {/* The housekeeping the live page hides behind an eye icon. It is
                real information a stranger deserves, but it is not part of the
                decision, so it sits at the end of the brief rather than beside
                the button. */}
          <p className="cin-fine">
            {isPending
              ? "Anyone with this link can respond."
              : "Anyone with this link can view this video."}{" "}
            It expires {review.expiresOn}.
          </p>
        </section>
      </main>

      {/* ── The console. Fixed, so the answer is never below the fold ───── */}
      <div className="cin-console">
        <div className="cin-console-in">
          {error && (
            <p className="cin-alert" role="alert">
              {error}
            </p>
          )}

          {canDecide && noteOpen && (
            <div className="cin-note">
              <label htmlFor="cin-note">Note for the creator (optional)</label>
              <textarea
                id="cin-note"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={1000}
                disabled={submitting}
                placeholder="Anything you would like the creator to know. It rides along with whichever decision you make."
              />
            </div>
          )}

          {isPending ? (
            <>
              <p className="cin-console-line">
                {canDecide ? (
                  <>
                    <strong>Approving publishes this video</strong>
                    {review.publishesAt ? ` ${review.publishesAt}` : ""}.
                  </>
                ) : (
                  <>
                    <strong>
                      You cannot decide on a video that will not play.
                    </strong>{" "}
                    Ask whoever sent this link for a new one.
                  </>
                )}
              </p>
              {canDecide && (
                <button
                  type="button"
                  className="cin-ghost"
                  onClick={() => setNoteOpen((v) => !v)}
                  disabled={submitting}
                >
                  {noteOpen ? "Hide note" : "Add a note"}
                </button>
              )}
              <div className="cin-actions">
                <button
                  type="button"
                  className="cin-btn cin-deny"
                  data-testid="review-deny"
                  disabled={!canDecide || submitting}
                  onClick={() => void act("deny")}
                >
                  Deny
                </button>
                <button
                  type="button"
                  className="cin-btn cin-approve"
                  data-testid="review-approve"
                  disabled={!canDecide || submitting}
                  onClick={() => void act("approve")}
                >
                  {submitting ? (
                    <RippleLoader
                      variant="inline"
                      hideLabel
                      color="current"
                      label="Submitting"
                      size={14}
                    />
                  ) : (
                    <CheckCircle2 className="h-4 w-4" aria-hidden />
                  )}
                  Approve and publish
                </button>
              </div>
            </>
          ) : (
            <p className="cin-console-line">
              <span
                style={{
                  display: "inline-flex",
                  verticalAlign: "-2px",
                  marginRight: ".45rem",
                }}
              >
                {OUTCOME[review.status].icon}
              </span>
              <strong>{EYEBROW[review.status]}.</strong>{" "}
              {OUTCOME[review.status].text}
              {review.submittedFeedback
                ? ` Your note: "${review.submittedFeedback}"`
                : ""}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
