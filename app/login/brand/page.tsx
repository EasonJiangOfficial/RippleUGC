"use client";

import { signOut } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { AuthShell, AUTH_ALT_LINK_CLASS, AUTH_LINK_CLASS } from "@/components/auth/AuthShell";
import { LoginForm } from "@/components/auth/LoginForm";
import { safeInternalPath } from "@/lib/safe-redirect";

/**
 * Brand login. Shares the 2FA state machine with /login and /community/login
 * via `components/auth/LoginForm`; only the brand-role assertion and the
 * redirect target are this entry's own, and both are unchanged.
 */
export default function BrandLoginPage() {
  const router = useRouter();
  // Honor a validated internal callbackUrl so the dual-account bridge (#60) can
  // land a brand/community owner on the enable step (/enable-creator) after the
  // creator-login bounce forwards them here. Open-redirect guarded by
  // safeInternalPath: anything that is not a same-origin in-app path — absolute,
  // protocol-relative ("//evil.com"), backslash ("/\\evil.com"), an encoded
  // control char, or a userinfo "@" — falls back to the brand dashboard.
  const searchParams = useSearchParams();
  const callbackUrl = safeInternalPath(
    searchParams?.get("callbackUrl"),
    "/brand/dashboard",
  );

  const handleAuthenticated = async () => {
    // Verify this is a brand account — creators must use the creator login
    const sessionRes = await fetch("/api/auth/session");
    const session = await sessionRes.json();
    const role = session?.user?.role;

    if (role !== "BRAND") {
      // Sign them out of the just-created session so they aren't left in an
      // inconsistent state, then show a clear error.
      await signOut({ redirect: false });
      return "This is the brand login. Use the creator login to sign in with this account.";
    }

    // The destination is the validated callbackUrl (default /brand/dashboard)
    // — see its guard above.
    router.push(callbackUrl);
    router.refresh();
  };

  return (
    <AuthShell>
      <LoginForm
        eyebrow="Brand access"
        description="Sign in to your brand dashboard"
        googleCallbackUrl={callbackUrl}
        onAuthenticated={handleAuthenticated}
        footer={
          <>
            Don&apos;t have an account?{" "}
            <Link href="/register/brand" className={AUTH_LINK_CLASS}>
              Talk to Sales
            </Link>
          </>
        }
        altLink={
          <Link href="/login" className={AUTH_ALT_LINK_CLASS}>
            Looking for Creator login?
          </Link>
        }
      />
    </AuthShell>
  );
}
