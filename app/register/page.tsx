"use client";
import { loginContinuationHref } from "@/lib/auth/login-continuation-href";

import { useEffect, useState } from "react";
import { signIn } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  AUTH_LINK,
  AUTH_LINK_MUTED,
  AuthCard,
  AuthCodeInput,
  AuthDivider,
  AuthHeading,
  AuthNotice,
  AuthShell,
  GoogleAuthButton,
  AUTH_ALT_LINK_CLASS,
  AUTH_LINK_CLASS,
} from "@/components/auth/AuthShell";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ShieldCheck } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { stashPendingInviteToken } from "@/lib/invites/pending-invite-storage";
import { safeInternalPath } from "@/lib/safe-redirect";
import { TRIAL_INCLUDES_SENTENCE, TRIAL_TOTAL_DAYS } from "@/app/trial-copy";
import { SOLD_TIERS } from "@/lib/pricing-display";
import {
  BILLING_INTERVALS,
  parseBillingInterval,
} from "@/lib/pricing/interval";

/** Mirrors the server's `min(8)` so the ordinary case never round-trips. */
const MIN_PASSWORD_LENGTH = 8;

/**
 * RIPPLE x LINEAR redesign: left-aligned heading above a token-driven
 * AuthCard — Google first, "or continue with", labeled fields, footer strip.
 * ALL auth behavior below (register POST, email verification step, resend
 * cooldown, auto sign-in after verify, callbackUrl handling, error + loading
 * states, links) is unchanged from the previous layout.
 *
 * The subheading now IMPORTS the trial promise from app/trial-copy.ts rather
 * than making its own claim, so it cannot drift from what /pricing and the
 * landing page say (app/__tests__/trial-copy.test.ts).
 */
