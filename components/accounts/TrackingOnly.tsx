"use client";

/**
 * The "Tracking only" chip and line for an account added by username.
 *
 * A coach adds a student's account by its public handle (provider
 * PUBLIC_HANDLE, lib/connected-account/rails.ts). Ripple reads its public posts
 * and views; nobody can post to it through Ripple until the student logs in to
 * it. Owner, 2026-11-03: "if they want to post tell them to connect their
 * accounts again to post".
 *
 * One file so the Accounts page and the UGC deal page say the same words with
 * the same chip. Display only: what stops a post is the token check on the
 * server, never this.
 */

import { Eye } from "lucide-react";
import { Badge } from "@/components/shadcn/badge";

export const TRACKING_ONLY_LABEL = "Tracking only";
export const TRACKING_ONLY_LINE =
  "Views update on their own. Log in to post from Ripple.";

/** Greyscale: a label, not a warning. Nothing is wrong with the account. */
export function TrackingOnlyBadge() {
  return (
    <Badge variant="default" data-testid="tracking-only-badge">
      <Eye aria-hidden="true" />
      {TRACKING_ONLY_LABEL}
    </Badge>
  );
}

/**
 * The line under a tracking-only row. With `onLogIn` the words "Log in" are
 * the button (the deal page, whose rows have no footer); without it the host
 * renders its own Log in button (the Accounts card footer).
 */
export function TrackingOnlyNote({
  onLogIn,
  className = "",
}: {
  onLogIn?: () => void;
  className?: string;
}) {
  return (
    <p className={`text-caption leading-relaxed text-themed-muted ${className}`}>
      Views update on their own.{" "}
      {onLogIn ? (
        <button
          type="button"
          onClick={onLogIn}
          className="rounded font-medium text-[var(--link)] underline underline-offset-2 transition-colors duration-state ease-state hover:text-[var(--color-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
        >
          Log in
        </button>
      ) : (
        "Log in"
      )}{" "}
      to post from Ripple.
    </p>
  );
}
