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
import { safeInternalPath } from "@/lib/safe-redirect";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { AlertCircle, ShieldCheck } from "lucide-react";
import { motion } from "framer-motion";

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
    router.push(callbackUrl);
    router.refresh();
  };

  return (
    <AuthShell>
      {twoFactor ? (
        <>
          <div className="mb-5 text-center">
            <div className="mb-3 inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]">
              <ShieldCheck size={20} className="text-[var(--color-primary)]" />
            </div>
            <h1 className="text-heading-3 text-themed">
              Enter your code
            </h1>
            <p className="mt-1.5 text-sm text-themed-muted">
              We emailed a 6-digit code{emailHint ? ` to ${emailHint}` : ""}.
              It expires in 10 minutes.
            </p>
            {codeDelayed && (
              <p className="mt-2 text-xs text-[var(--color-warning)]">
                We&apos;re having trouble sending email right now, so your
                code may take a minute or two to arrive.
              </p>
            )}
          </div>

          <AuthCard>
            <form onSubmit={handleVerifyCode} className="space-y-3">
              {error && (
                <motion.div
                  initial={{ opacity: 0, y: -10 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="flex items-center gap-2 rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] p-2.5 text-sm text-[var(--color-danger)]"
                >
                  <AlertCircle size={16} />
                  <p>{error}</p>
                </motion.div>
              )}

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
            className="mt-4 w-full text-center text-xs text-themed-dim transition-colors hover:text-themed-muted"
          >
            Use a different account
          </button>
        </>
      ) : (
        <>
          <div className="mb-5 text-center">
            <h1 className="text-heading-3 text-themed">
              Welcome back
            </h1>
            <p className="mt-1.5 text-sm text-themed-muted">
              Sign in to your community dashboard
            </p>
          </div>

          <AuthCard>
            <GoogleAuthButton
              onClick={handleGoogleSignIn}
              loading={isGoogleLoading}
              label="Sign in with Google"
            />

            <AuthDivider />

            <form onSubmit={handleSubmit} className="space-y-4">
              {error && (
                <motion.div
                  initial={{ opacity: 0, y: -10 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="flex items-center gap-2 rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] p-2.5 text-sm text-[var(--color-danger)]"
                >
                  <AlertCircle size={16} />
                  <p>{error}</p>
                </motion.div>
              )}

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
                <div className="mt-1.5 flex justify-end">
                  <Link
                    href="/forgot-password"
                    className="text-xs text-themed-dim transition-colors hover:text-themed-muted"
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

          <div className="mt-4 text-center text-xs text-themed-dim">
            <Link href="/login" className="transition-colors hover:text-themed-muted">
              Looking for Creator login?
            </Link>
          </div>
        </>
      )}
    </AuthShell>
  );
}