export default function RegisterPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  // Capture ?inviteToken=... so PendingInviteResolver auto-accepts it once the
  // new account is authenticated (works for email + Google signup alike).
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const inviteToken = new URLSearchParams(window.location.search).get(
        "inviteToken",
      );
      if (inviteToken) stashPendingInviteToken(inviteToken);
    } catch {
      // noop
    }
  }, []);
  // Public sign-up is creator-only — brand & community accounts are provisioned
  // by the team (admin panel), never self-created.
  const [role] = useState<"CREATOR" | "BRAND">("CREATOR");

  // EDITOR ARRIVAL (via /editors → /become-editor → here): the account being
  // created is identical (the editor seat is minted at manual approval, not at
  // signup), but the FRAMING must not talk to an editor as if they were a
  // creator.
  //
  // ⚠️ READ DURING RENDER, NOT IN AN EFFECT. This was `useState(false)` + a
  // `useEffect` that read `window.location.search`, with a comment claiming the
  // effect was needed "so SSR markup and hydration agree". The cost of that was
  // a FIRST RENDER where `isEditorArrival` is false: the eyebrow said "Creator
  // sign-up" and — the part that actually hurt — the "Already have an account?"
  // link pointed at a bare `/login`. An editor who clicked it in that window
  // authenticated and landed on their default home with nothing pointing back
  // at applying. Codex caught this after two earlier passes had each closed a
  // different door on the same bug.
  // `useSearchParams()` is available during render and is what the rest of the
  // app already uses for exactly this (app/community/login/page.tsx), so there
  // is no hydration gap to paper over.
  const searchParams = useSearchParams();
  const isEditorArrival =
    searchParams?.get("callbackUrl") === "/become-editor";

  // S3 — the tier the visitor clicked on a pricing card ("Choose Lite").
  // Read raw here purely to SHOW it and to post it; the value that actually
  // drives routing is the one the SERVER validated and echoed back
  // (`selectedTier` below). A query param is never trusted on its own.
  const requestedTier = (searchParams?.get("plan") ?? "").trim().toLowerCase();
  // "lite" → "Lite" — matches the landing card names exactly, so no map.
  const requestedTierLabel = (SOLD_TIERS as readonly string[]).includes(
    requestedTier,
  )
    ? requestedTier.charAt(0).toUpperCase() + requestedTier.slice(1)
    : null;
  /**
   * ⛳ AND THE BILLING INTERVAL THEY CHOSE ON THE SAME CARD (2026-09-04).
   *
   * The landing page's plan cards sit under a Monthly/Yearly toggle, and the
   * choice used to die here: this page forwarded only `plan` to `/pricing`,
   * which then opened on its own hard-coded yearly default. Somebody who
   * deliberately switched to Monthly and signed up met a yearly checkout card.
   *
   * ⚠️ VALIDATED, NEVER PASSED THROUGH. `parseBillingInterval` accepts only
   * the two intervals this product sells; anything else forwards NOTHING and
   * `/pricing` keeps its own default, which is the same behaviour as a visitor
   * who arrived without the param at all.
   *
   * ⛔ NOT A GRANT, exactly like `requestedTier` two lines up: it preselects a
   * card and nothing more. The tier that drives routing is still the one the
   * SERVER echoed back.
   */
  const requestedInterval = searchParams?.get("interval") ?? null;
  const forwardedInterval = (BILLING_INTERVALS as readonly string[]).includes(
    (requestedInterval ?? "").trim().toLowerCase(),
  )
    ? `&interval=${parseBillingInterval(requestedInterval, "monthly")}`
    : "";
  /** `/pricing`, carrying both answers. One builder, used by both hops. */
  const pricingHref = (tier: string) =>
    `/pricing?plan=${tier}${forwardedInterval}`;
  const [selectedTier, setSelectedTier] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [emailTaken, setEmailTaken] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);

  // Verification step
  const [step, setStep] = useState<"register" | "verify">("register");
  const [code, setCode] = useState("");

  // Resend-code state. The cooldown is purely client-side UX (the API has its
  // own hard rate limit); the notice is deliberately neutral — the resend API
  // returns the same generic 200 for every outcome (anti-enumeration), so the
  // UI must not pretend to know more than the server tells it.
  const [resendCooldown, setResendCooldown] = useState(0);
  const [resendNotice, setResendNotice] = useState("");
  const [isResending, setIsResending] = useState(false);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setTimeout(() => setResendCooldown((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [resendCooldown]);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError("");
    setEmailTaken(false);

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      setError("Please enter a valid email address (e.g. name@example.com)");
      setIsLoading(false);
      return;
    }

    // S1 — a password under 8 chars is the ORDINARY path, not an edge case.
    // Catch it here so the common mistake never round-trips to the server (the
    // server still rejects it; this is the fast, quiet half).
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
      setIsLoading(false);
      return;
    }

    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // `plan` is the raw query param; the server validates it against the
        // real sold-tier list and hands back what it accepted.
        body: JSON.stringify({ name, email, password, role, plan: requestedTier || undefined }),
      });

      const data = await res.json();
      if (res.status === 409) { setEmailTaken(true); return; }
      if (!res.ok) throw new Error(data.error || "Registration failed");

      setSelectedTier(typeof data.plan === "string" ? data.plan : null);
      setStep("verify");
    } catch (err: any) {
      setError(err.message || "An unexpected error occurred");
    } finally {
      setIsLoading(false);
    }
  };

  const handleResend = async () => {
    if (resendCooldown > 0 || isResending) return;
    setIsResending(true);
    // Honest outcomes (Bugbot: a 429/500 used to show the success notice and
    // arm the cooldown, leaving users waiting on a code that was never sent):
    //  - 2xx  → neutral success notice + 60s cooldown.
    //  - 429  → "wait" notice + cooldown matching the server's retry window
    //           (the server IS enforcing a wait; let the UI mirror it).
    //  - other failures (5xx / network) → failure notice, NO cooldown so the
    //    user can retry immediately.
    try {
      const res = await fetch("/api/auth/resend-verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      if (res.ok) {
        setResendNotice("If that email needs verification, a new code was sent.");
        setResendCooldown(60);
      } else if (res.status === 429) {
        const data = await res.json().catch(() => ({}) as { error?: string });
        const secs = /(\d+) seconds/.exec(data.error ?? "")?.[1];
        setResendNotice(
          "Too many requests. Please wait a moment before trying again.",
        );
        setResendCooldown(secs ? Number(secs) : 60);
      } else {
        setResendNotice(
          "Couldn't send a code right now. Please try again.",
        );
      }
    } catch {
      setResendNotice("Couldn't send a code right now. Please try again.");
    }
    setIsResending(false);
  };

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError("");

    try {
      const res = await fetch("/api/auth/verify-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, code }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Verification failed");

      // Email ownership was just proven by the verify-email code above. The
      // verify-email API ALREADY established this device's trust + 2fa-passed
      // state server-side (see lib/auth/establish-device.ts) and set the
      // rc_device cookie on its response, so the credential 2FA gate admits the
      // auto sign-in below WITHOUT a redundant emailed code. Nothing to do on
      // the client — there is no public password-only trust endpoint to call.

      // Auto sign-in after verification
      const result = await signIn("credentials", {
        redirect: false,
        email,
        password,
      });

      if (result?.error) {
        // The account IS verified now — only the auto sign-in failed. That
        // happens when the password typed here is not the one on the account
        // (see the re-register note in the register route: an unverified row's
        // passwordHash is deliberately never overwritten). Sending them back to
        // a form that now 409s is the "bricked account" defect; send them to
        // sign-in, where "Forgot password?" is one click away.
        router.push("/login?verified=1");
        return;
      }

      // Honor an internal ?callbackUrl=... (e.g. returning to an /invite/[code]
      // landing page) for creators; brands always head to brand onboarding.
      const cb =
        typeof window !== "undefined"
          ? new URLSearchParams(window.location.search).get("callbackUrl")
          : null;
      // Open-redirect guarded by safeInternalPath (same-origin in-app path only).
      const safeCb = safeInternalPath(cb, "");
      // S3 — honour the pricing card that was clicked. The trial is full Max
      // for everyone (nothing was granted), so the tier is a DESTINATION: land
      // on its checkout surface with the card preselected. An explicit
      // callbackUrl still wins; a plain /register signup still goes to
      // /dashboard exactly as before.
      const tierTarget = selectedTier ? pricingHref(selectedTier) : "";
      router.push(safeCb || tierTarget || "/dashboard");
    } catch (err: any) {
      setError(err.message || "An unexpected error occurred");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <AuthShell>
      <AnimatePresence mode="wait">
        {step === "register" ? (
          <motion.div
            key="register"
            initial={{ opacity: 0, x: -20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -20 }}
            transition={{ duration: 0.2 }}
          >
            {/*
              MERGE REPAIR (v2/catchup): the eyebrow and the tier line were
              dropped when this heading was rewritten. Both are load-bearing —
              the eyebrow is the only thing telling an editor arrival it is not
              a creator sign-up, and the tier line is what stops "Choose Lite"
              silently reading as Max on the very next screen.
            */}
            <AuthHeading
              eyebrow={isEditorArrival ? "Editor sign-up" : "Creator sign-up"}
              title="Create your account"
              description={
                isEditorArrival
                  ? "One account, then apply for editor access on the next step"
                  : requestedTierLabel
                    ? `${requestedTierLabel} it is. Your first ${TRIAL_TOTAL_DAYS} days are free on full Max, then you pick ${requestedTierLabel}`
                    : TRIAL_INCLUDES_SENTENCE
              }
            />

            <AuthCard
              footer={
                <>
                  Already have an account?{" "}
                  {/*
                    ⚠️ CARRY THE EDITOR DESTINATION. This was a bare `/login`,
                    and it is the path MOST existing editors take: they arrive
                    from /editors, see "Already have an account?", and click it
                    WITHOUT ever submitting the form. The 409 bridge below only
                    catches the ones who submit first, so fixing that alone left
                    the ordinary route still dropping the callback and landing
                    them on their default home with no way back to applying.
                    Same literal as the 409 bridge — keep the two in step.
                  */}
                  <Link
                    href={
                      isEditorArrival
                        ? "/login?callbackUrl=%2Fbecome-editor"
                        : "/login"
                    }
                    className={AUTH_LINK}
                  >
                    Sign in
                  </Link>
                </>
              }
            >
              <GoogleAuthButton
                onClick={async () => {
                  setIsGoogleLoading(true);
                  try {
                    // Editor arrivals must land back on the application step —
                    // the fixed /dashboard target would strand them on the
                    // creator surface with their application never made.
                    await signIn("google", {
                      // Editor arrivals stay on the apply step. A pricing-card
                      // click carries the validated sold-tier as a DESTINATION
                      // (the trial is still Max for everyone — nothing is
                      // granted here). A bare /register still lands on
                      // /dashboard, matching the email path.
                      callbackUrl: isEditorArrival
                        ? "/become-editor"
                        : loginContinuationHref(requestedTierLabel
                          ? pricingHref(requestedTier)
                          : "/dashboard"),
                    });
                  } catch {
                    setError("Failed to start Google sign-up");
                    setIsGoogleLoading(false);
                  }
                }}
                loading={isGoogleLoading}
                label="Sign up with Google"
              />

              <AuthDivider />

              <form onSubmit={handleRegister} className="space-y-4">
                {emailTaken && (
                  <AuthNotice tone="warning" data-testid="existing-email-bridge">
                    {/*
                      Anti-enumeration (feature #60): DELIBERATELY uniform,
                      non-confirmatory copy. It must NOT confirm the account
                      exists, NOR reveal its role (brand / community / staff /
                      admin) NOR whether a creator account is already enabled —
                      an unauthenticated observer learns nothing here beyond what
                      the register route's (directive-frozen) 409 already implies.
                      The bridge routes through the NORMAL login machinery with a
                      FIXED internal callbackUrl — never the email, never
                      credentials, never a role-specific login URL (which would
                      leak the role). After the user AUTHENTICATES (proving they
                      own the account — the binding security rail), that step
                      turns the right thing on.

                      TWO destinations, not one: an EDITOR arrival (/editors →
                      /become-editor → here) must bridge BACK to /become-editor,
                      not /enable-creator — /enable-creator would turn on the
                      CREATOR side of an existing account and strand the visitor
                      who came here to apply as an editor. Every other arrival
                      keeps the original /enable-creator target.
                    */}
                    This email may already have an account.{" "}
                    <Link
                      href={
                        isEditorArrival
                          ? "/login?callbackUrl=%2Fbecome-editor"
                          : "/login?callbackUrl=%2Fenable-creator"
                      }
                    >
                      Sign in to continue
                    </Link>
                  </AuthNotice>
                )}
                {error && !emailTaken && (
                  <AuthNotice role="alert">{error}</AuthNotice>
                )}

                <Input
                  label="Full Name"
                  className="h-11"
                  type="text"
                  placeholder="Your name"
                  autoComplete="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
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
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    // Native constraint validation does the work for free —
                    // the browser blocks submit and explains why, before any
                    // JS or network hop.
                    minLength={MIN_PASSWORD_LENGTH}
                    aria-describedby="password-requirement"
                  />
                  <p
                    id="password-requirement"
                    className="mt-2 text-body-sm text-themed-dim"
                  >
                    At least {MIN_PASSWORD_LENGTH} characters.
                  </p>
                </div>

                <Button
                  type="submit"
                  variant="primary"
                  className="h-11 w-full text-body"
                  isLoading={isLoading}
                >
                  Continue
                </Button>
              </form>
            </AuthCard>

            <div className="mt-4 text-[13px]">
              <Link href="/register/brand" className={AUTH_LINK_MUTED}>
                Want a managed brand account? Talk to sales
              </Link>
            </div>
          </motion.div>
        ) : (
          <motion.div
            key="verify"
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 20 }}
            transition={{ duration: 0.2 }}
          >
            <AuthHeading icon={ShieldCheck} title="Verify Email">
              We sent a 6-digit code to{" "}
              <span className="font-medium text-[var(--text-primary)]">
                {email}
              </span>
            </AuthHeading>

            <AuthCard>
              <form onSubmit={handleVerify} className="space-y-3">
                {error && <AuthNotice role="alert">{error}</AuthNotice>}

                <AuthCodeInput
                  aria-label="6-digit code"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  required
                />

                <Button
                  type="submit"
                  variant="primary"
                  className="h-11 w-full text-body"
                  isLoading={isLoading}
                >
                  Verify & Sign In
                </Button>
              </form>

              <div className="mt-4 space-y-1.5 text-[13px] leading-[1.45] text-[var(--text-muted)]">
                {resendNotice && <p>{resendNotice}</p>}
                <p>
                  Didn&apos;t get it?{" "}
                  <button
                    type="button"
                    onClick={handleResend}
                    disabled={resendCooldown > 0 || isResending}
                    className={`${AUTH_LINK} disabled:cursor-not-allowed disabled:no-underline disabled:opacity-50`}
                  >
                    {resendCooldown > 0
                      ? `Resend code (${resendCooldown}s)`
                      : "Resend code"}
                  </button>
                  {" · "}
                  <button
                    type="button"
                    onClick={() => setStep("register")}
                    className={AUTH_LINK}
                  >
                    Go back
                  </button>
                </p>
                {/* S2 — this step used to be pure `useState`, so closing the
                    tab lost it with no URL to return to. It is now also a real
                    page; say so, so the tab is not the only copy. */}
                <p>
                  Closed this tab?{" "}
                  <Link
                    href={`/verify-email?email=${encodeURIComponent(email)}`}
                    className={AUTH_LINK_CLASS}
                  >
                    Finish verifying here
                  </Link>
                </p>
              </div>
            </AuthCard>
          </motion.div>
        )}
      </AnimatePresence>
    </AuthShell>
  );
}
