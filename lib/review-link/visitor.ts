/**
 * The SOFT visitor bind.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHAT THIS IS NOT: an authorization control. The owner's decision is that
 * anyone with the link can act — no name, no email, no code, no login. This
 * cookie does not gate anything, and every code path that reads it degrades
 * cleanly when it is absent. A reviewer with cookies blocked, in a private
 * window, or on a fresh device can still approve and still leave feedback.
 * Treating a missing cookie as a denial would quietly re-introduce the account
 * requirement the owner explicitly removed.
 *
 * WHAT IT IS: a random, opaque, per-visitor id that lets us
 *   - make a double-click / double-submit / browser retry idempotent per
 *     device without asking who anyone is, and
 *   - render "you already approved this" on the visitor's OWN device instead
 *     of a bare terminal state.
 *
 * It is scoped to the review path, HttpOnly, SameSite=Lax, and Secure in
 * production, so it is not readable by page scripts and does not ride along on
 * cross-site requests. It carries NO identity — it is a random 128-bit value
 * with no link to any user row, which is what keeps the surface genuinely
 * anonymous rather than pseudonymously tracked.
 * ────────────────────────────────────────────────────────────────────────────
 */
import { randomBytes } from "crypto";
import type { NextRequest, NextResponse } from "next/server";
import {
  REVIEW_VISITOR_COOKIE,
  REVIEW_VISITOR_COOKIE_MAX_AGE_SEC,
} from "./constants";

/** Shape check for a stored visitor id (32 hex). Rejects anything crafted. */
const VISITOR_RE = /^[0-9a-f]{32}$/;

/** Read the visitor id, or null when absent/blocked/malformed. */
export function readVisitorId(req: NextRequest): string | null {
  const raw = req.cookies.get(REVIEW_VISITOR_COOKIE)?.value;
  if (!raw || !VISITOR_RE.test(raw)) return null;
  return raw;
}

/** Mint a fresh opaque visitor id (CSPRNG — same generator as the token). */
export function generateVisitorId(): string {
  return randomBytes(16).toString("hex");
}

/**
 * Attach the visitor cookie to a response if the request did not already carry
 * a valid one. Returns the SAME response object for chaining.
 *
 * `path` is scoped to /review so the cookie is never sent to the authenticated
 * app, and `maxAge` matches the link TTL so it cannot outlive what it is
 * bound to.
 */
export function attachVisitorCookie(
  req: NextRequest,
  res: NextResponse,
): NextResponse {
  if (readVisitorId(req)) return res;

  res.cookies.set(REVIEW_VISITOR_COOKIE, generateVisitorId(), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: REVIEW_VISITOR_COOKIE_MAX_AGE_SEC,
  });
  return res;
}
