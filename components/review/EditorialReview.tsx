"use client";

/**
 * EDITORIAL candidate for the public brand review page (`/review/[token]`).
 *
 * Built in isolation as a redesign candidate. It does NOT replace
 * `app/review/[token]/page.tsx`; it is rendered by the dev-only harness at
 * `/review/harness/editorial`.
 *
 * ── The brief ──────────────────────────────────────────────────────────────
 * Treat the page as a magazine spread presenting one piece of work. The
 * reader is outside the product, has no account, and may never see Ripple
 * again. Their job is one decision, so maximalism that slows the decision has
 * failed however good it looks.
 *
 * Three statement moments and no more:
 *   1. THE MASTHEAD. The campaign name set in Libre Caslon Display at up to
 *      8.5rem, over a rule, under a letterspaced "FOR YOUR APPROVAL". It
 *      answers "who is asking, and what do they want" in one glance. Today's
 *      page answers that with a 24px heading and nothing else.
 *   2. THE PLATE. The video on a full-bleed ink stage with its own poster
 *      blurred behind it, in both themes. Today the thing being judged is
 *      270px wide in a 1440px viewport, which is 19% of the content width and
 *      smaller than the optional note field. The stage inverts that.
 *   3. THE DECISION SLAB. A tonally inverted band, sticky to the bottom of the
 *      viewport at every width, carrying the commitment in display type. On a
 *      390px phone today, Approve sits 173px BELOW the fold. Here it is never
 *      off screen.
 *
 * ── Why this page and not the rest of the app ──────────────────────────────
 * `__tests__/design/interaction-contract.test.ts` exempts this path as "a
 * standalone, deliberately un-themed surface outside the app shell". Nothing
 * here is a pattern for product UI.
 *
 * ── Fonts ──────────────────────────────────────────────────────────────────
 * No new dependency. `font-display` is Libre Caslon Display, already loaded by
 * `app/layout.tsx`; every label, figure and button is Inter (no mono, owner
 * 2026-11-04: "This mono font just doesn't look good"). The serif is what
 * makes this surface unmistakably not the app, which runs Inter everywhere.
 *
 * ── Motion ─────────────────────────────────────────────────────────────────
 * Transform and opacity only, never a layout-forcing property: one staggered
 * entrance on the masthead and one on the plate, and that is the whole budget.
 *
 * A scroll-linked reveal (`animation-timeline: view()`) was built here and then
 * REMOVED. It held the caption, the hashtags and the reference block at
 * `opacity: 0` at rest, so on a 390px phone the three things the owner asked
 * for were invisible until the reader scrolled them into range. Measured, not
 * guessed. On a page whose entire job is one confident decision, content that
 * is invisible at rest is not a trade worth any amount of motion.
 *
 * `prefers-reduced-motion: reduce` collapses what is left to instant.
 */

import { useState } from "react";
import Link from "next/link";
import { formatReferenceMetric } from "@/lib/planner/reference-video";
import type { EditorialReviewData, EditorialReference } from "./editorial-types";

/* ── Formatting ─────────────────────────────────────────────────────────── */

/** "Mon, Aug 24 at 10:05 AM". Null in, null out, so the caller drops the line. */
function formatWhen(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** "Aug 30" for the expiry stamp in the masthead rail. */
function formatDay(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

const PLATFORM_LABEL: Record<string, string> = {
  INSTAGRAM: "Instagram",
  TIKTOK: "TikTok",
  YOUTUBE: "YouTube",
  FACEBOOK: "Facebook",
};

function platformLabel(p: string): string {
  return PLATFORM_LABEL[p.toUpperCase()] ?? p;
}

/* ── Small parts ────────────────────────────────────────────────────────── */

/**
 * A numbered section marker: "01 / THE CAPTION" over a hairline. The magazine
 * device that lets the spread carry four blocks of information without four
 * identical rounded cards, which is the specific reason the shipped page reads
 * flat: five cards, one elevation, no ranking.
 */
function SectionMark({ n, label }: { n: string; label: string }) {
  return (
    <div className="mb-4 flex items-baseline gap-3 border-b border-themed pb-2">
      {/* Ripple blue at 11px measures 3.85:1 on the dark ground, which fails
          AA. The ACTION colour stays #0a66ed (white on it is 5.10:1); only
          small blue TEXT lightens on dark. */}
      <span className="text-[11px] font-medium tabular-nums text-[#0a66ed] dark:text-[#7fb0ff]">
        {n}
      </span>
      <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
        {label}
      </span>
    </div>
  );
}

/**
 * One reference-video statistic. Rendered ONLY when the value survives
 * `formatReferenceMetric`, which returns null for absent, zero and negative
 * numbers, so a churned-away source row shows fewer stats rather than a row of
 * misleading zeroes.
 */
function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div>
      <div className="text-xl tabular-nums text-themed">
        {value}
      </div>
      <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
        {label}
      </div>
    </div>
  );
}

