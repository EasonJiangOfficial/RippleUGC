"use client";

/**
 * The post-login "enable your creator account" step of the dual-account signup
 * bridge (feature #60, Phase 2).
 *
 * WHY THIS PAGE EXISTS
 *   A person who already has a brand / community / staff / creator account and
 *   goes through CREATOR signup with that same email hits the register route's
 *   409 ("email exists"). The register page now guides them to SIGN IN (through
 *   the normal login machinery) with `?callbackUrl=/enable-creator`; after they
 *   authenticate they land HERE. This is the ONLY place the creator side is
 *   turned on for an existing account — and it does so ONLY after the visitor
 *   has proven they own the account by signing in (the binding SECURITY RAIL:
 *   authenticate BEFORE enabling; never email-claim).
 *
 * WHY /enable-creator is a TOP-LEVEL route (not /settings/...)
 *   The middleware creator wall ejects a flagless role=BRAND owner from every
 *   creator route; its unified-settings carve-out is the EXACT `/settings` path
 *   only (middleware.ts), so ANY `/settings/*` sub-path would bounce the very
 *   brand/community owner this flow targets. `/enable-creator` is outside
 *   CREATOR_ROUTE_PREFIXES (and every brand/admin/va/editor gate), so no
 *   middleware gate touches it — and it is classified public + shell-less
 *   (lib/route-classification.ts) so AppLayout neither forces a bare /login nor
 *   fires the onboarding bounce that would yank the user off this step.
 *
 * SECURITY / anti-enumeration
 *   The enable itself is done by the EXISTING, auth-required, self-scoped
 *   /api/user/enable-creator route (POST). It keys every write to the SESSION
 *   user's own row — a body id is ignored — so this page can only ever flip the
 *   signed-in visitor's flag. An UNAUTHENTICATED visitor who lands here is
 *   redirected to /login (they can flip nothing: the route 401s without a
 *   session). No role/existence information is revealed to an unauthenticated
 *   observer — this page renders account-specific copy only AFTER a session
 *   exists.
 *
 * ROLE HANDLING (all cases the bridge must survive)
 *   - unauthenticated        → redirect to /login?callbackUrl=/enable-creator.
 *   - ADMIN (adminRole)      → informational; admins manage from /admin. Never
 *                              auto-flips an admin's own flag.
 *   - global role "VA"       → a dedicated VA account is NOT creator-capable
 *                              (lib/creator/capability.ts); sensible message.
 *   - role CREATOR           → already a creator (incl. editor/VA team seats,
 *                              whose GLOBAL role is CREATOR); nothing to enable.
 *   - BRAND + already enabled → idempotent: already on, friendly link onward.
 *   - BRAND + not enabled     → THE MAIN CASE: the "Enable creator account" CTA
 *                              → POST /api/user/enable-creator → creator home.
 */

import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AuthShell, AuthCard } from "@/components/auth/AuthShell";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { AlertCircle, Clapperboard, CheckCircle2 } from "lucide-react";
import { toggleCreatorAccount } from "@/lib/creator/toggle-account";
import { CREATOR_WORKSPACE_HOME } from "@/lib/team/workspace";

/** The fixed, self-referential login callback target for this step. */
export const ENABLE_CREATOR_PATH = "/enable-creator";

/** Minimal session-user shape this step reads. */
interface EnableStepUser {
  role?: string;
  adminRole?: string;
  isCreatorEnabled?: boolean;
}

/**
 * Which panel to show for an AUTHENTICATED session. Pure so the branch logic is
 * unit-testable without React. Order is adversarial: ADMIN and the dedicated VA
 * role are decided BEFORE the enable CTA so neither is ever offered (or flipped
 * into) a creator account by this bridge.
 */
export type EnableStepView =
  | "admin"
  | "va-ineligible"
  | "already-creator"
  | "already-enabled"
  | "enable";

export function resolveEnableStepView(
  user: EnableStepUser | undefined,
): EnableStepView {
  if (user?.adminRole === "ADMIN") return "admin";
  if (user?.role === "VA") return "va-ineligible";
  if (user?.role === "CREATOR") return "already-creator";
  if (user?.role === "BRAND" && user.isCreatorEnabled === true)
    return "already-enabled";
  // role === "BRAND" && !isCreatorEnabled — the main bridge case. Any other
  // unexpected role also lands here and simply attempts the self-scoped enable
  // (the endpoint is the real authority; a non-brand/creator session it can't
  // meaningfully enable still only ever touches its OWN row).
  return "enable";
}

