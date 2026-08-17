"use client";
import Link from "next/link";

/**
 * /review/[token] — the ANONYMOUS public review page.
 *
 * A logged-out surface: no app nav, no sidebar, no dashboard chrome. It is
 * registered as public + shell-less in `lib/route-classification.ts`; without
 * that, AppLayout redirects anonymous visitors to /login and the whole feature
 * is unreachable.
 *
 * The path is /review/* rather than /posts/* deliberately — /posts is a guarded
 * creator prefix in middleware.ts and would bounce the very people this page
 * exists for.
 *
 * States handled, each visually distinct (a person holding a dead link must be
 * able to tell WHICH kind of dead it is, or they will keep retrying the wrong
 * fix): loading, invalid token, expired, revoked, not-enabled, video
 * unavailable, pending (the default actionable state), approved,
 * scheduled-with-no-approval-needed, and feedback sent.
 */
import { useCallback, useEffect, useState, use } from "react";
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  Clock,
  MessageSquare,
  Ban,
  Send,
  VideoOff,
} from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { LinkDetailsHint } from "./link-details-hint";
import type {
  PublicReviewResponse,
  PublicReviewView,
  PublicReviewActionResponse,
} from "@/lib/review-link/types";

/**
 * Ripple wordmark, linking to the PUBLIC marketing landing page — never an
 * authenticated route, since every visitor here is anonymous by definition
 * (see the module docblock). Rendered on every state of this page: the
 * loading spinner, all four dead-link screens, and the ready state all
 * render through this one component, so a visitor never lands on a Ripple
 * page with no way back to rippleugc.com.
 *
 * The LINK carries the accessible name ("Ripple home"); both logo images are
 * decorative (`alt=""`) so a screen reader announces "Ripple home, link"
 * once rather than stacking the image's own alt text on top of it — this is
 * the "real link, not a bare clickable image" requirement.
 *
 * `/logo-black.webp` + `/logo-white.webp` swapped on the `.dark` class is the
 * exact pattern `components/auth/AuthShell.tsx` uses for this same problem
 * (a public, unauthenticated, light+dark surface) — reused here rather than
 * reinvented or drawn from `lib/invoice/invoice-svg.ts`'s `rippleLogo`, which
 * is raw SVG path data built for PDF/invoice export, not a themeable web asset.
 */
function BrandHeader() {
  return (
    <div className="mb-6 flex justify-center">
      <Link
        href="/"
        aria-label="Ripple home"
        className="inline-flex rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/logo-black.webp"
          alt=""
          className="h-6 w-auto dark:hidden"
          width={1353}
          height={341}
        />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/logo-white.webp"
          alt=""
          className="hidden h-6 w-auto dark:block"
          width={1353}
          height={341}
        />
      </Link>
    </div>
  );
}

/**
 * "Contact for Brands" — subtle corner link, present on every state of this
 * page (loading, dead-link, ready). Owner: "I'm pretty sure there's already
 * a flow where brands can apply to use Ripple on the brand side. Just
 * implement that for this button as well on this page... It could be
 * literally just text with a hyperlink. It should be subtle."
 *
 * That flow already exists — `/register/brand` (`app/register/brand/page.tsx`)
 * posts to the existing `/api/contact` route. No new form, no new API route:
 * this is a plain anchor to a route that is already public (matched by the
 * `/register` prefix in `lib/route-classification.ts`), which is the right
 * shape for a page an anonymous, unauthenticated visitor is on.
 */
function BrandContactCorner() {
  return (
    <Link
      href="/register/brand"
      className="absolute right-4 top-4 z-10 text-xs text-themed-muted underline-offset-2 transition-colors hover:text-themed hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] dark:text-themed dark:hover:text-themed-muted"
    >
      Contact for Brands
    </Link>
  );
}

type LoadState =
  | { kind: "LOADING" }
  | { kind: "INVALID" }
  | { kind: "EXPIRED" }
  | { kind: "REVOKED" }
  | { kind: "NOT_ENABLED" }
  | { kind: "READY"; review: PublicReviewView };

/** Shared shell so every terminal screen has identical framing. */
function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative min-h-screen bg-[var(--background)] flex items-center justify-center px-4 py-10">
      <BrandContactCorner />
      <div className="w-full max-w-md">
        <BrandHeader />
        {children}
      </div>
    </div>
  );
}

/**
 * A terminal message card. `tone` drives the icon colour so the three "dead
 * link" outcomes do not all read as the same generic error.
 */
