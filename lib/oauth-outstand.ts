/**
 * Outstand connect — signed state, network allow-list, org id, authorize URL.
 *
 * Outstand's connect is a plain browser redirect:
 *
 *   https://www.outstand.so/app/api/socials/{network}/{orgId}?redirect_uri=…
 *
 * and the creator comes back to our callback with
 * `?success=true&account_id=…&network_unique_id=…&username=…` (or `?error=…`).
 *
 * Outstand echoes NOTHING of ours back — no `state` param — so the tie between
 * the redirect and the creator who started it has to live on OUR side. Two
 * independent locks, both required:
 *
 *  1. `requireSession()` in the callback is the AUTHORITY for user identity,
 *     exactly as the Post-For-Me callback does it. The row is always written
 *     for the session user, never for a user named in the URL, so no query
 *     param can point a connect at somebody else's account.
 *  2. An HMAC-signed, single-use state in an httpOnly cookie carries the
 *     network + campaign across the round trip and is checked to belong to the
 *     session user. Signed with NEXTAUTH_SECRET (same construction as
 *     lib/messaging/oauth-state.ts), so it cannot be minted by a caller;
 *     httpOnly + SameSite=Lax, so a cross-site page cannot plant one; and the
 *     callback DELETES it on every terminal branch, which is what makes a
 *     replay of the identical callback URL fail (the second hit finds no
 *     cookie). Single-use therefore needs no Redis and cannot fail open.
 */
import { createHmac, timingSafeEqual, randomBytes } from "crypto";
import type { Platform } from "@prisma/client";

/** Outstand network slug → our Platform. The ONLY networks we connect. */
const NETWORK_TO_PLATFORM = {
  instagram: "INSTAGRAM",
  tiktok: "TIKTOK",
  youtube: "YOUTUBE",
  facebook: "FACEBOOK",
} as const satisfies Record<string, Platform>;

export type OutstandNetwork = keyof typeof NETWORK_TO_PLATFORM;

/** The signed-state cookie. httpOnly + SameSite=Lax; deleted on use. */
export const OUTSTAND_STATE_COOKIE = "outstand_state";

/** 15 min, matching the PFM connect cookie — ample for an OAuth round trip. */
export const OUTSTAND_STATE_TTL_SECONDS = 900;

/** Narrow an untrusted network slug. Returns null for anything off-list. */
export function toOutstandNetwork(
  raw: string | null | undefined,
): OutstandNetwork | null {
  const slug = raw?.trim().toLowerCase() ?? "";
  return slug in NETWORK_TO_PLATFORM ? (slug as OutstandNetwork) : null;
}

export function networkToPlatform(network: OutstandNetwork): Platform {
  return NETWORK_TO_PLATFORM[network];
}

export interface OutstandState {
  userId: string;
  network: OutstandNetwork;
  campaignId: string | null;
}

function secret(): string {
  const s = process.env.NEXTAUTH_SECRET;
  if (!s) throw new Error("NEXTAUTH_SECRET is not set (needed to sign OAuth state)");
  return s;
}

function sign(body: string): string {
  return createHmac("sha256", secret()).update(body).digest("base64url");
}

/** Mint a signed state binding this connect to `userId` + `network`. */
export function createOutstandState(state: OutstandState): string {
  const body = Buffer.from(
    JSON.stringify({
      u: state.userId,
      n: state.network,
      c: state.campaignId,
      r: randomBytes(8).toString("hex"),
      t: Date.now(),
    }),
    "utf8",
  ).toString("base64url");
  return `${body}.${sign(body)}`;
}

/**
 * Verify a state token. Returns null when forged, tampered, malformed or
 * expired. Constant-time signature compare; the network is re-narrowed against
 * the allow-list so even a validly signed legacy token can't smuggle one in.
 */
export function verifyOutstandState(
  raw: string | null | undefined,
): OutstandState | null {
  if (!raw || typeof raw !== "string") return null;
  const dot = raw.lastIndexOf(".");
  if (dot === -1) return null;
  const body = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);

  let expected: string;
  try {
    expected = sign(body);
  } catch {
    return null;
  }
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(body, "base64url").toString("utf8"),
    ) as { u?: unknown; n?: unknown; c?: unknown; t?: unknown };
    if (typeof parsed.u !== "string" || !parsed.u) return null;
    if (typeof parsed.t !== "number") return null;
    if (Date.now() - parsed.t > OUTSTAND_STATE_TTL_SECONDS * 1000) return null;
    const network = toOutstandNetwork(
      typeof parsed.n === "string" ? parsed.n : null,
    );
    if (!network) return null;
    return {
      userId: parsed.u,
      network,
      campaignId: typeof parsed.c === "string" && parsed.c ? parsed.c : null,
    };
  } catch {
    return null;
  }
}

/**
 * Our Outstand organization id.
 *
 * NOT a per-creator value and NOT documented on the backend-integration page:
 * it is the single org that owns `OUTSTAND_API_KEY`, and every row of
 * `GET /v1/social-networks` carries it as `orgId` (verified live, 2026-08-19 —
 * all eight configured networks returned the same id). Derived at runtime so a
 * key rotation to a different org can never leave a stale literal in the source
 * sending every creator into a broken flow. `OUTSTAND_ORG_ID` short-circuits the
 * call when set. Cached for the life of the process; the value never changes.
 */
