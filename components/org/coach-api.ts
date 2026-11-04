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

export interface ArchivedDeal {
  id: string;
  name: string;
  archivedAt: string;
}

/**
 * One open UGC deal the student can join, as GET .../joinable lists it: the
 * creator's own join-card shape plus `brandSponsored`, `defaultHashtags` and
 * `dailyVideos`. Mirrors the contract's JoinableDeal (lib/org/coach-joinable-types.ts,
 * the API unit's file); structural, so the two stay assignable.
 */
export interface JoinableDeal {
  id: string;
  name: string;
  description: string | null;
  color: string;
  logoUrl: string | null;
  brandLabel: string;
  niche: string | null;
  /** The brand sets the terms: name, hashtags, posts per day and pay are read-only. */
  brandSponsored: boolean;
  paymentPerVideo: number | null;
  basePayMinViews: number;
  cpmRate: number | null;
  cpmViewUnit: number;
  cpmCapViews: number | null;
  viewBonuses: { views: number; bonus: number }[];
  defaultHashtags: string | null;
  dailyVideos: number;
}

/** A picked account the server could not move onto the new deal. */
export interface BindError {
  accountId: string;
  error: string;
}

/** The success body of a coach create or join. */
export interface AddedDealBody {
  deal?: Partial<CoachDeal> & { id: string; name: string; brandSponsored?: boolean };
  bindErrors?: unknown;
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

/** A live account of the student. TRACKING = added by username, it cannot post. */
export interface StudentAccount {
  id: string;
  platform: string;
  username: string;
  kind: "LOGIN" | "TRACKING";
  campaignId: string | null;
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
};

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
