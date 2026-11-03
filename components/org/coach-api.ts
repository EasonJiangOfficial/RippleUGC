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
  method: "POST" | "PATCH" | "DELETE",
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
