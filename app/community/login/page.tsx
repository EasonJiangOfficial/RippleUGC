"use client";

/**
 * Community-branded login page.
 *
 * REUSES the exact same email-code 2FA flow as `app/login/page.tsx` — now
 * literally, via `components/auth/LoginForm`, instead of by a third copy of
 * the same state machine. It calls /api/auth/2fa/start first; a recognized
 * device proceeds straight to signIn, an unrecognized device (new browser /
 * new IP) is shown the 6-digit code step (/api/auth/2fa/verify) before signIn.
 * Community leaders are BRAND-role users, so the underlying auth is identical
 * for everyone — calling signIn("credentials") DIRECTLY here would be rejected
 * by the `authorize` 2FA gate (the device hasn't passed), locking community
 * leaders out; routing through start/verify is the fix.
 *
 * The only differences from the creator login are branding/copy, a fixed
 * `callbackUrl` of `/community/dashboard`, and that we intentionally DROP the
 * creator-login's "BRAND accounts must use the brand login" sign-out branch:
 * community leaders ARE brand-role, so that check would lock them out. The
 * `/community/*` layout + `requireCommunityLeader()` already gate non-community
 * accounts, so a wrong-type user is simply bounced after sign-in.
 */

import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { AuthShell, AUTH_ALT_LINK_CLASS } from "@/components/auth/AuthShell";
import { LoginForm } from "@/components/auth/LoginForm";
import { loginContinuationHref } from "@/lib/auth/login-continuation-href";
import { safeInternalPath } from "@/lib/safe-redirect";

export default function CommunityLoginPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  // Open-redirect guarded by safeInternalPath (same-origin in-app path only —
  // blocks absolute, protocol-relative, backslash, encoded-control-char, and
  // userinfo "@" payloads). Falls back to the community dashboard.
  const callbackUrl = safeInternalPath(
    searchParams?.get("callbackUrl"),
    "/community/dashboard",
  );

  // No BRAND sign-out branch here — community leaders ARE brand-role.
  const handleAuthenticated = async () => {
    router.push(loginContinuationHref(callbackUrl));
    router.refresh();
  };

  return (
    <AuthShell>
      <LoginForm
        eyebrow="Community access"
        description="Sign in to your community dashboard"
        googleCallbackUrl={loginContinuationHref(callbackUrl)}
        onAuthenticated={handleAuthenticated}
        altLink={
          <Link href="/login" className={AUTH_ALT_LINK_CLASS}>
            Looking for Creator login?
          </Link>
        }
      />
    </AuthShell>
  );
}
