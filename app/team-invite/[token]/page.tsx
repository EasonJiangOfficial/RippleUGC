"use client";

/**
 * Public accept page for a shareable STAFF invite link (/team-invite/[token]).
 *
 * An org OWNER shares this URL so an EDITOR / VA / MANAGER can join. The role
 * is fixed by the token (server-set) — this page only shows it, never lets the
 * invitee choose it. It now RENDERS app/invites/[token]'s card rather than
 * mirroring its shape by hand (map §3A #10): `InviteLandingCard` is the one
 * accept surface, and this page passes its logged-out forms in through
 * `unauthenticatedActions` — the only branch that genuinely differs.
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
  const { data: session, status: authStatus } = useSession();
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
  const loginHref = `/login?callbackUrl=${encodeURIComponent(`/team-invite/${token}`)}`;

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
      toast.success(`Joined ${orgName}!`);
      // A pre-existing session's membership claims refresh on the periodic
      // re-check; navigate now and the workspace guard settles within minutes.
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
    toast.success(`Welcome to ${orgName}!`);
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
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          code: code.trim(),
        }),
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
        toast.success("Account verified. Please log in to finish joining.");
        router.push(loginHref);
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
    return <InviteLoading />;
  }

  if (loadError || !meta || !meta.valid) {
    return (
      <InviteShell>
        <EmptyState
          icon={AlertCircle}
          title="Invite unavailable"
          description={loadError ?? "This invite link is no longer valid."}
          action={{ label: "Go to RippleUGC", href: "/" }}
        />
      </InviteShell>
    );
  }

  const sessionEmail = (session?.user as { email?: string } | undefined)?.email;

  return (
    <InviteShell>
      <InviteLandingCard
        // A staff invite carries no org branding, so the monogram plate falls
        // back to Klein and the headline reads "Join {org}".
        brand={{ brandName: orgName, brandLogo: null, brandColors: null }}
        campaign={{ paymentPerVideo: null }}
        eyebrow="Staff invite"
        description={
          <>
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
              <div className="surface-card p-4">
                <p className="text-body text-themed">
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
                className="glass-input nums h-11 w-full px-3 text-center font-mono text-body tracking-[0.3em]"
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
                  onClick={() => router.push(loginHref)}
                  className="inline-flex items-center gap-1 text-body-sm text-[var(--link)] underline underline-offset-2"
                >
                  <LogIn className="h-3.5 w-3.5" />
                  Already have an account? Log in instead
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleRegister} className="space-y-3 text-left">
              <input
                type="text"
                placeholder="Your name"
                aria-label="Your name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="glass-input h-11 w-full px-3 text-body"
              />
              <input
                type="email"
                required
                placeholder="you@email.com"
                aria-label="Email address"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="glass-input h-11 w-full px-3 text-body"
              />
              <input
                type="password"
                required
                minLength={8}
                placeholder="Choose a password (min 8 chars)"
                aria-label="Password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="glass-input h-11 w-full px-3 text-body"
              />
              <input
                type="password"
                required
                minLength={8}
                placeholder="Confirm password"
                aria-label="Confirm password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                className="glass-input h-11 w-full px-3 text-body"
              />
              <Button type="submit" isLoading={submitting} className="w-full">
                <UserPlus className="mr-2 h-4 w-4" />
                Create account & join
              </Button>
              <div className="text-center">
                <button
                  type="button"
                  onClick={() => router.push(loginHref)}
                  className="text-body-sm text-[var(--link)] underline underline-offset-2"
                >
                  Already have an account? Log in
                </button>
              </div>
            </form>
          )
        }
        notice={
          (meta.role === "EDITOR" || meta.role === "HEAD_EDITOR") &&
          meta.editorsMayWorkOutside === false ? (
            <div className="surface-card p-4">
              <div className="flex items-start gap-2">
                <AlertCircle
                  className="mt-0.5 h-5 w-5 flex-shrink-0 text-[var(--color-warning)]"
                  aria-hidden="true"
                />
                <p className="text-body-sm text-themed">
                  {orgSeatCostsOutsideWorkCopy(orgName)}
                </p>
              </div>
            </div>
          ) : null
        }
        footer={
          authStatus === "authenticated" && sessionEmail ? (
            <p className="pt-3 text-body-sm text-themed-dim">
              Signed in as{" "}
              <span className="font-mono text-themed-muted">
                {sessionEmail}
              </span>
            </p>
          ) : null
        }
      />
    </InviteShell>
  );
}