/**
 * The reference plate.
 *
 * Snapshot-first: title, thumbnail, platform and permalink always render
 * because they come from `referenceVideoSnapshot`. The stat row is an overlay
 * that may be entirely empty, so it is laid out as a wrapping flex row rather
 * than a fixed 3-up grid: with no surviving source row the block simply ends
 * after the title instead of showing three empty wells.
 */
function ReferencePlate({ reference }: { reference: EditorialReference }) {
  const views = formatReferenceMetric(reference.views);
  const likes = formatReferenceMetric(reference.likes);
  const comments = formatReferenceMetric(reference.comments);
  const hasStats = Boolean(views || likes || comments);

  return (
    <div>
      <SectionMark n="03" label="Reference" />
      <p className="mb-4 max-w-prose text-sm leading-relaxed text-themed-muted">
        The creator worked from this public video. It is somebody else&apos;s
        post, shown for context only.
      </p>

      <div className="flex gap-4">
        {reference.thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={reference.thumbnailUrl}
            alt=""
            className="h-[104px] w-[68px] shrink-0 rounded-sm object-cover ring-1 ring-[var(--border-strong)]"
          />
        ) : null}

        <div className="min-w-0 flex-1">
          {reference.title ? (
            <p className="font-display text-lg leading-tight text-themed">
              {reference.title}
            </p>
          ) : null}
          <p className="mt-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
            {[
              reference.creatorHandle ? `@${reference.creatorHandle}` : null,
              reference.platform ? platformLabel(reference.platform) : null,
            ]
              .filter(Boolean)
              .join("  ·  ")}
          </p>
          {reference.postUrl ? (
            <a
              href={reference.postUrl}
              target="_blank"
              rel="noopener noreferrer nofollow"
              className="mt-2 inline-block text-micro text-[#0a66ed] underline underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0a66ed] dark:text-[#7fb0ff]"
            >
              Open original
            </a>
          ) : null}
        </div>
      </div>

      {hasStats ? (
        <div className="mt-5 flex flex-wrap gap-x-10 gap-y-4 border-t border-themed pt-4">
          {views ? <Stat value={views} label="Views" /> : null}
          {likes ? <Stat value={likes} label="Likes" /> : null}
          {comments ? <Stat value={comments} label="Comments" /> : null}
        </div>
      ) : null}
    </div>
  );
}

/* ── The page ───────────────────────────────────────────────────────────── */