export default function EnableCreatorPage() {
  const { data: session, status, update } = useSession();
  const router = useRouter();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [enabled, setEnabled] = useState(false);
  // Set when the endpoint role-gate rejects the enable (403): only workspace
  // managers/owners may create a creator account. We render a distinct blocked
  // panel instead of a transient error banner (owner directive).
  const [denied, setDenied] = useState(false);

  // Unauthenticated → route through the NORMAL login machinery, preserving this
  // step as the post-login destination. This is the security rail's front door:
  // no flag can flip until a real session exists (the endpoint 401s regardless).
  useEffect(() => {
    if (status === "unauthenticated") {
      router.replace(
        `/login?callbackUrl=${encodeURIComponent(ENABLE_CREATOR_PATH)}`,
      );
    }
  }, [status, router]);

  const handleEnable = async () => {
    if (working) return;
    setWorking(true);
    setError("");
    const result = await toggleCreatorAccount(true, update);
    if (!result.ok) {
      // 403 = the role gate rejected this account (not a manager/owner). Show
      // the dedicated blocked state; other failures fall back to the error banner.
      if (result.status === 403) {
        setDenied(true);
      } else {
        setError(result.error);
      }
      setWorking(false);
      return;
    }
    // Flag persisted. Land them on the creator dashboard. If the session
    // refresh failed (result.sessionRefreshed === false) the middleware wall may
    // still read a stale JWT for a few minutes; the flag IS set, so the next
    // navigation (or the ~5-min role re-check) unlocks it — same accepted lag as
    // the settings card / sidebar opt-in. We mark enabled so the UI reflects it.
    setEnabled(true);
    router.push(CREATOR_WORKSPACE_HOME);
  };

  if (status === "loading" || status === "unauthenticated") {
    return (
      <AuthShell>
        <div className="flex h-40 items-center justify-center">
          <Spinner size="lg" />
        </div>
      </AuthShell>
    );
  }

  const user = session?.user as EnableStepUser | undefined;
  const view = resolveEnableStepView(user);

  return (
    <AuthShell>
      <div className="mb-5 text-center">
        <div className="mb-3 inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[color-mix(in_srgb,var(--link)_20%,transparent)] bg-[color-mix(in_srgb,var(--link)_10%,transparent)]">
          <Clapperboard size={20} className="text-[var(--link)]" />
        </div>
        <h1 className="text-2xl font-bold tracking-tight text-themed">
          {denied
            ? "Ask a manager or owner"
            : view === "enable"
              ? "Enable your creator account"
              : "Creator account"}
        </h1>
      </div>

      <AuthCard>
        {error && !denied && (
          <div
            role="alert"
            className="mb-4 flex items-center gap-2 rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] p-2.5 text-sm text-[var(--color-danger)]"
          >
            <AlertCircle size={16} />
            <p>{error}</p>
          </div>
        )}

        {denied && (
          <div className="space-y-4" data-testid="enable-creator-denied">
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_20%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] p-2.5 text-sm text-[var(--color-warning)]"
            >
              <AlertCircle size={16} className="mt-0.5 shrink-0" />
              <p>
                Only workspace managers and owners can add a creator account. Ask
                a manager or owner on your team to enable it for you.
              </p>
            </div>
            <Link
              href="/"
              className="inline-flex h-11 w-full items-center justify-center rounded-xl bg-[var(--accent-fill)] text-sm font-semibold text-[var(--danger-fill-label)] transition-colors hover:bg-[var(--color-primary-hover)]"
            >
              Back to your workspace
            </Link>
          </div>
        )}

        {!denied && view === "enable" && (
          <div className="space-y-4">
            <p className="text-sm text-themed-muted">
              You&apos;re signed in. Add a creator account to this same login so
              you can film, post, and join campaigns — you keep full access to
              your existing account, this only adds the creator dashboard.
            </p>
            <Button
              type="button"
              variant="primary"
              className="h-11 w-full text-sm"
              isLoading={working}
              disabled={enabled}
              onClick={handleEnable}
            >
              {enabled ? "Creator account enabled" : "Enable creator account"}
            </Button>
          </div>
        )}

        {view === "already-enabled" && (
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-sm text-themed">
              <CheckCircle2 size={18} className="text-[var(--color-success)]" />
              <p>Your creator account is already enabled.</p>
            </div>
            <Link
              href={CREATOR_WORKSPACE_HOME}
              className="inline-flex h-11 w-full items-center justify-center rounded-xl bg-[var(--accent-fill)] text-sm font-semibold text-[var(--danger-fill-label)] transition-colors hover:bg-[var(--color-primary-hover)]"
            >
              Go to creator dashboard
            </Link>
          </div>
        )}

        {view === "already-creator" && (
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-sm text-themed">
              <CheckCircle2 size={18} className="text-[var(--color-success)]" />
              <p>You already have a creator account with this login.</p>
            </div>
            <Link
              href={CREATOR_WORKSPACE_HOME}
              className="inline-flex h-11 w-full items-center justify-center rounded-xl bg-[var(--accent-fill)] text-sm font-semibold text-[var(--danger-fill-label)] transition-colors hover:bg-[var(--color-primary-hover)]"
            >
              Go to your dashboard
            </Link>
          </div>
        )}

        {view === "admin" && (
          <div className="space-y-4">
            <p className="text-sm text-themed-muted">
              You&apos;re signed in as an admin. Admin accounts are managed from
              the admin console.
            </p>
            <Link
              href="/admin"
              className="inline-flex h-11 w-full items-center justify-center rounded-xl bg-[var(--accent-fill)] text-sm font-semibold text-[var(--danger-fill-label)] transition-colors hover:bg-[var(--color-primary-hover)]"
            >
              Go to admin console
            </Link>
          </div>
        )}

        {view === "va-ineligible" && (
          <div className="space-y-4">
            <p className="text-sm text-themed-muted">
              This account can&apos;t add a creator dashboard here. Head to your
              workspace to keep working.
            </p>
            <Link
              href="/va"
              className="inline-flex h-11 w-full items-center justify-center rounded-xl bg-[var(--accent-fill)] text-sm font-semibold text-[var(--danger-fill-label)] transition-colors hover:bg-[var(--color-primary-hover)]"
            >
              Go to your workspace
            </Link>
          </div>
        )}
      </AuthCard>
    </AuthShell>
  );
}