let cachedOrgId: string | null = null;

export async function getOutstandOrgId(): Promise<string> {
  const override = process.env.OUTSTAND_ORG_ID?.trim();
  if (override) return override;
  if (cachedOrgId) return cachedOrgId;

  const key = process.env.OUTSTAND_API_KEY;
  if (!key) throw new Error("OUTSTAND_API_KEY is not set");
  const base = (process.env.OUTSTAND_API_BASE ?? "https://api.outstand.so/v1")
    .replace(/\/+$/, "");

  const res = await fetch(`${base}/social-networks`, {
    headers: { Authorization: `Bearer ${key}` },
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`Outstand /social-networks returned ${res.status}`);
  }
  const body = (await res.json()) as { data?: Array<{ orgId?: unknown }> };
  const orgId = body.data?.find(
    (row) => typeof row.orgId === "string" && row.orgId,
  )?.orgId;
  if (typeof orgId !== "string" || !orgId) {
    throw new Error("Outstand /social-networks returned no orgId");
  }
  cachedOrgId = orgId;
  return orgId;
}

/** Test seam — drop the memoized org id. */
export function resetOutstandOrgIdCache(): void {
  cachedOrgId = null;
}

/** Build the hosted-connect URL ourselves. Used as the FALLBACK when the
 *  auth-url API is unreachable, and to validate what that API hands back. */
export function outstandAuthorizeUrl(
  network: OutstandNetwork,
  orgId: string,
  redirectUri: string,
): string {
  const url = new URL(
    `https://www.outstand.so/app/api/socials/${network}/${encodeURIComponent(orgId)}`,
  );
  url.searchParams.set("redirect_uri", redirectUri);
  return url.toString();
}

/** Only ever redirect a creator to Outstand's own host. */
const OUTSTAND_CONNECT_HOST = "www.outstand.so";

/**
 * The URL to send the creator to, asked of Outstand rather than assumed.
 *
 * `POST /v1/social-networks/{network}/auth-url` returns the authoritative
 * connect URL (verified live, 2026-08-19: it returns exactly the documented
 * `/app/api/socials/{network}/{orgId}` shape). Preferring it means an Outstand
 * change to that shape does not silently break us. If the call fails, or hands
 * back anything not on {@link OUTSTAND_CONNECT_HOST}, we fall back to building
 * the documented URL from the derived org id — so an outage of their API does
 * not take every connect down with it, and a compromised/odd response can never
 * become an open redirect.
 *
 * NOTE: their response carries `state=<orgId>` — the SAME constant for every
 * creator and every connect, with no entropy, signature or nonce. It is NOT a
 * CSRF token and is deliberately ignored. Our own signed, single-use state
 * cookie is what binds the round trip to a user.
 */
export async function getOutstandConnectUrl(
  network: OutstandNetwork,
  redirectUri: string,
): Promise<string> {
  const key = process.env.OUTSTAND_API_KEY;
  const base = (process.env.OUTSTAND_API_BASE ?? "https://api.outstand.so/v1")
    .replace(/\/+$/, "");

  if (key) {
    try {
      const res = await fetch(`${base}/social-networks/${network}/auth-url`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ redirect_uri: redirectUri }),
        cache: "no-store",
      });
      if (res.ok) {
        const body = (await res.json()) as { data?: { auth_url?: unknown } };
        const authUrl = body.data?.auth_url;
        if (typeof authUrl === "string" && authUrl) {
          const parsed = new URL(authUrl);
          if (parsed.protocol === "https:" && parsed.host === OUTSTAND_CONNECT_HOST) {
            return authUrl;
          }
          console.warn(
            "[outstand] auth-url returned an off-host URL, falling back",
            { host: parsed.host },
          );
        }
      } else {
        console.warn("[outstand] auth-url returned", res.status);
      }
    } catch (err) {
      console.warn(
        "[outstand] auth-url call failed, falling back:",
        err instanceof Error ? err.message : err,
      );
    }
  }

  return outstandAuthorizeUrl(network, await getOutstandOrgId(), redirectUri);
}

/**
 * Human-readable copy for a failed connect. Outstand's `?error=` value is
 * upstream-controlled prose, so it is MAPPED to one of our own sentences and
 * never echoed into a redirect. Never blank.
 */
export function outstandFailureMessage(
  rawError: string | null | undefined,
): string {
  const normalized = rawError?.trim().toLowerCase() ?? "";
  if (
    normalized.includes("denied") ||
    normalized.includes("cancel") ||
    normalized.includes("abort")
  ) {
    return "You cancelled the connection, so nothing was changed. You can try again.";
  }
  if (normalized.includes("expired")) {
    return "That connection link expired before it finished. Please start the connect again.";
  }
  return "Outstand could not connect that account. Please try again, or pick a different account.";
}