export function EditorialReview({ data }: { data: EditorialReviewData }) {
  const [note, setNote] = useState("");
  const [decided, setDecided] = useState<string | null>(null);

  const pending = data.status === "PENDING" && !decided;
  /**
   * A reviewer must never be offered Approve on a video they cannot watch.
   * The shipped page renders the missing-video placeholder and STILL shows
   * both buttons, with no guard, so the one irreversible action on the page is
   * reachable without the reader ever seeing the thing they are signing off.
   */
  const watchable = Boolean(data.videoUrl);
  const when = formatWhen(data.scheduledAt);
  const expiry = formatDay(data.expiresAt);
  const platforms = data.platforms.map(platformLabel);
  const captionText = data.caption.trim();

  return (
    <div className="editorial min-h-screen bg-[#f6f5f1] text-[#0b0c0e] antialiased dark:bg-[#0b0c0e] dark:text-[#f3f2ef]">
      <style>{EDITORIAL_CSS}</style>

      <div className="mx-auto w-full max-w-[1220px] px-5 sm:px-8">
        {/* ── Running head ───────────────────────────────────────────── */}
        <div className="flex items-center justify-between gap-4 border-b border-themed-strong py-4">
          <Link
            href="/"
            aria-label="Ripple home"
            className="inline-flex rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0a66ed]"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo-black.webp"
              alt=""
              className="h-[18px] w-auto dark:hidden"
              width={1353}
              height={341}
            />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo-white.webp"
              alt=""
              className="hidden h-[18px] w-auto dark:block"
              width={1353}
              height={341}
            />
          </Link>
          <div className="flex items-center gap-5">
            {expiry ? (
              <span className="hidden text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted sm:inline">
                Link expires {expiry}
              </span>
            ) : null}
            <Link
              href="/register/brand"
              className="text-micro text-themed-muted underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0a66ed]"
            >
              For brands
            </Link>
          </div>
        </div>

        {/* ── STATEMENT MOMENT 1: the masthead ───────────────────────── */}
        <header className="pb-8 pt-10 sm:pt-14">
          <p className="masthead-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#0a66ed] dark:text-[#7fb0ff]">
            For your approval
          </p>

          <h1 className="masthead-2 mt-4 font-display text-[clamp(3.25rem,11vw,8.5rem)] font-normal leading-[0.86] tracking-[-0.025em] [text-wrap:balance]">
            {data.campaignName ?? "This video"}
          </h1>

          <div className="masthead-3 mt-7 border-t border-themed-strong" />
        </header>

        {/* ── The spread ─────────────────────────────────────────────── */}
        <main className="grid gap-x-14 gap-y-12 pb-32 lg:grid-cols-12 lg:pb-44">
          {/* STATEMENT MOMENT 2: the plate. Pulled up out of the grid at
              desktop so it breaks the masthead rule instead of sitting
              politely under it. */}
          <div className="lg:col-span-6 lg:-mt-9">
            <div className="plate mx-auto w-fit rounded-sm lg:ml-0 lg:mr-auto bg-[#08090b] p-2 shadow-2xl ring-1 ring-[var(--border-strong)]">
              {data.videoUrl ? (
                // eslint-disable-next-line jsx-a11y/media-has-caption
                <video
                  controls
                  playsInline
                  preload="metadata"
                  poster={data.thumbnailUrl ?? undefined}
                  src={data.videoUrl}
                  className="block h-[min(58vh,620px)] w-auto max-w-full rounded-sm lg:h-[min(76vh,780px)]"
                />
              ) : (
                <div className="flex h-[min(60vh,560px)] w-[min(84vw,320px)] flex-col items-center justify-center px-6 text-center">
                  <p className="font-display text-2xl text-[var(--loud-text)]">
                    This video will not load
                  </p>
                  <p className="mt-3 text-[11px] uppercase leading-relaxed tracking-[0.14em] text-[var(--loud-muted)]">
                    Do not decide on a video you cannot watch. Ask whoever sent
                    you this link to send it again.
                  </p>
                </div>
              )}
            </div>

            <p className="mt-3 text-center text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted lg:text-left">
              The cut, exactly as it will publish
            </p>
          </div>

          {/* The copy column. */}
          <div className="space-y-10 lg:col-span-6 lg:pt-2">
            {/* The byline lives in the RIGHT RAIL, not under the masthead,
                so the plate can rise through the masthead rule on the left
                without covering the one line that tells a stranger who is
                asking. */}
            <section>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                {data.campaignLogoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={data.campaignLogoUrl}
                    alt=""
                    className="h-8 w-8 rounded-full object-cover ring-1 ring-[var(--border-strong)]"
                  />
                ) : null}
                <p className="text-[15px] text-themed">
                  Submitted by{" "}
                  <span className="font-display text-xl italic">
                    {data.creatorName ?? "the creator"}
                  </span>
                </p>
              </div>
              <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5 border-t border-themed pt-4 text-[11px] font-semibold uppercase tracking-[0.14em]">
                {platforms.length > 0 ? (
                  <>
                    <dt className="text-themed-muted">Goes to</dt>
                    <dd className="text-themed">
                      {platforms.join(", ")}
                    </dd>
                  </>
                ) : null}
                {when ? (
                  <>
                    <dt className="text-themed-muted">Publishes</dt>
                    <dd className="text-themed">{when}</dd>
                  </>
                ) : null}
              </dl>
            </section>

            {/* 01 — the caption, at reading scale rather than card scale. */}
            <section>
              <SectionMark n="01" label="Caption" />
              {captionText ? (
                <p className="font-display text-[clamp(1.375rem,2.4vw,1.75rem)] leading-[1.32] text-themed">
                  {captionText}
                </p>
              ) : (
                <p className="font-display text-[clamp(1.375rem,2.4vw,1.75rem)] italic leading-[1.32] text-themed-muted">
                  This post has no caption. It will publish with the hashtags
                  only.
                </p>
              )}
            </section>

            {/* 02 — the hashtags. Shown because what publishes is the caption
                PLUS these (lib/posts/final-caption.ts), and several are paid
                partnership disclosure tags the reviewer is on the hook for. */}
            <section>
              <SectionMark n="02" label="Hashtags" />
              {data.hashtags.length > 0 ? (
                <>
                  <ul className="flex flex-wrap gap-x-2 gap-y-2">
                    {data.hashtags.map((tag) => (
                      <li
                        key={tag}
                        className="rounded-sm bg-[var(--surface-tertiary)] px-2 py-1 text-[13px] text-themed"
                      >
                        {tag}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-3 text-[13px] leading-relaxed text-themed-muted">
                    These publish underneath the caption, in this order.
                  </p>
                </>
              ) : (
                <p className="text-[15px] italic text-themed-muted">
                  No hashtags are attached to this post.
                </p>
              )}
            </section>

            {/* 03 — the reference, when there is one. Most posts have none. */}
            {data.reference ? (
              <ReferencePlate reference={data.reference} />
            ) : null}

            {data.submittedFeedback ? (
              <section>
                <SectionMark n="04" label="Your note" />
                <p className="font-display text-lg italic leading-snug text-themed">
                  {data.submittedFeedback}
                </p>
              </section>
            ) : null}
          </div>
        </main>
      </div>

      {/* ── STATEMENT MOMENT 3: the decision slab ────────────────────── */}
      <footer className="sticky bottom-0 z-20 bg-[#0b0c0e] text-[#f3f2ef] dark:bg-[#f6f5f1] dark:text-[#0b0c0e]">
        <div className="mx-auto w-full max-w-[1220px] px-5 py-5 sm:px-8 sm:py-6">
          {pending && watchable ? (
            <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
              <div className="min-w-0">
                <h2 className="font-display text-[clamp(1.75rem,4.5vw,2.75rem)] leading-[0.95] tracking-[-0.02em]">
                  Your call.
                </h2>
                <details className="group mt-2">
                  <summary className="inline-flex cursor-pointer list-none text-micro text-[#a3a3a3] underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0a66ed] dark:text-[#525252]">
                    Add a note for the creator (optional)
                  </summary>
                  <textarea
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    maxLength={1000}
                    rows={3}
                    placeholder="What would you change, or what worked?"
                    aria-label="Note for the creator, optional"
                    className="mt-3 w-full max-w-md rounded-sm border border-[#404040] bg-transparent p-3 text-[15px] text-[#f3f2ef] placeholder:text-[#737373] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0a66ed] dark:border-[#a3a3a3] dark:text-[#0b0c0e]"
                  />
                </details>
              </div>

              {/* Full width on a phone: with `shrink-0` the row kept its
                  desktop intrinsic width and Approve rode over Deny. */}
              <div className="flex w-full gap-3 lg:w-auto lg:shrink-0">
                <button
                  type="button"
                  onClick={() => setDecided("DENIED")}
                  className="flex-none rounded-sm border border-[#737373] px-6 py-3.5 text-control transition-opacity hover:opacity-70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0a66ed]"
                >
                  Deny
                </button>
                <button
                  type="button"
                  onClick={() => setDecided("APPROVED")}
                  className="flex-1 rounded-sm bg-[#0a66ed] px-7 py-3.5 text-control text-[var(--color-primary-foreground)] transition-transform hover:scale-[1.015] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0a66ed] lg:flex-none"
                >
                  Approve for publishing
                </button>
              </div>
            </div>
          ) : pending ? (
            <div className="flex flex-col gap-2 lg:flex-row lg:items-baseline lg:gap-8">
              <h2 className="shrink-0 font-display text-[clamp(1.75rem,4.5vw,2.75rem)] leading-[0.95] tracking-[-0.02em]">
                Nothing to judge.
              </h2>
              <p className="max-w-prose text-[15px] leading-relaxed text-[#d4d4d4] dark:text-[#404040]">
                The video did not load, so there is no decision to make yet. Ask
                whoever sent you this link to send it again.
              </p>
            </div>
          ) : (
            <OutcomeSlab status={decided ?? data.status} when={when} />
          )}
        </div>
      </footer>
    </div>
  );
}

/**
 * The slab, once there is nothing left to decide. Same band, same weight, so
 * the page does not visually collapse after a decision. Copy stays coarse on
 * purpose: an anonymous reviewer is never told about our publishing pipeline.
 */
function OutcomeSlab({
  status,
  when,
}: {
  status: string;
  when: string | null;
}) {
  const COPY: Record<string, { title: string; body: string }> = {
    APPROVED: {
      title: "Approved.",
      body: "The creator has been told. Nothing else is needed from you.",
    },
    DENIED: {
      title: "Denied.",
      body: "The creator has been told this one is not going out.",
    },
    CHANGES_REQUESTED: {
      title: "Changes requested.",
      body: "Your note went to the creator.",
    },
    ALREADY_PUBLISHED: {
      title: "Already live.",
      body: "This video is on the creator's account. There is nothing to approve.",
    },
    SCHEDULED_NO_APPROVAL_NEEDED: {
      title: "No approval needed.",
      body: when
        ? `This UGC deal does not require a review. It publishes ${when}.`
        : "This UGC deal does not require a review.",
    },
    NO_APPROVAL_NEEDED: {
      title: "No approval needed.",
      body: "This UGC deal does not require a review, so there is nothing for you to do.",
    },
    CLOSED: {
      title: "Closed.",
      body: "This review is finished. Ask whoever sent the link if you need it reopened.",
    },
  };
  const copy = COPY[status] ?? COPY.CLOSED;

  return (
    <div className="flex flex-col gap-2 lg:flex-row lg:items-baseline lg:gap-8">
      <h2 className="shrink-0 font-display text-[clamp(1.75rem,4.5vw,2.75rem)] leading-[0.95] tracking-[-0.02em]">
        {copy.title}
      </h2>
      <p className="max-w-prose text-[15px] leading-relaxed text-[#d4d4d4] dark:text-[#404040]">
        {copy.body}
      </p>
    </div>
  );
}

/**
 * Scoped motion. Transform and opacity only.
 *
 * Plain keyframes, so they run everywhere and every element is visible at rest.
 *
 * `prefers-reduced-motion: reduce` sets every animation to none and restores
 * the resting transform, which is the whole motion budget going to zero while
 * the layout and the type stay exactly as loud.
 */
const EDITORIAL_CSS = `
.editorial .masthead-1,
.editorial .masthead-2,
.editorial .masthead-3 {
  animation: editorial-rise 620ms cubic-bezier(0.16, 1, 0.3, 1) both;
}
.editorial .masthead-1 { animation-delay: 40ms; }
.editorial .masthead-2 { animation-delay: 120ms; }
.editorial .masthead-3 { animation-delay: 240ms; }
.editorial .plate {
  animation: editorial-plate 760ms cubic-bezier(0.16, 1, 0.3, 1) both;
  animation-delay: 180ms;
}
@keyframes editorial-rise {
  from { opacity: 0; transform: translateY(14px); }
  to   { opacity: 1; transform: translateY(0); }
}
@keyframes editorial-plate {
  from { opacity: 0; transform: translateY(22px) scale(0.985); }
  to   { opacity: 1; transform: translateY(0) scale(1); }
}
@media (prefers-reduced-motion: reduce) {
  .editorial .masthead-1,
  .editorial .masthead-2,
  .editorial .masthead-3,
  .editorial .plate {
    animation: none !important;
    opacity: 1 !important;
    transform: none !important;
  }
  .editorial * { transition: none !important; }
}
`;
