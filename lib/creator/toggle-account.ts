/**
 * Shared client helper for the dual-account creator opt-in toggle, used by BOTH
 * the settings CreatorAccountCard (org owner) and the WorkspaceSidebar affordance
 * (editor/VA team members).
 *
 * It POSTs (enable) / DELETEs (disable) /api/user/enable-creator — which keys the
 * write to the SESSION user's own row — then refreshes the NextAuth JWT so the
 * middleware creator wall / confinement lifts (or re-locks) on the NEXT
 * navigation instead of after the ~5-min periodic role re-check.
 *
 * ROUND-2 NIT FIX: the refresh is retried ONCE. A successful DB write followed by
 * a transient `update()` failure previously stranded the already-persisted flag
 * behind a generic error toast, so the user saw "failed" for a change that DID
 * land. Now the caller learns the write succeeded (`ok: true`) and, separately,
 * whether the session actually refreshed (`sessionRefreshed`) — so it can show
 * accurate "may take a few minutes to activate" copy instead of a false failure.
 *
 * Client-safe: only `fetch` + a caller-supplied refresh fn (typically
 * `useSession().update`); no server imports.
 */

const GENERIC_ERROR = "Failed to update creator account";

/** Result of a creator-account toggle attempt. */
export type ToggleCreatorResult =
  | {
      /** The DB write succeeded (the flag IS persisted). */
      ok: true;
      /** Whether the requested state was enable (true) or disable (false). */
      enabled: boolean;
      /**
       * Whether the session JWT refreshed. `false` means the write landed but
       * `update()` failed twice — the flag holds; the surfaces just unlock on
       * the next periodic re-check. Callers should show "may take a few
       * minutes" copy, NOT a failure, and should NOT eagerly navigate to a
       * creator route (the session claim still reads the old value).
       */
      sessionRefreshed: boolean;
      /**
       * True when this enable placed the account on the PERMANENT MAX plan (a
       * qualifying manager/owner enable on a non-payer row — owner directive) OR
       * the account was already at MAX-or-better. Callers show "on the Max plan"
       * copy when true. Absent/false when a real Stripe payer's billing was left
       * untouched instead. Never set on disable.
       */
      maxGranted?: boolean;
      /**
       * Optional server-supplied note (e.g. "your existing paid plan is
       * unchanged" for a real Stripe payer). Present only when the endpoint
       * returned one; callers may surface it verbatim. Never set on disable.
       */
      message?: string;
    }
  | {
      /** The DB write did NOT happen (network error or non-2xx response). */
      ok: false;
      /** User-facing error message (endpoint-supplied when available). */
      error: string;
      /**
       * HTTP status of the non-2xx response, when there was one (absent for a
       * network/fetch failure). Lets callers branch on it — e.g. the
       * /enable-creator bridge renders a distinct "ask a manager/owner" blocked
       * state on 403 (role-gate rejection) rather than a generic error.
       */
      status?: number;
    };

/** Refresh the session, retrying exactly once on failure. */
async function refreshSessionWithOneRetry(
  refresh: () => Promise<unknown>,
): Promise<boolean> {
  try {
    await refresh();
    return true;
  } catch {
    // One retry — a single transient failure must not strand the persisted flag.
    try {
      await refresh();
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Persist the creator-account flag for the signed-in user, then refresh the
 * session (retrying once).
 *
 * @param enable  true → POST (enable), false → DELETE (disable).
 * @param refresh the session-refresh fn, e.g. `useSession().update`.
 */
export async function toggleCreatorAccount(
  enable: boolean,
  refresh: () => Promise<unknown>,
): Promise<ToggleCreatorResult> {
  let res: Response;
  try {
    res = await fetch("/api/user/enable-creator", {
      method: enable ? "POST" : "DELETE",
    });
  } catch {
    return { ok: false, error: GENERIC_ERROR };
  }

  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    return { ok: false, error: data.error ?? GENERIC_ERROR, status: res.status };
  }

  // Read the success body for the (optional) permanent-MAX placement signal.
  // Best-effort: a malformed/empty body must never turn a landed write into a
  // failure.
  const body = (await res.json().catch(() => ({}))) as {
    maxGranted?: boolean;
    message?: string;
  };

  const sessionRefreshed = await refreshSessionWithOneRetry(refresh);
  // The MAX placement + server message are ENABLE-only concepts — never surface
  // them on a disable, even if the body somehow carries them.
  if (enable) {
    return {
      ok: true,
      enabled: true,
      sessionRefreshed,
      ...(body.maxGranted === true ? { maxGranted: true } : {}),
      ...(body.message ? { message: body.message } : {}),
    };
  }
  return { ok: true, enabled: false, sessionRefreshed };
}
