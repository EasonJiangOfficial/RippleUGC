/**
 * THE ONE MODULE THAT TALKS TO THE EDITING API.
 *
 * ⚠️ THE ROUTES BELOW DO NOT EXIST ON MAIN YET. They are the contract the
 * editing-API unit is building (branch `prod/v2-editing-api`, branched off the
 * schema port). Every fetch this page makes lives in this file precisely so
 * that rewiring to the real routes is ONE edit here, and never a hunt through
 * four components.
 *
 * Until they land, `GET /api/editing/requests` 404s, `loadEditingRequests`
 * returns `{ requests: [], campaigns: [] }`, and the page renders its empty
 * state. No component throws, and nothing on main breaks.
 *
 * Every function returns a plain result object rather than throwing, so the
 * components stay free of try/catch and fetch entirely.
 *
 * ═══ THE CONTRACT ══════════════════════════════════════════════════════════
 *   GET    /api/editing/requests
 *            -> { requests: EditingRequestDto[], campaigns: EditingCampaignDto[] }
 *   POST   /api/editing/requests
 *            { referenceUrl, notes, videoIds, clientKey } -> 201
 *   GET    /api/editing/requests/[id]/delivery      -> { url }
 *   POST   /api/editing/requests/[id]/add-to-planner
 *            { campaignId } -> 200
 *   PATCH  /api/editing/requests/[id]  { note }     -> 200  (ask for a remake)
 *   DELETE /api/editing/requests/[id]               -> 200  (withdraw)
 *
 * `videoIds` are `Video` row ids from main's ONE client uploader
 * (`uploadVideoFile`, lib/upload/video-upload.ts). The API unit maps them to
 * `EditRequestAsset.storagePath`; the client never invents a storage key.
 *
 * `referenceUrl` is a raw pasted link. The server resolves it to
 * `EditRequest.referenceVideoId` + `referenceVideoType` exactly as
 * `POST /api/posts/[id]/reference-video/from-url` already does for a post.
 */
import { safeJson } from "@/lib/safe-json";
import type {
  EditingCampaignDto,
  EditingRequestDto,
} from "@/components/editing/editing-contract";

export const EDITING_REQUESTS_ENDPOINT = "/api/editing/requests";

export interface EditingRequestsPayload {
  requests: EditingRequestDto[];
  campaigns: EditingCampaignDto[];
}

/** `{ ok: true }` or `{ ok: false, error }` with a sentence a creator can read. */
export type MutationResult = { ok: true } | { ok: false; error: string };

function ok(): MutationResult {
  return { ok: true };
}

function failed(message: string): MutationResult {
  return { ok: false, error: message };
}

async function mutate(
  input: string,
  init: RequestInit,
  fallback: string,
): Promise<MutationResult> {
  try {
    const res = await fetch(input, init);
    if (res.ok) return ok();
    const body = await safeJson<{ error?: string }>(res);
    return failed(
      typeof body?.error === "string" && body.error ? body.error : fallback,
    );
  } catch {
    return failed(fallback);
  }
}

const JSON_HEADERS = { "Content-Type": "application/json" } as const;

/**
 * The whole page's data, in one request. Both tabs render the SAME array, so
 * the queue and the deliveries library cannot disagree: they are two
 * renderings of one list, not two fetches.
 */
export async function loadEditingRequests(): Promise<EditingRequestsPayload> {
  try {
    const res = await fetch(EDITING_REQUESTS_ENDPOINT);
    if (!res.ok) return { requests: [], campaigns: [] };
    const body = await safeJson<Partial<EditingRequestsPayload>>(res);
    return {
      requests: Array.isArray(body?.requests) ? body.requests : [],
      campaigns: Array.isArray(body?.campaigns) ? body.campaigns : [],
    };
  } catch {
    return { requests: [], campaigns: [] };
  }
}

/**
 * A short-lived signed URL for the finished cut, minted on demand.
 *
 * Fetched on OPEN rather than with the list: signed URLs expire, and minting
 * one per row on every page load would both leak them into a list nobody has
 * clicked and spend the presign budget on videos nobody is watching.
 */
export async function resolveDeliveryUrl(
  requestId: string,
): Promise<string | null> {
  try {
    const res = await fetch(
      `${EDITING_REQUESTS_ENDPOINT}/${encodeURIComponent(requestId)}/delivery`,
    );
    if (!res.ok) return null;
    const body = await safeJson<{ url?: string }>(res);
    return typeof body?.url === "string" && body.url ? body.url : null;
  } catch {
    return null;
  }
}

export function addDeliveryToPlanner(
  requestId: string,
  campaignId: string,
): Promise<MutationResult> {
  return mutate(
    `${EDITING_REQUESTS_ENDPOINT}/${encodeURIComponent(requestId)}/add-to-planner`,
    {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ campaignId }),
    },
    "Could not put that video on the planner.",
  );
}

/**
 * Withdraw a request nobody has claimed. No body: main captures no cancel
 * reason, because V2's reason codes existed to explain a credit refund and
 * there are no credits here.
 */
export function withdrawEditingRequest(
  requestId: string,
): Promise<MutationResult> {
  return mutate(
    `${EDITING_REQUESTS_ENDPOINT}/${encodeURIComponent(requestId)}`,
    { method: "DELETE" },
    "Could not withdraw that request.",
  );
}

/** Reject a delivered cut and ask the same editor for another round. */
export function requestEditingRevision(
  requestId: string,
  note: string,
): Promise<MutationResult> {
  return mutate(
    `${EDITING_REQUESTS_ENDPOINT}/${encodeURIComponent(requestId)}`,
    { method: "PATCH", headers: JSON_HEADERS, body: JSON.stringify({ note }) },
    "Could not send that back to the editor.",
  );
}

export interface SendEditingRequestInput {
  readonly referenceUrl: string;
  readonly notes: string | null;
  readonly videoIds: readonly string[];
  /** Idempotency key, so a double submit raises one job and not two. */
  readonly clientKey: string;
}

export function sendEditingRequest(
  input: SendEditingRequestInput,
): Promise<MutationResult> {
  return mutate(
    EDITING_REQUESTS_ENDPOINT,
    { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(input) },
    "Could not send that to your editor.",
  );
}
