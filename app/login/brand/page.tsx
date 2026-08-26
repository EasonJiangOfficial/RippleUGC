"use client";

import { signOut } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  AUTH_LINK,
  AUTH_LINK_MUTED,
  AuthCard,
  AuthDivider,
  AuthHeading,
  AuthNotice,
  AuthShell,
  GoogleAuthButton,
} from "@/components/auth/AuthShell";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ShieldCheck } from "lucide-react";
import { startTwoFactor, verifyTwoFactorCode } from "@/lib/auth/client";
import { safeInternalPath } from "@/lib/safe-redirect";

/**
 * Brand login — same AuthCard layout as the creator login (Google-first,
 * "or continue with", labeled fields, footer strip). Auth behavior (2FA
 * start / verify, brand-role assertion, redirect) is unchanged; the RIPPLE x
 * LINEAR pass replaced the hardcoded blue/red literals with tokens.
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
      {twoFactor ? (
        <>
          <AuthHeading icon={ShieldCheck} title="Enter your code">
            We emailed a 6-digit code{emailHint ? ` to ${emailHint}` : ""}. It
            expires in 10 minutes.
          </AuthHeading>

          <AuthCard>
            <form onSubmit={handleVerifyCode} className="space-y-3">
              {codeDelayed && (
                <AuthNotice tone="warning">
                  We&apos;re having trouble sending email right now, so your
                  code may take a minute or two to arrive.
                </AuthNotice>
              )}
              {error && <AuthNotice>{error}</AuthNotice>}

              <Input
                className="h-11"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="6-digit code"
                aria-label="6-digit code"
                icon={ShieldCheck}
                value={code}
                onChange={(e) =>
                  setCode(e.target.value.replace(/\D/g, "").slice(0, 6))
                }
                required
              />

              <Button
                type="submit"
                variant="primary"
                className="h-11 w-full text-sm"
                isLoading={isLoading}
                disabled={code.length !== 6}
              >
                Verify and sign in
              </Button>
            </form>
          </AuthCard>

          <button
            type="button"
            onClick={() => {
              setTwoFactor(false);
              setCode("");
              setError("");
            }}
            className={`mt-4 text-[13px] ${AUTH_LINK_MUTED}`}
          >
            Use a different account
          </button>
        </>
      ) : (
        <>
          <AuthHeading title="Welcome back">
            Sign in to your brand dashboard
          </AuthHeading>

          <AuthCard
            footer={
              <>
                Don&apos;t have an account?{" "}
                <Link href="/register/brand" className={AUTH_LINK}>
                  Talk to Sales
                </Link>
              </>
            }
          >
            <GoogleAuthButton
              onClick={handleGoogleSignIn}
              loading={isGoogleLoading}
              label="Sign in with Google"
            />

            <AuthDivider />

            <form onSubmit={handleSubmit} className="space-y-4">
              {error && <AuthNotice>{error}</AuthNotice>}

              <Input
                label="Email address"
                className="h-11"
                type="email"
                placeholder="you@example.com"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />

              <div>
                <Input
                  label="Password"
                  className="h-11"
                  type="password"
                  revealable
                  placeholder="••••••••"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
                <div className="mt-2 flex justify-end">
                  <Link
                    href="/forgot-password"
                    className={`text-[12px] ${AUTH_LINK_MUTED}`}
                  >
                    Forgot password?
                  </Link>
                </div>
              </div>

              <Button
                type="submit"
                variant="primary"
                className="h-11 w-full text-sm"
                isLoading={isLoading}
              >
                Sign In
              </Button>
            </form>
          </AuthCard>

          <div className="mt-4 text-[13px]">
            <Link href="/login" className={AUTH_LINK_MUTED}>
              Looking for Creator login?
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
