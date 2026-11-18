/**
 * The coach's student controls talk to these routes (contract K3). Client-safe:
 * types, URL builders and one fetch helper, nothing that reads the database.
 *
 * Every write is the coach's own session on the community lens
 * (`?orgKind=community`). Under View-as the controls never render, and the
 * middleware refuses the write anyway.
 */
import type { DealEditableValues } from "@/lib/campaigns/deal-fields";

/** One of the student's coach-editable UGC deals, as GET and the writes return it. */
export type CoachDeal = { id: string; updatedAt: string } & DealEditableValues;

/**
 * One of the student's active UGC deals (the payload's `activeDeals`): every
 * deal a coach may link accounts to, with its terms. A brand-sponsored deal's
 * terms are read-only.
 */
export type ActiveDeal = CoachDeal & {
  /** The coach edits its terms and may archive it. */
  editable: boolean;
  /** A brand's deal: read-only terms, and no tracking-only account goes on it. */
  brandSponsored: boolean;
  /** The student's live accounts on it. */
  accountCount: number;
};

export interface ArchivedDeal {
  id: string;
  name: string;
  archivedAt: string;
}

/** One open UGC deal the student can join, as GET .../joinable lists it (the server's own type). */
export type { JoinableDeal } from "@/lib/org/coach-joinable-types";

/** A picked account the server could not move onto the new deal. */
export interface BindError {
  accountId: string;
  error: string;
}

/** The success body of a coach create or join. */
export interface AddedDealBody {
  deal?: Partial<CoachDeal> & { id: string; name: string; brandSponsored?: boolean };
  bindErrors?: unknown;
  /**
   * A create only: the deal is made but its pay did not save (the student
   * changed it mid-request). One plain sentence; the deal has default pay.
   */
  payError?: unknown;
}

/** `bindErrors` as the server sent it, keeping only well-formed rows. */
export function readBindErrors(raw: unknown): BindError[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r) => {
    const row = r as { accountId?: unknown; error?: unknown };
    return typeof row?.accountId === "string" && typeof row.error === "string"
      ? [{ accountId: row.accountId, error: row.error }]
      : [];
  });
}

/** Mirrors lib/sync/sync-health.ts (server-only: it imports prisma). */
export type SyncErrorKind = "deferred" | "auth" | "provider" | "payload" | "not-found" | "unknown";

/** One account's sync health, as GET /api/community/creators/[id] sends it (ISO strings). */
export interface AccountSyncHealth {
  /** The last good sync. */
  lastSyncedAt: string | null;
  /** Set while failing: the first failure of the current run. */
  failingSince: string | null;
  errorKind: SyncErrorKind | null;
  failCount: number;
}

/** The payload's per-account sync facts. Absent on the brand twin and on a write's `account`. */
export interface AccountSyncFacts {
  sync?: AccountSyncHealth;
  /** On a community's program row: never a UGC deal. */
  onProgramRow?: boolean;
  /** On THIS community's program row (joining put it there): the coach may move it onto a deal. */
  ownProgramRow?: boolean;
  /** The same platform account connected twice: rows sharing this id are one account. */
  twinGroup?: string | null;
}

/** A legacy boosted (PARTNER) account: listed read-only, it no longer syncs. */
export interface PartnerAccount {
  id: string;
  platform: string;
  username: string;
  lastSyncedAt: string | null;
}

/** A live account of the student. TRACKING = added by username, it cannot post. */
export interface StudentAccount extends AccountSyncFacts {
  id: string;
  platform: string;
  username: string;
  kind: "LOGIN" | "TRACKING";
  campaignId: string | null;
  /** The payload's server-resolved profile link (a write's `account` has none). */
  profileUrl?: string | null;
  /** The login lapsed: the student must reconnect it. */
  needsReauth?: boolean;
}

const enc = encodeURIComponent;
const lens = "?orgKind=community";

export const coachUrls = {
  deals: (creatorId: string) => `/api/org/members/${enc(creatorId)}/deals${lens}`,
  joinable: (creatorId: string) => `/api/org/members/${enc(creatorId)}/joinable${lens}`,
  join: (creatorId: string) => `/api/org/members/${enc(creatorId)}/deals/join${lens}`,
  deal: (creatorId: string, dealId: string) =>
    `/api/org/members/${enc(creatorId)}/deals/${enc(dealId)}${lens}`,
  archive: (creatorId: string, dealId: string) =>
    `/api/org/members/${enc(creatorId)}/deals/${enc(dealId)}/archive${lens}`,
  accounts: (creatorId: string) => `/api/org/members/${enc(creatorId)}/accounts${lens}`,
  account: (creatorId: string, accountId: string) =>
    `/api/org/members/${enc(creatorId)}/accounts/${enc(accountId)}${lens}`,
  /** POST re-syncs every account's videos; GET reads the day's budget. */
  refresh: (creatorId: string) => `/api/org/members/${enc(creatorId)}/refresh${lens}`,
  /** GET: one match job's state after a refresh (`matchJobId`). */
  matchStatus: (creatorId: string, jobId: string) =>
    `/api/org/members/${enc(creatorId)}/refresh${lens}&match=${enc(jobId)}`,
};