function MessageCard({
  icon,
  title,
  body,
  tone,
}: {
  icon: React.ReactNode;
  title: string;
  body: string;
  tone: "neutral" | "warning" | "danger" | "success";
}) {
  const toneClasses = {
    neutral: "bg-[var(--surface-secondary)] text-themed-muted dark:bg-[var(--surface-secondary)] dark:text-themed-muted",
    warning: "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)] dark:bg-[color-mix(in_srgb,var(--color-warning)_15%,transparent)] dark:text-[var(--color-warning)]",
    danger: "bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] text-[var(--color-danger)] dark:text-[var(--color-danger)]",
    success:
      "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)] dark:bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] dark:text-[var(--color-success)]",
  }[tone];

  return (
    <div className="rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] p-8 text-center shadow-sm  ">
      <div
        className={`mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-full ${toneClasses}`}
      >
        {icon}
      </div>
      <h1 className="text-lg font-semibold text-themed">
        {title}
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-themed">
        {body}
      </p>
    </div>
  );
}

export default function PublicReviewPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = use(params);

  const [state, setState] = useState<LoadState>({ kind: "LOADING" });
  /**
   * The OPTIONAL note, shared by both decisions. It is deliberately NOT behind
   * a "leave feedback" mode any more: hiding it made writing a note an
   * alternative to deciding, which is exactly the coupling the owner asked us
   * to break. Now the reviewer sees one text box and two buttons, and the note
   * rides along with whichever button they press.
   */
  const [feedback, setFeedback] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/public/review/${encodeURIComponent(token)}`,
        { cache: "no-store" },
      );
      if (res.status === 404) {
        setState({ kind: "INVALID" });
        return;
      }
      const data = (await res.json()) as PublicReviewResponse;
      if (data.state === "OK") {
        setState({ kind: "READY", review: data.review });
      } else {
        setState({ kind: data.state });
      }
    } catch {
      setState({ kind: "INVALID" });
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  /** POST an action, then re-render from the SERVER's view of the status. */
  const act = useCallback(
    async (action: "approve" | "deny") => {
      setSubmitting(true);
      setActionError(null);
      try {
        const res = await fetch(
          `/api/public/review/${encodeURIComponent(token)}/${action}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            // The SAME optional field on both endpoints. A blank box sends
            // nothing, which both routes treat as "no note" — so an approval
            // with no feedback is byte-identical to the pre-2026-07-30 request.
            body: JSON.stringify(
              feedback.trim() ? { feedback: feedback.trim() } : {},
            ),
          },
        );
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as {
            error?: string;
            state?: string;
          };
          // A link that died between load and submit re-renders as that state
          // rather than showing an inline error over a stale page.
          if (err.state === "EXPIRED" || err.state === "REVOKED" || err.state === "NOT_ENABLED") {
            setState({ kind: err.state });
            return;
          }
          setActionError(err.error ?? "Something went wrong. Please try again.");
          return;
        }
        const data = (await res.json()) as PublicReviewActionResponse;
        // Re-fetch so the page reflects the authoritative server state,
        // including an idempotent replay (applied: false).
        void data;
        await load();
      } catch {
        setActionError("Something went wrong. Please try again.");
      } finally {
        setSubmitting(false);
      }
    },
    [token, feedback, load],
  );

  if (state.kind === "LOADING") {
    return (
      <Centered>
        <div className="flex items-center justify-center py-20 text-themed-muted ">
          <RippleLoader
            variant="inline"
            hideLabel
            color="current"
            label="Loading review"
            size={24}
          />
        </div>
      </Centered>
    );
  }

  if (state.kind === "INVALID") {
    return (
      <Centered>
        <MessageCard
          tone="neutral"
          icon={<AlertCircle className="h-7 w-7" />}
          title="This review link isn't valid"
          body="Double-check the link you were sent — it may have been copied incompletely. If it still doesn't work, ask for a fresh one."
        />
      </Centered>
    );
  }

  if (state.kind === "EXPIRED") {
    return (
      <Centered>
        <MessageCard
          tone="warning"
          icon={<Clock className="h-7 w-7" />}
          title="This review link has expired"
          body="Review links stay active for 7 days. Nothing has happened to the video — ask whoever sent it to generate a new link."
        />
      </Centered>
    );
  }

  if (state.kind === "REVOKED") {
    return (
      <Centered>
        <MessageCard
          tone="danger"
          icon={<Ban className="h-7 w-7" />}
          title="This review link has been turned off"
          body="The link was switched off by the team that shared it. If you still need to review this video, ask them for a new link."
        />
      </Centered>
    );
  }

  if (state.kind === "NOT_ENABLED") {
    return (
      <Centered>
        <MessageCard
          tone="neutral"
          icon={<Ban className="h-7 w-7" />}
          title="Public review isn't enabled for this video"
          body="Link reviews have been switched off for this video. Nothing has happened to it — please review it another way."
        />
      </Centered>
    );
  }

  const { review } = state;
  const isPending = review.status === "PENDING";

  return (
    <div className="relative min-h-screen bg-[var(--background)]">
      <BrandContactCorner />
      <div className="mx-auto w-full max-w-4xl px-4 py-8 sm:py-12">
        <BrandHeader />
        {/* Minimal header — a wordmark, deliberately NOT app nav. The
            "VIDEO REVIEW" eyebrow that used to sit above the title was
            removed per the owner's request; the title + video are self
            explanatory without it. */}
        <header className="mb-6">
          <h1 className="text-2xl font-semibold text-themed">
            {review.campaignName ?? "Review this video"}
          </h1>
          {review.creatorName && (
            <p className="mt-1 text-sm text-themed-muted">
              Submitted by {review.creatorName}
            </p>
          )}
        </header>

        {/* ── Video ─────────────────────────────────────────────────────────
            No fixed aspect box. UGC is usually 9:16 but not always, and a
            hard-coded portrait frame pillarboxes a portrait video inside a
            672px-wide card (wide black bars either side). Letting the element
            size to its own intrinsic ratio — capped by max-h/max-w and centred
            — fits portrait AND landscape with no bars. min-h keeps the card
            from collapsing before metadata loads. */}
        {/* Two columns on desktop, stacked on mobile. A 9:16 video is narrow
            (~300px), so a single column wastes the whole right-hand side AND
            pushes Approve / Request changes below the fold on a 900px-tall
            viewport — the reviewer would have to scroll to find the only two
            things this page exists for. */}
        <div className="grid gap-6 md:grid-cols-[minmax(0,320px)_1fr] md:items-start">
        <div className="flex justify-center md:sticky md:top-8">
          {review.videoUrl ? (
            /* The VIDEO is the card. An outer wrapper with its own background
               would show through beside a portrait video as false pillarbox
               bars (a 9:16 clip is ~330px wide inside a 672px column), which
               reads as a broken player rather than a deliberate frame. */
            <video
              key={review.videoUrl}
              src={review.videoUrl}
              poster={review.thumbnailUrl ?? undefined}
              controls
              playsInline
              preload="metadata"
              className="max-h-[65vh] w-auto max-w-full rounded-2xl border border-[var(--hairline)] bg-[var(--loud)] shadow-sm "
            />
          ) : (
            <div className="flex min-h-[280px] w-full flex-col items-center justify-center gap-3 rounded-2xl border border-[var(--hairline)] bg-[var(--surface-secondary)] py-16 text-themed-muted shadow-sm   dark:text-themed-muted">
              <VideoOff className="h-8 w-8" />
              <p className="px-6 text-center text-sm">
                This video isn&apos;t available to play right now.
              </p>
            </div>
          )}
        </div>

        {/* ── Right column: caption + outcome/actions ───────────────────── */}
        <div className="min-w-0">
        {/* ── Caption ───────────────────────────────────────────────────── */}
        {review.caption.trim() && (
          <section className="rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] p-5  ">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-themed-muted ">
              Caption
            </h2>
            <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-themed">
              {review.caption}
            </p>
          </section>
        )}

        {/* ── Outcome / actions ─────────────────────────────────────────── */}
        <section className="mt-5">
          {review.status === "APPROVED" && (
            <>
              <MessageCard
                tone="success"
                icon={<CheckCircle2 className="h-7 w-7" />}
                title="Approved"
                body="Thanks — this video has been approved and is scheduled to publish. Nothing else is needed from you."
              />
              {/* An APPROVAL can now carry a note, so a revisit has to show it
                  back — otherwise the reviewer has no way to confirm the thing
                  they wrote actually went anywhere. Echoed from
                  `submittedFeedback`, which is gated on this decision having
                  come through THIS link (see toPublicReviewView). */}
              {review.submittedFeedback && (
                <div className="mt-4 rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] p-5  ">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-themed-muted ">
                    Your note to the creator
                  </h2>
                  <blockquote className="mt-2 whitespace-pre-wrap rounded-lg border-l-2 border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_8%,transparent)] px-3 py-2 text-sm text-themed dark:border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] dark:bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] dark:text-themed-muted">
                    {review.submittedFeedback}
                  </blockquote>
                </div>
              )}
            </>
          )}

          {/* ── SCHEDULED, but NOBODY approved it — the honest status for the
              pre-publish half of the pipeline ──────────────────────────────
              The sibling of ALREADY_PUBLISHED below, one stage earlier. Every
              campaign in production has approval turned off
              (`approvalMode: "NONE"`), so a post never passes through
              PENDING_APPROVAL at all — it goes straight to SCHEDULED. The old
              copy told the reviewer "this video has been approved", which is
              exactly the owner-reported bug: a video he had JUST uploaded,
              that nobody had reviewed, read as approved the moment he opened
              this page. Distinct icon/tone from "Approved" on purpose — this
              is not a lighter shade of the same claim, it is a different,
              narrower one (nothing was decided) and must not be mistaken for
              a sign-off at a glance. */}
          {review.status === "SCHEDULED_NO_APPROVAL_NEEDED" && (
            <MessageCard
              tone="neutral"
              icon={<CalendarClock className="h-7 w-7" />}
              title="Scheduled — no approval needed"
              body="This video didn't require review before publishing, so it's on its way as scheduled. Nothing else is needed from you."
            />
          )}

          {/* ── NO APPROVAL NEEDED, and we will NOT claim it is moving ──────
              The sibling of the card above, minus one sentence — and that
              missing sentence is the whole point. "so it's on its way as
              scheduled" was measured false for 4 of 64 live links: past due,
              never enqueued, one ~14 hours overdue (the owner's own row, which
              is how this surfaced). This card keeps only what is provable —
              the campaign required no review, so there is nothing for the
              reviewer to do — and says nothing about WHEN it publishes.

              It deliberately does not explain the stall. An anonymous reviewer
              cannot act on "stuck in the queue" and has no business reading our
              operational state; failing honest here means saying less. Same
              neutral tone and calendar icon as its in-flight sibling, because
              to the reviewer these are the same situation — nothing is being
              asked of them. */}
          {review.status === "NO_APPROVAL_NEEDED" && (
            <MessageCard
              tone="neutral"
              icon={<CalendarClock className="h-7 w-7" />}
              title="No approval needed"
              body="This video didn't require review before publishing, so there's nothing needed from you."
            />
          )}

          {/* ── ALREADY LIVE — the honest status, and it MATTERS ────────────
              Links are now created the moment a video is attached, and the
              overwhelming majority of rows that have a video are already
              published. Saying "Approved" here would claim a sign-off nobody
              gave and invite the reviewer to close the tab believing they gave
              it. This screen says what actually happened and asks for nothing,
              because there is nothing left to decide. */}
          {review.status === "ALREADY_PUBLISHED" && (
            <MessageCard
              tone="neutral"
              icon={<Send className="h-7 w-7" />}
              title="Already published"
              body="This video is already live on the creator's account, so there's no decision left to make. You're seeing it here for reference."
            />
          )}

          {review.status === "DENIED" && (
            <MessageCard
              tone="danger"
              icon={<Ban className="h-7 w-7" />}
              title="Denied"
              body="This video was denied and will not be published. The creator has been told. Nothing else is needed from you."
            />
          )}

          {review.status === "CHANGES_REQUESTED" && (
            <div className="rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] p-6  ">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)] dark:bg-[color-mix(in_srgb,var(--color-warning)_15%,transparent)] dark:text-[var(--color-warning)]">
                  <MessageSquare className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-semibold text-themed">
                    Feedback sent
                  </h2>
                  <p className="mt-1 text-sm text-themed">
                    Your notes have been sent to the creator.
                  </p>
                  {review.submittedFeedback && (
                    <blockquote className="mt-3 whitespace-pre-wrap rounded-lg border-l-2 border-[var(--border-strong)] bg-[var(--surface-secondary)] px-3 py-2 text-sm text-themed  /60 dark:text-themed-muted">
                      {review.submittedFeedback}
                    </blockquote>
                  )}
                </div>
              </div>
            </div>
          )}

          {review.status === "CLOSED" && (
            <MessageCard
              tone="neutral"
              icon={<AlertCircle className="h-7 w-7" />}
              title="This review is closed"
              body="This video is no longer awaiting review. No action is needed."
            />
          )}

          {isPending && (
            <div className="rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] p-6  ">
              {actionError && (
                <p
                  role="alert"
                  className="mb-4 rounded-lg bg-[color-mix(in_srgb,var(--color-danger)_8%,transparent)] px-3 py-2 text-sm text-[var(--color-danger)] dark:bg-[color-mix(in_srgb,var(--color-danger)_8%,transparent)]0/10 dark:text-[var(--color-danger)]"
                >
                  {actionError}
                </p>
              )}

              {/* ── ONE optional note, then the two decisions ──────────────
                  The note is no longer a third button hiding a mode switch. It
                  used to be "Deny with feedback", which made writing anything
                  down an ALTERNATIVE to approving — so a reviewer who liked the
                  video but had one suggestion had to either stay silent or
                  reject work they were happy with. The owner's ruling:
                  "feedback should not be tied to deny or approve status ... an
                  additional thing that could be added on top".

                  So: the box is always visible, always optional, and explicitly
                  labelled as such. Whichever button is pressed carries whatever
                  is in it. The button styling is unchanged — Approve keeps the
                  solid affirmative, Deny the destructive secondary. */}
              <div className="flex flex-col gap-4">
                <div>
                  <label
                    htmlFor="review-feedback"
                    className="flex items-center gap-2 text-sm font-medium text-themed"
                  >
                    <MessageSquare className="h-4 w-4 text-themed-muted " />
                    Feedback for the creator
                    <span className="font-normal text-themed-muted ">
                      (optional)
                    </span>
                  </label>
                  <textarea
                    id="review-feedback"
                    value={feedback}
                    onChange={(e) => setFeedback(e.target.value)}
                    rows={4}
                    maxLength={1000}
                    disabled={submitting}
                    placeholder="Anything you'd like the creator to know — with an approval or a denial."
                    className="mt-2 w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-themed placeholder:text-themed-muted focus:border-[var(--focus)] focus:outline-none focus:ring-2 focus:ring-[color-mix(in_srgb,var(--focus)_20%,transparent)] disabled:opacity-60    dark:placeholder:text-themed-muted "
                  />
                </div>
                <div className="flex flex-col gap-3 sm:flex-row">
                  <button
                    type="button"
                    onClick={() => void act("approve")}
                    disabled={submitting}
                    data-testid="review-approve"
                    className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-[var(--accent-fill)] px-5 py-3 text-sm font-semibold text-[var(--danger-fill-label)] transition hover:bg-[var(--accent-fill)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] disabled:cursor-not-allowed disabled:opacity-60"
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
                      <CheckCircle2 className="h-4 w-4" />
                    )}
                    Approve
                  </button>
                  <button
                    type="button"
                    onClick={() => void act("deny")}
                    disabled={submitting}
                    data-testid="review-deny"
                    className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_35%,transparent)] bg-[var(--surface)] px-5 py-3 text-sm font-semibold text-[var(--color-danger)] transition hover:bg-[color-mix(in_srgb,var(--color-danger)_8%,transparent)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-danger)] disabled:cursor-not-allowed disabled:opacity-60 /40  dark:text-[var(--color-danger)] dark:hover:bg-[color-mix(in_srgb,var(--color-danger)_8%,transparent)]0/10"
                  >
                    <Ban className="h-4 w-4" />
                    Deny
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>
        </div>
        </div>

        {/* The footer used to spell this out as a permanent sentence
            ("Anyone with this link can respond. It expires Aug 8, 2026.").
            Per the owner's request the expiration UI is simplified to a
            single subtle eye icon; hovering (or focusing it via keyboard)
            reveals the same information the sentence used to state
            outright. It must not promise an action the page is not
            offering — links are minted on video attach, so most visitors
            land on a post that is not awaiting a decision — so the wording
            still branches on `isPending` exactly as the old sentence did. */}
        <div className="mt-6 flex items-center justify-center">
          <LinkDetailsHint
            text={`${
              isPending
                ? "Anyone with this link can respond."
                : "Anyone with this link can view this video."
            } It expires ${new Date(review.expiresAt).toLocaleDateString(undefined, {
              month: "short",
              day: "numeric",
              year: "numeric",
            })}.`}
          />
        </div>
      </div>
    </div>
  );
}
