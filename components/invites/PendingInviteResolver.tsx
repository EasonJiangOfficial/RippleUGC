"use client";

import { useEffect, useRef } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { useToast } from "@/lib/toast-context";

/** localStorage keys the invite landing pages stash a pending invite under. */
export const PENDING_INVITE_TOKEN_KEY = "pendingBrandInviteToken";
export const PENDING_INVITE_CODE_KEY = "pendingBrandInviteCode";

/**
 * Consumes a pending brand/community invite the moment the user authenticates.
 *
 * When a logged-OUT visitor opens an invite link, the invite pages stash the
 * invite in localStorage — a magic-link TOKEN (`/invites/[token]`) or a
 * shareable CODE (`/invite/[code]`). Before this component that stashed value
 * was NEVER read back, so signing up left the creator un-joined: they finished
 * onboarding, landed on /dashboard, and the invite sat unread forever.
 *
 * This resolver reads it back as soon as the session is authenticated and calls
 * the matching accept endpoint, so completing signup actually joins the org —
 * for BOTH email and Google signup (the value lives in localStorage regardless
 * of how they authenticate, so the register redirect never has to carry it, and
 * the old callbackUrl drops no longer matter).
 *
 * Renders nothing. Fires at most once per stored invite: the key is cleared
 * before the request, so a re-mount / second tab can't double-submit (and both
 * endpoints are idempotent anyway). Best-effort — a failed accept never throws.
 */
export function PendingInviteResolver() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const toast = useToast();
  const handled = useRef(false);

  useEffect(() => {
    if (status !== "authenticated" || handled.current) return;

    let token: string | null = null;
    let code: string | null = null;
    try {
      token = window.localStorage.getItem(PENDING_INVITE_TOKEN_KEY);
      code = window.localStorage.getItem(PENDING_INVITE_CODE_KEY);
    } catch {
      return; // localStorage unavailable — nothing to resolve
    }
    if (!token && !code) return;
    handled.current = true;

    const clear = (key: string) => {
      try {
        window.localStorage.removeItem(key);
      } catch {
        /* noop */
      }
    };

    // Brand accounts can't accept creator invites — drop any stray value quietly.
    const role = (session?.user as { role?: string } | undefined)?.role;
    if (role === "BRAND") {
      clear(PENDING_INVITE_TOKEN_KEY);
      clear(PENDING_INVITE_CODE_KEY);
      return;
    }

    void (async () => {
      let joined = false;

      if (token) {
        clear(PENDING_INVITE_TOKEN_KEY);
        try {
          const res = await fetch(
            `/api/invites/${encodeURIComponent(token)}/accept`,
            { method: "POST" },
          );
          const data = await res.json().catch(() => ({}));
          if (res.ok) {
            joined = true;
            toast.success(
              data?.campaign?.name
                ? `Joined ${data.campaign.name}!`
                : "Invite accepted!",
            );
          } else if (
            res.status === 403 &&
            typeof data?.error === "string" &&
            data.error.includes("different email")
          ) {
            // The one actionable failure worth surfacing: they signed up with a
            // different email than the invite was sent to.
            toast.error(data.error);
          }
          // expired / cancelled / already-accepted / plan-cap → silent (the
          // token is already cleared; don't nag a user mid-signup).
        } catch {
          /* best-effort */
        }
      }

      if (code) {
        clear(PENDING_INVITE_CODE_KEY);
        try {
          const res = await fetch("/api/campaigns/connect", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ inviteCode: code.trim() }),
          });
          const data = await res.json().catch(() => ({}));
          if (res.ok) {
            joined = true;
            toast.success(data?.message ?? "Joined!");
          }
          // errors → silent (best-effort auto-join)
        } catch {
          /* best-effort */
        }
      }

      // Refresh server components so the newly-joined campaign shows up.
      if (joined) router.refresh();
    })();
  }, [status, session, router, toast]);

  return null;
}