/** POST .../refresh, 200: every account was re-synced inside the request (10-60 s). */
export interface CoachRefreshOk {
  synced: number;
  accounts: number;
  refreshedAt: string;
  remainingToday: number;
  /**
   * The cross-platform matching that follows the refresh finished before the
   * response (absent from an older server). false: it is still running, so the
   * page polls `matchJobId` (waitForMatch) and reads the videos again when it settles.
   */
  matched?: boolean;
  /** Only with `matched: false`: the match job to poll. */
  matchJobId?: string;
}

/**
 * How often the page reads a running match job, and for how long at most.
 * 4 min: the server's inline wait dropped from 45 s to ~8 s (Vercel cost pass,
 * 2026-11-16), so the page waits longer to keep the ~225 s total it had.
 */
export const MATCH_POLL_MS = 3_000;
export const MATCH_WAIT_MS = 4 * 60_000;

/**
 * Poll the student's match job until it settles: "done" or "failed", "timeout"
 * after MATCH_WAIT_MS, "aborted" when `signal` fires (the page unmounted). A
 * 5xx or network failure is read again; a 4xx (left the roster) ends it.
 */
export async function waitForMatch(
  creatorId: string,
  jobId: string,
  signal?: AbortSignal,
): Promise<"done" | "failed" | "timeout" | "aborted"> {
  const end = Date.now() + MATCH_WAIT_MS;
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(resolve, ms);
      signal?.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
    });
  while (!signal?.aborted) {
    await sleep(Math.min(MATCH_POLL_MS, Math.max(0, end - Date.now())));
    if (signal?.aborted) break;
    const r = await coachRequest<{ match?: unknown }>(coachUrls.matchStatus(creatorId, jobId), "GET", undefined, "");
    if (signal?.aborted) break;
    if (r.ok && (r.body.match === "done" || r.body.match === "failed")) return r.body.match;
    if (!r.ok && r.status >= 400 && r.status < 500) return "failed";
    if (Date.now() >= end) return "timeout";
  }
  return "aborted";
}

/** GET .../refresh. */
export interface CoachRefreshStatus {
  remainingToday: number;
  lastRefreshedAt: string | null;
}

export type CoachRefreshResult =
  | { kind: "ok"; body: CoachRefreshOk }
  /**
   * 429, on either limit: the day's (remainingToday 0) or the spacing between
   * two refreshes (remainingToday > 0, the real count left today).
   */
  | { kind: "limited"; error: string; retryAfterSec: number; remainingToday: number }
  /** 403 (not a coach, View-as, or not on the roster), 404, 5xx, a network failure or a malformed body. */
  | { kind: "error" };

/** Refresh every video across every account of the student, as they would themselves. */
export async function refreshStudent(creatorId: string): Promise<CoachRefreshResult> {
  try {
    const res = await fetch(coachUrls.refresh(creatorId), { method: "POST" });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (
      res.ok &&
      typeof json?.synced === "number" &&
      typeof json.accounts === "number" &&
      typeof json.refreshedAt === "string" &&
      typeof json.remainingToday === "number"
    ) {
      return { kind: "ok", body: json as unknown as CoachRefreshOk };
    }
    if (res.status === 429) {
      const sec = Number(json?.retryAfterSec);
      return {
        kind: "limited",
        error: typeof json?.error === "string" && json.error.trim() ? json.error.trim() : "No refreshes left today.",
        retryAfterSec: Number.isFinite(sec) && sec > 0 ? sec : 0,
        remainingToday:
          typeof json?.remainingToday === "number" && json.remainingToday > 0 ? json.remainingToday : 0,
      };
    }
  } catch {
    // Network failure: the plain error below.
  }
  return { kind: "error" };
}

/** "45 minutes", "3 hours": rounded up, so retrying at that time works. */
export function retryAfterLabel(sec: number): string {
  const m = Math.max(1, Math.ceil(sec / 60));
  if (m < 60) return `${m} ${m === 1 ? "minute" : "minutes"}`;
  const h = Math.ceil(sec / 3600);
  return `${h} ${h === 1 ? "hour" : "hours"}`;
}

export type CoachResult<T> =
  | { ok: true; status: number; body: T }
  | { ok: false; status: number; error: string; code?: string };

/**
 * One JSON request. A refusal comes back as the server's own sentence; a
 * network failure or a body with no sentence gets `fallback`.
 */
export async function coachRequest<T>(
  url: string,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  body: unknown,
  /** The sentence when the server sends none; per status when it is a function. */
  fallback: string | ((status: number) => string),
): Promise<CoachResult<T>> {
  const say = (status: number) => (typeof fallback === "function" ? fallback(status) : fallback);
  try {
    const res = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (res.ok) return { ok: true, status: res.status, body: (json ?? {}) as T };
    return {
      ok: false,
      status: res.status,
      error: typeof json?.error === "string" ? json.error : say(res.status),
      code: typeof json?.code === "string" ? json.code : undefined,
    };
  } catch {
    return { ok: false, status: 0, error: say(0) };
  }
}
