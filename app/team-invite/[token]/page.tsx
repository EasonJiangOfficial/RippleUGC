"use client";

/**
 * Public accept page for a shareable STAFF invite link (/team-invite/[token]).
 *
 * An org OWNER shares this URL so an EDITOR / VA / MANAGER can join. The role
 * is fixed by the token (server-set) — this page only shows it, never lets the
 * invitee choose it. Mirrors the visual shape of app/invites/[token]/page.tsx
 * (the creator magic-link accept) so the auth flow feels consistent.
 *
 * Logged OUT → a two-step flow: (1) a register form (name, email, password +
 * confirm) provisions an UNVERIFIED account and emails a 6-digit code; (2) a
 * verify step takes the code, signs the person in, and joins them. The API's
 * step-1 response is uniform for new AND existing emails, so the page never
 * reveals whether an account already existed. Logged IN → a single "Join"
 * button. Membership is only ever attached for an authenticated session.
 */
import { useEffect, useState, use } from "react";
import { useSession, signIn } from "next-auth/react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
import { AlertCircle, Sparkles, LogIn, UserPlus, Lock } from "lucide-react";

interface InviteMeta {
  valid: boolean;
  reason: string | null;
  role: string;
  orgName: string;
  orgKind: string;
  /**
   * Set only when this invite is for an editor seat AND the org has
   * `editorsExclusive` on. Rendered BEFORE the Join button so the editor knows
   * the restriction at join time, never after acceptance.
   */
  editorsExclusiveNotice?: string | null;
}

const ROLE_LABEL: Record<string, string> = {
  EDITOR: "Video Editor",
  VA: "Virtual Assistant",
  MANAGER: "Manager",
};

