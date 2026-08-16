import type { Metadata } from "next";
import Link from "next/link";
import { AuthShell, AuthCard } from "@/components/auth/AuthShell";
import { safeInternalPath } from "@/lib/safe-redirect";

/**
 * /auth/notice — the neutral landing page for a FAILED or EXPIRED sign-in.
 *
 * WHY THIS EXISTS (Google Safe Browsing "deceptive site", recurring):
 *   The flagged chain was `/api/auth/callback/google?code=…&state=…&scope=…`
 *   → 302 → `/login` — a page with an email field and a password field. A URL
 *   carrying OAuth credentials that lands on a credential form is the textbook
 *   shape of a phishing kit, and the classifier cannot see that our redirect is
 *   validated. It only sees the pattern.
 *
 *   So OAuth failures land HERE instead: no email input, no password input,
 *   no form at all. Just an explanation and a LINK the user chooses to follow.
 *   A page that merely says "sign in again" cannot be a credential-harvesting
 *   page, so the chain no longer matches.
 *
 * RESUME IS PRESERVED (lib/oauth-callback.ts:327): the `callbackUrl` the caller
 * passed rides through onto the sign-in link, so re-authenticating still
 * resumes the connect flow the user started. Only the shape changed — one extra
 * click, and the path stays RELATIVE (never an absolute URL, see
 * lib/safe-redirect.ts relativizeInternalCallback).
 *
 * Public and shell-less: it renders for a logged-OUT visitor. It sits under
 * /auth/* which no middleware guard claims, so nothing bounces it to /login.
 */

export const metadata: Metadata = {
  title: "Sign-in notice · RippleUGC",
  robots: { index: false, follow: false },
};

interface Notice {
  heading: string;
  body: string;
}

/**
 * Map a failure code to user-facing copy. Codes come from two places:
 * NextAuth's own error vocabulary (OAuthCallback, OAuthAccountNotLinked, …)
 * and our own OAuth-connect codes (session_expired,
 * oauth_temporarily_unavailable). Anything unrecognised gets the generic
 * message — never the raw code, which would be both meaningless and a
 * reflected-content surface.
 */
function noticeFor(reason: string): Notice {
  switch (reason) {
    case "session_expired":
      return {
        heading: "Your session expired",
        body: "You were signed out while connecting your account. Sign in again and we'll pick up right where you left off.",
      };
    case "oauth_temporarily_unavailable":
      return {
        heading: "Google sign-in is unavailable",
        body: "We couldn't finish setting up your Google sign-in just now. This is usually temporary — please try again in a moment.",
      };
    case "OAuthAccountNotLinked":
      return {
        heading: "This email already has an account",
        body: "You first signed up with an email and password. Sign in that way, then link Google from your settings.",
      };
    case "AccessDenied":
      return {
        heading: "Sign-in was cancelled",
        body: "You didn't grant access, so nothing was connected. You can try again whenever you're ready.",
      };
    default:
      return {
        heading: "Sign-in didn't complete",
        body: "Something interrupted the sign-in and it didn't go through. Nothing was changed on your account — please try again.",
      };
  }
}

export default async function AuthNoticePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const raw = (v: string | string[] | undefined) =>
    Array.isArray(v) ? v[0] : v;

  const { heading, body } = noticeFor(raw(params.reason) ?? "");

  // Open-redirect guarded exactly like every other callbackUrl reader: an
  // external / protocol-relative / control-char payload collapses to "" and
  // the link falls back to a bare /login.
  const callbackUrl = safeInternalPath(raw(params.callbackUrl), "");
  const signInHref = callbackUrl
    ? `/login?callbackUrl=${encodeURIComponent(callbackUrl)}`
    : "/login";

  return (
    <AuthShell>
      <div className="mb-5 text-center">
        <h1 className="text-2xl font-bold tracking-tight text-themed">
          {heading}
        </h1>
      </div>

      <AuthCard>
        <p className="text-sm leading-relaxed text-themed-muted">{body}</p>

        <Link
          href={signInHref}
          className="mt-5 flex h-11 w-full items-center justify-center rounded-xl bg-primary text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
        >
          Go to sign in
        </Link>

        <Link
          href="/"
          className="mt-3 block text-center text-xs text-themed-dim transition-colors hover:text-themed-muted"
        >
          Back to home
        </Link>
      </AuthCard>
    </AuthShell>
  );
}
