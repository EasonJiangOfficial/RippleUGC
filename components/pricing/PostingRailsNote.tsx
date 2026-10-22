"use client";

/**
 * The one-sentence posting note under a price.
 *
 * ⬅️ The "phone vs non-phone posting" `i` is gone with boosted posting (owner,
 * 2026-10-21: *"boosted posting no longer exists"*). There is one way to post
 * now, and it is free on every plan; credits are for editing only.
 */
export const DECIDE_POSTING_OPTIONS_SUMMARY =
  "Posting is free on every plan. Credits are only for editing.";

/** The posting sentence, as a paragraph. */
export function PostingRailsNote({
  summary,
  className,
}: {
  readonly summary: string;
  readonly className?: string;
}) {
  return <p className={className}>{summary}</p>;
}
