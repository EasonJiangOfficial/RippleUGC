/**
 * Instagram Business profile fetcher.
 *
 * Uses the Facebook Login path (graph.facebook.com/v25.0). Requires the
 * decrypted Instagram User access token obtained via Facebook Login OAuth.
 *
 * See docs/META_API_REFERENCE_2026.md section 4 for endpoint contract.
 */
import axios, { AxiosError } from "axios";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";

const GRAPH = "https://graph.facebook.com/v25.0";
const REQUEST_TIMEOUT_MS = 10_000;

const PROFILE_FIELDS = [
  "id",
  "name",
  "username",
  "biography",
  "profile_picture_url",
  "followers_count",
  "follows_count",
  "media_count",
  "website",
].join(",");

export interface InstagramProfile {
  id: string;
  username: string;
  displayName: string | null;
  biography: string | null;
  profilePictureUrl: string | null;
  followersCount: number | null;
  followsCount: number | null;
  mediaCount: number | null;
  website: string | null;
}

interface RawProfileResponse {
  id?: unknown;
  name?: unknown;
  username?: unknown;
  biography?: unknown;
  profile_picture_url?: unknown;
  followers_count?: unknown;
  follows_count?: unknown;
  media_count?: unknown;
  website?: unknown;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function logAxiosError(prefix: string, err: unknown): void {
  if (axios.isAxiosError(err)) {
    const axErr = err as AxiosError<unknown>;
    console.error(
      `[ig-profile] ${prefix} failed:`,
      axErr.response?.status,
      JSON.stringify(axErr.response?.data ?? axErr.message)
    );
    return;
  }
  if (err instanceof Error) {
    console.error(`[ig-profile] ${prefix} failed:`, err.message);
    return;
  }
  console.error(`[ig-profile] ${prefix} failed:`, String(err));
}

/**
 * Fetch IG Business profile fields from graph.facebook.com.
 *
 * Pass the DECRYPTED Instagram User access token (the user token from FB Login OAuth).
 * Returns null if the request fails — never throws.
 */
export async function fetchInstagramBusinessProfile(
  igUserId: string,
  accessToken: string
): Promise<InstagramProfile | null> {
  const url = `${GRAPH}/${encodeURIComponent(igUserId)}`;
  console.log("[ig-profile] GET", url, "fields=", PROFILE_FIELDS);

  try {
    const res = await axios.get<RawProfileResponse>(url, {
      params: {
        fields: PROFILE_FIELDS,
        access_token: accessToken,
      },
      timeout: REQUEST_TIMEOUT_MS,
    });

    const raw = res.data;
    const id = asString(raw.id);
    const username = asString(raw.username);

    if (!id || !username) {
      console.error("[ig-profile] response missing id/username:", JSON.stringify(raw));
      return null;
    }

    return {
      id,
      username,
      displayName: asString(raw.name),
      biography: asString(raw.biography),
      profilePictureUrl: asString(raw.profile_picture_url),
      followersCount: asNumber(raw.followers_count),
      followsCount: asNumber(raw.follows_count),
      mediaCount: asNumber(raw.media_count),
      website: asString(raw.website),
    };
  } catch (err: unknown) {
    logAxiosError("fetchInstagramBusinessProfile", err);
    return null;
  }
}

/**
 * Fetch and persist profile for a connected account.
 *
 * Looks up the account, decrypts its accessToken, calls
 * fetchInstagramBusinessProfile, and updates the row + sets profileSyncedAt.
 *
 * Throws on DB error. Does NOT throw on Graph API error — logs and returns false.
 */
export async function syncProfileForAccount(
  connectedAccountId: string
): Promise<boolean> {
  const account = await prisma.connectedAccount.findUnique({
    where: { id: connectedAccountId },
    select: {
      id: true,
      platform: true,
      platformUserId: true,
      accessToken: true,
    },
  });

  if (!account) {
    console.error("[ig-profile] account not found:", connectedAccountId);
    return false;
  }

  if (!account.accessToken) {
    console.error("[ig-profile] account has no accessToken:", connectedAccountId);
    return false;
  }

  let decryptedToken: string;
  try {
    decryptedToken = decrypt(account.accessToken);
  } catch (err: unknown) {
    logAxiosError("decrypt accessToken", err);
    return false;
  }

  const profile = await fetchInstagramBusinessProfile(
    account.platformUserId,
    decryptedToken
  );

  if (!profile) {
    return false;
  }

  await prisma.connectedAccount.update({
    where: { id: connectedAccountId },
    data: {
      displayName: profile.displayName,
      profilePictureUrl: profile.profilePictureUrl,
      followersCount: profile.followersCount,
      followsCount: profile.followsCount,
      mediaCount: profile.mediaCount,
      biography: profile.biography,
      website: profile.website,
      profileSyncedAt: new Date(),
    },
  });

  console.log("[ig-profile] synced", {
    connectedAccountId,
    username: profile.username,
    followers: profile.followersCount,
  });

  return true;
}
