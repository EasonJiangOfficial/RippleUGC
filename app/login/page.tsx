"use client";

import { signOut } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { AuthShell, AUTH_ALT_LINK_CLASS, AUTH_LINK_CLASS } from "@/components/auth/AuthShell";
import { LoginForm } from "@/components/auth/LoginForm";
import { safeInternalPath } from "@/lib/safe-redirect";
import {
  resolveLoginRedirect,
  type AccountHomeUser,
} from "@/lib/account-home";

/**
 * Creator login. The 2FA state machine, the Google button, the credential
 * fields and the code step all live in `components/auth/LoginForm` — shared
 * with /login/brand and /community/login, which re-implemented the same flow
 * three times before this. What stays here is the ONLY thing that is actually
 * this entry's: what happens after NextAuth accepts the credentials (the
 * brand-role bounce, the VA / editor / coaching landings). Every guard below
 * is unchanged.
 */
export default function LoginPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawCallback = searchParams?.get("callbackUrl") ?? "";
  // Open-redirect guarded by safeInternalPath: only a same-origin in-app path
  // is honored; absolute, protocol-relative, backslash, encoded-control-char,
  // and userinfo "@" payloads fall back to /dashboard. rawCallback is kept raw
  // for the coach-landing default-vs-deeplink check below.
  // Default landing = Auto Poster (the creator home). Google OAuth can't
  // know the role pre-auth; non-creator sessions get bounced to their own
  // workspace by the role guards, same as the old /dashboard default did.
  const callbackUrl = safeInternalPath(rawCallback, "/posts/create");

  const handleAuthenticated = async () => {
    // Brand accounts must use the brand login
    const sessionRes = await fetch("/api/auth/session");
    const session = await sessionRes.json();
    const role = session?.user?.role;

    if (role === "BRAND") {
      // The creator login never leaves a BRAND session active.
      await signOut({ redirect: false });
      // Dual-account bridge (#60): a brand/community owner who came from the
      // creator-signup bridge arrives here with a valid internal callbackUrl
      // (e.g. /enable-creator). Forward it to the brand login so the post-auth
      // destination survives this bounce — the ONLY way the bridge can land a
      // brand owner on the enable step without an unauthenticated observer ever
      // being told which login applied (anti-enumeration). Open-redirect guarded
      // by safeInternalPath (same-origin in-app path only — blocks absolute,
      // protocol-relative, backslash, encoded-control-char, and userinfo "@"
      // payloads). An empty result ⇒ no usable callbackUrl ⇒ the unchanged
      // error message.
      const fwd = safeInternalPath(rawCallback, "");
      if (fwd) {
        router.push(`/login/brand?callbackUrl=${encodeURIComponent(fwd)}`);
        return;
      }
      return "This is the creator login. Sign in at /login/brand with your brand account.";
    }

    // VA / editor / coaching-account / default-creator landing: ONE shared
    // rule (lib/account-home.ts resolveLoginRedirect) also used by the
    // already-signed-in guard in middleware.ts, so the two can never drift.
    // VA and editor land unconditionally on their bare workspace root
    // (deep-link callbackUrls into a creator/brand page would just be
    // bounced back there by the role-confinement middleware anyway); a
    // coaching account homes in its org workspace unless an explicit
    // callbackUrl deep link overrides it; everyone else gets the
    // account-home default (Auto Poster for creators).
    const sessionUser = session?.user as AccountHomeUser | undefined;
    router.push(resolveLoginRedirect(sessionUser, rawCallback));
    router.refresh();
  };

  return (
    <AuthShell>
      <LoginForm
        eyebrow="Creator access"
        description="Sign in to your account"
        googleCallbackUrl={callbackUrl}
        onAuthenticated={handleAuthenticated}
        footer={
          <>
            Don&apos;t have an account?{" "}
            <Link href="/register" className={AUTH_LINK_CLASS}>
              Create one
            </Link>
          </>
        }
        altLink={
          <Link href="/login/brand" className={AUTH_ALT_LINK_CLASS}>
            Looking for Brand login?
          </Link>
        }
      />
    </AuthShell>
  );
}