export default function TeamInviteAcceptPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = use(params);
  const router = useRouter();
  const { data: session, status: authStatus, update: updateSession } = useSession();
  // The JWT was minted before this seat existed. Refresh its team claims
  // (lib/auth.ts `trigger === "update"`) so the redirect below lands in the
  // new workspace instead of bouncing through /dashboard. Best effort.
  const refreshClaims = async () => {
    try {
      await updateSession();
    } catch {
      /* the periodic claim re-check still settles it */
    }
  };
  const toast = useToast();

  const [meta, setMeta] = useState<InviteMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // Logged-out flow is two steps: "register" (choose creds) → "verify" (enter
  // the emailed code, sign in, then join). The API's pending-verification
  // response is deliberately uniform for new AND existing emails, so BOTH land
  // on the verify step — no branch reveals whether the account already existed.
  const [step, setStep] = useState<"register" | "verify">("register");
  const [pendingMessage, setPendingMessage] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [code, setCode] = useState("");

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch(`/api/team-invite/${token}`);
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          setLoadError(data.error ?? "Invite not found");
        } else {
          setMeta(data as InviteMeta);
        }
      } catch {
        if (!cancelled) setLoadError("Could not load invite");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const roleLabel = meta ? (ROLE_LABEL[meta.role] ?? "team member") : "";
  const orgName = meta?.orgName ?? "the team";

  // Logged-in join: no creds, the session user is the joiner.
  const handleJoin = async () => {
    setSubmitting(true);
    try {
      const res = await fetch(`/api/team-invite/${token}/accept`, {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Could not join");
        return;
      }
      toast.success(
        data.alreadyMember
          ? `You're already on ${orgName}'s team`
          : `Joined ${orgName}!`,
      );
      await refreshClaims();
      router.push(data.redirectTo ?? "/");
      router.refresh();
    } catch {
      toast.error("Could not join");
    } finally {
      setSubmitting(false);
    }
  };

  // Step 1 (logged-out): provision the account. The API creates an UNVERIFIED
  // account for a new email (and mails a code) or no-ops for an existing one —
  // returning the SAME pending-verification response either way. We never join
  // here; we just advance to the verify step.
  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password !== confirm) {
      toast.error("Passwords don't match");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch(`/api/team-invite/${token}/accept`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim() || undefined,
          email: email.trim(),
          password,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Could not continue");
        return;
      }
      // Uniform outcome: whether the email is new or already registered, move
      // to the verify/sign-in step. No branch here can leak account existence.
      setPendingMessage(typeof data.message === "string" ? data.message : null);
      setStep("verify");
    } catch {
      toast.error("Could not continue");
    } finally {
      setSubmitting(false);
    }
  };

  // The logged-in accept call — attaches membership for the authenticated user
  // and consumes one invite use (server-guarded). Shared by the verify step and
  // the plain logged-in "Join" button.
  const joinAsAuthenticatedUser = async (): Promise<boolean> => {
    const res = await fetch(`/api/team-invite/${token}/accept`, {
      method: "POST",
    });
    const data = await res.json();
    if (!res.ok) {
      toast.error(data.error ?? "Could not join");
      return false;
    }
    toast.success(
      data.alreadyMember
        ? `You're already on ${orgName}'s team`
        : `Welcome to ${orgName}!`,
    );
    await refreshClaims();
    router.push(data.redirectTo ?? "/");
    router.refresh();
    return true;
  };

  // Step 2 (logged-out): verify the emailed code, then sign in, then join.
  // verify-email proves ownership AND establishes this device's trust +
  // 2fa-passed state, so the credential sign-in below clears the 2FA gate
  // without a second emailed code. If sign-in still doesn't complete, we hand
  // off to /login (which handles the full 2FA flow) rather than dead-ending.
  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const verifyRes = await fetch("/api/auth/verify-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim().toLowerCase(), code: code.trim() }),
      });
      if (!verifyRes.ok) {
        const vd = await verifyRes.json().catch(() => ({}));
        toast.error(
          vd.error ??
            "Incorrect or expired code. If you already have an account, log in instead.",
        );
        return;
      }

      const signInRes = await signIn("credentials", {
        email: email.trim().toLowerCase(),
        password,
        redirect: false,
      });
      if (signInRes?.error) {
        toast.success("Account verified, please log in to finish joining.");
        router.push(
          `/login?callbackUrl=${encodeURIComponent(`/team-invite/${token}`)}`,
        );
        return;
      }

      await joinAsAuthenticatedUser();
    } catch {
      toast.error("Could not verify");
    } finally {
      setSubmitting(false);
    }
  };

  if (loading || authStatus === "loading") {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--background)]">
        <GlassCard variant="glass" className="max-w-md w-full text-center">
          <div className="animate-pulse text-themed-muted">Loading invite…</div>
        </GlassCard>
      </div>
    );
  }

  if (loadError || !meta || !meta.valid) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--background)]">
        <GlassCard variant="glass" className="max-w-md w-full text-center">
          <AlertCircle className="w-12 h-12 text-[var(--color-warning)] mx-auto mb-4" />
          <h1 className="text-2xl font-bold text-themed mb-2">
            Invite unavailable
          </h1>
          <p className="text-themed-muted mb-6">
            {loadError ?? "This invite link is no longer valid."}
          </p>
          <Button onClick={() => router.push("/")} variant="secondary">
            Go to RippleUGC
          </Button>
        </GlassCard>
      </div>
    );
  }

  const sessionEmail = (session?.user as { email?: string } | undefined)?.email;

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--background)]">
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", stiffness: 200, damping: 22 }}
        className="w-full max-w-md"
      >
        <GlassCard variant="glass" className="text-center">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-themed-hover text-themed-muted text-xs font-medium mb-3">
            <Sparkles className="w-3.5 h-3.5" />
            Staff invite
          </div>

          <h1 className="text-2xl font-bold tracking-tight text-themed mb-2">
            Join{" "}
            <span className="font-display italic text-[var(--color-primary)]">
              {orgName}
            </span>
          </h1>
          <p className="text-themed-muted mb-6">
            You&apos;ve been invited to join {orgName} as a{" "}
            <span className="font-semibold text-themed">{roleLabel}</span>.
          </p>

          {meta?.editorsExclusiveNotice && (
            <div
              role="note"
              data-testid="editors-exclusive-notice"
              className="mb-6 rounded-xl border p-4 text-left"
              style={{
                borderColor:
                  "color-mix(in srgb, var(--color-warning) 40%, transparent)",
                background:
                  "color-mix(in srgb, var(--color-warning) 10%, transparent)",
              }}
            >
              <p className="flex items-start gap-2 text-sm text-themed">
                <Lock
                  aria-hidden="true"
                  className="mt-0.5 h-4 w-4 shrink-0 text-themed-muted"
                />
                <span>{meta.editorsExclusiveNotice}</span>
              </p>
            </div>
          )}

          {authStatus === "authenticated" ? (
            <div className="space-y-3">
              <Button
                onClick={handleJoin}
                isLoading={submitting}
                className="w-full"
              >
                Join {orgName}
              </Button>
              {sessionEmail && (
                <p className="text-xs text-themed-dim">
                  Signed in as{" "}
                  <span className="text-themed-muted">{sessionEmail}</span>
                </p>
              )}
            </div>
          ) : step === "verify" ? (
            <form onSubmit={handleVerify} className="space-y-3 text-left">
              <div className="surface-card p-4 rounded-xl">
                <p className="text-sm text-themed">
                  {pendingMessage ??
                    "Almost there. If this is a new account, check your email for a 6-digit code to verify it. Already have an account? Log in instead."}
                </p>
              </div>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]*"
                maxLength={6}
                required
                placeholder="6-digit code"
                value={code}
                onChange={(e) =>
                  setCode(e.target.value.replace(/\D/g, "").slice(0, 6))
                }
                className="glass-input h-11 w-full px-3 text-sm tracking-[0.3em] text-center"
                aria-label="Email verification code"
              />
              <Button
                type="submit"
                isLoading={submitting}
                disabled={code.length < 6}
                className="w-full"
              >
                Verify &amp; join {orgName}
              </Button>
              <div className="text-center">
                <button
                  type="button"
                  onClick={() =>
                    router.push(
                      `/login?callbackUrl=${encodeURIComponent(`/team-invite/${token}`)}`,
                    )
                  }
                  className="text-xs text-themed-muted hover:text-themed underline inline-flex items-center gap-1"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  Already have an account? Log in instead
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleRegister} className="space-y-3 text-left">
              <input
                type="text"
                placeholder="Your name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="glass-input h-11 w-full px-3 text-sm"
              />
              <input
                type="email"
                required
                placeholder="you@email.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="glass-input h-11 w-full px-3 text-sm"
              />
              <input
                type="password"
                required
                minLength={8}
                placeholder="Choose a password (min 8 chars)"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="glass-input h-11 w-full px-3 text-sm"
              />
              <input
                type="password"
                required
                minLength={8}
                placeholder="Confirm password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                className="glass-input h-11 w-full px-3 text-sm"
              />
              <Button
                type="submit"
                isLoading={submitting}
                className="w-full"
              >
                <UserPlus className="w-4 h-4 mr-2" />
                Create account & join
              </Button>
              <div className="text-center">
                <button
                  type="button"
                  onClick={() =>
                    router.push(
                      `/login?callbackUrl=${encodeURIComponent(`/team-invite/${token}`)}`,
                    )
                  }
                  className="text-xs text-themed-muted hover:text-themed underline"
                >
                  Already have an account? Log in
                </button>
              </div>
            </form>
          )}
        </GlassCard>
      </motion.div>
    </div>
  );
}
