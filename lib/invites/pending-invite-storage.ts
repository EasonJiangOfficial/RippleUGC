/**
 * localStorage for a PENDING brand/community invite — stashed by the invite
 * landing pages when a logged-OUT visitor opens an invite link, consumed by
 * PendingInviteResolver once they authenticate.
 *
 * Centralized (and TTL-guarded) so a stale invite can't silently attach the
 * WRONG org to the next creator who signs in on a shared machine:
 *   - Exactly ONE pending invite at a time — stashing a token clears any code
 *     and vice-versa.
 *   - A timestamp is written alongside; `readPendingInvite` treats anything
 *     older than TTL_MS as absent and clears it.
 *   - `clearPendingInvite` wipes all three keys (consume or expiry).
 *
 * All access is try/catch-guarded: localStorage can throw (privacy mode, quota)
 * and a stash/consume failure must never break signup.
 */
export const PENDING_INVITE_TOKEN_KEY = "pendingBrandInviteToken";
export const PENDING_INVITE_CODE_KEY = "pendingBrandInviteCode";
export const PENDING_INVITE_AT_KEY = "pendingBrandInviteAt";

/** How long a stashed invite stays valid. Long enough to sign up + verify email. */
export const PENDING_INVITE_TTL_MS = 60 * 60 * 1000; // 1 hour

export interface PendingInvite {
  token: string | null;
  code: string | null;
}

/** Stash a magic-link invite TOKEN (clears any pending code). */
export function stashPendingInviteToken(token: string): void {
  writePending(PENDING_INVITE_TOKEN_KEY, token, PENDING_INVITE_CODE_KEY);
}

/** Stash a shareable invite CODE (clears any pending token). */
export function stashPendingInviteCode(code: string): void {
  writePending(PENDING_INVITE_CODE_KEY, code, PENDING_INVITE_TOKEN_KEY);
}

function writePending(key: string, value: string, oppositeKey: string): void {
  try {
    window.localStorage.setItem(key, value);
    window.localStorage.removeItem(oppositeKey); // one pending invite at a time
    window.localStorage.setItem(PENDING_INVITE_AT_KEY, String(Date.now()));
  } catch {
    /* noop */
  }
}

/**
 * Read the pending invite, or `{ token: null, code: null }` when there is none
 * OR it has expired (in which case it is also cleared as a side effect).
 */
export function readPendingInvite(now: number = Date.now()): PendingInvite {
  try {
    const token = window.localStorage.getItem(PENDING_INVITE_TOKEN_KEY);
    const code = window.localStorage.getItem(PENDING_INVITE_CODE_KEY);
    if (!token && !code) return { token: null, code: null };

    const at = Number(window.localStorage.getItem(PENDING_INVITE_AT_KEY));
    if (!Number.isFinite(at) || at <= 0 || now - at > PENDING_INVITE_TTL_MS) {
      clearPendingInvite();
      return { token: null, code: null };
    }
    return { token, code };
  } catch {
    return { token: null, code: null };
  }
}

/**
 * In-memory "an invite is being auto-accepted right now" flag (this tab only).
 *
 * PendingInviteResolver sets it synchronously the moment it starts consuming a
 * stashed invite, and clears it when the join settles. AppLayout reads it to
 * SUPPRESS its onboarding-wizard redirect during that window: joining an org
 * completes onboarding server-side, but AppLayout's own `/api/user/profile`
 * fetch can read a stale `onboardingCompleted:false` and push the creator to
 * /onboarding — which then bounces them to /posts/create instead of the
 * dashboard where both roadmaps co-render. React runs the (child) resolver
 * effect before the (parent) AppLayout effect, so the flag is set in time.
 */
let resolvingPendingInvite = false;

export function setResolvingPendingInvite(value: boolean): void {
  resolvingPendingInvite = value;
}

export function isResolvingPendingInvite(): boolean {
  return resolvingPendingInvite;
}

/** Wipe every pending-invite key (on consume or expiry). */
export function clearPendingInvite(): void {
  try {
    window.localStorage.removeItem(PENDING_INVITE_TOKEN_KEY);
    window.localStorage.removeItem(PENDING_INVITE_CODE_KEY);
    window.localStorage.removeItem(PENDING_INVITE_AT_KEY);
  } catch {
    /* noop */
  }
}
