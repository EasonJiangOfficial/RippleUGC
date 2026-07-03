"use client";

/**
 * Public accept page for a shareable STAFF invite link (/team-invite/[token]).
 *
 * An org OWNER shares this URL so an EDITOR / VA / MANAGER can join. The role
 * is fixed by the token (server-set) — this page only shows it, never lets the
 * invitee choose it. Mirrors the visual shape of app/invites/[token]/page.tsx
 * (the creator magic-link accept) so the auth flow feels consistent.
 *
 * Logged OUT → a register form (name, email, password + confirm); on success
 * we auto-sign-in with the just-chosen credentials and land them in their
 * workspace. Logged IN → a single "Join" button.
 */
import { useEffect, useState, use } from "react";
import { useSession, signIn } from "next-auth/react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
import { AlertCircle, Sparkles, LogIn, UserPlus } from "lucide-react";

interface InviteMeta {
  valid: boolean;
  reason: string | null;
  role: string;
  orgName: string;
  orgKind: string;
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
  const [needsLogin, setNeedsLogin] = useState(false);

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");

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

  // Logged-out register + join, then auto-sign-in with the chosen password.
  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password !== confirm) {
      toast.error("Passwords don't match");
      return;
    }
    setSubmitting(true);
    setNeedsLogin(false);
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
        toast.error(data.error ?? "Could not join");
        return;
      }
      if (data.needsLogin) {
        // Non-enumerating: the email may already have an account.
        setNeedsLogin(true);
        return;
      }
      // Fresh coaching account created — sign them in with what they just set.
      const signInRes = await signIn("credentials", {
        email: email.trim().toLowerCase(),
        password,
        redirect: false,
      });
      if (signInRes?.error) {
        // Account exists and is reachable; fall back to the login page.
        toast.success(`Joined ${orgName}! Please log in.`);
        router.push(
          `/login?callbackUrl=${encodeURIComponent(data.redirectTo ?? "/")}`,
        );
        return;
      }
      toast.success(`Welcome to ${orgName}!`);
      router.push(data.redirectTo ?? "/");
      router.refresh();
    } catch {
      toast.error("Could not join");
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
          <AlertCircle className="w-12 h-12 text-yellow-500 mx-auto mb-4" />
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
            <span className="font-display italic text-blue-600 dark:text-blue-400">
              {orgName}
            </span>
          </h1>
          <p className="text-themed-muted mb-6">
            You&apos;ve been invited to join {orgName} as a{" "}
            <span className="font-semibold text-themed">{roleLabel}</span>.
          </p>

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
          ) : needsLogin ? (
            <div className="space-y-3">
              <div className="surface-card p-4 rounded-xl text-left">
                <p className="text-sm text-themed">
                  This email may already have an account. Log in, then reopen
                  this link to join {orgName}.
                </p>
              </div>
              <Button
                onClick={() =>
                  router.push(
                    `/login?callbackUrl=${encodeURIComponent(`/team-invite/${token}`)}`,
                  )
                }
                className="w-full"
              >
                <LogIn className="w-4 h-4 mr-2" />
                Log in
              </Button>
            </div>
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
