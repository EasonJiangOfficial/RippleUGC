/**
 * Finalize a Facebook Login OAuth flow by upserting a ConnectedAccount for
 * the chosen Page → IG Business Account pair.
 *
 * Shared between:
 *   - app/api/oauth/facebook/callback/route.ts (auto-finalize when only 1 page)
 *   - app/api/oauth/facebook/select-page/route.ts (user picked a page)
 *
 * Steps:
 *   1. Fetch IG username via /{igUserId}?fields=username&access_token=USER_TOKEN
 *   2. Encrypt user-level long-lived token + page-level access token
 *   3. Upsert ConnectedAccount with all FB Page fields populated
 *   4. Fire-and-forget: profile sync, post sync, brand inspiration propagation,
 *      thumbnail matching trigger
 *
 * Returns the saved ConnectedAccount (without sensitive token fields).
 */
import axios from "axios";
import dayjs from "dayjs";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import { syncInstagramPosts } from "@/lib/sync/instagram-sync";
import { matchQueue } from "@/lib/queue";
import { migrateLinksAfterReconnect } from "@/lib/matching/migrate-links";
import { syncBrandInspirationForCreator } from "@/lib/brand-inspiration";
import { syncProfileForAccount } from "@/lib/instagram/profile";

const GRAPH = "https://graph.facebook.com/v25.0";
const REQUEST_TIMEOUT_MS = 10_000;

export interface ConnectFbPageInput {
  userId: string;
  igBusinessAccountId: string;
  pageId: string;
  pageName: string;
  pageAccessToken: string; // plaintext — will be encrypted here
  userAccessToken: string; // plaintext — will be encrypted here
  userTokenExpiresIn: number; // seconds
  campaignId: string | null;
}

export interface ConnectFbPageResult {
  id: string;
  username: string;
  igBusinessAccountId: string;
  pageId: string;
  pageName: string;
}

interface UsernameResponse {
  username?: unknown;
}

async function fetchIgUsername(
  igUserId: string,
  userAccessToken: string,
): Promise<string> {
  const res = await axios.get<UsernameResponse>(
    `${GRAPH}/${encodeURIComponent(igUserId)}`,
    {
      params: { fields: "username", access_token: userAccessToken },
      timeout: REQUEST_TIMEOUT_MS,
    },
  );
  const username = res.data.username;
  if (typeof username !== "string" || username.length === 0) {
    throw new Error("Instagram Graph API did not return a username");
  }
  return username;
}

export async function connectFacebookPage(
  input: ConnectFbPageInput,
): Promise<ConnectFbPageResult> {
  const username = await fetchIgUsername(
    input.igBusinessAccountId,
    input.userAccessToken,
  );

  const encryptedUserToken = encrypt(input.userAccessToken);
  const encryptedPageToken = encrypt(input.pageAccessToken);
  const tokenExpiresAt = dayjs()
    .add(input.userTokenExpiresIn, "second")
    .toDate();

  const account = await prisma.connectedAccount.upsert({
    where: {
      userId_platform_platformUserId: {
        userId: input.userId,
        platform: "INSTAGRAM",
        platformUserId: input.igBusinessAccountId,
      },
    },
    create: {
      userId: input.userId,
      platform: "INSTAGRAM",
      platformUserId: input.igBusinessAccountId,
      username,
      accessToken: encryptedUserToken,
      tokenExpiresAt,
      fbPageId: input.pageId,
      fbPageName: input.pageName,
      pageAccessToken: encryptedPageToken,
      ...(input.campaignId ? { campaignId: input.campaignId } : {}),
    },
    update: {
      username,
      accessToken: encryptedUserToken,
      tokenExpiresAt,
      fbPageId: input.pageId,
      fbPageName: input.pageName,
      pageAccessToken: encryptedPageToken,
      disconnectedAt: null,
      ...(input.campaignId ? { campaignId: input.campaignId } : {}),
    },
  });

  // Fire-and-forget: profile sync
  syncProfileForAccount(account.id).catch((err) =>
    console.error(
      "[fb-connect] syncProfileForAccount failed:",
      err instanceof Error ? err.message : String(err),
    ),
  );

  // Fire-and-forget: initial post sync + matching
  syncInstagramPosts(
    account.id,
    input.igBusinessAccountId,
    input.userAccessToken,
  )
    .then(() => migrateLinksAfterReconnect(input.userId, account.id))
    .then(() =>
      matchQueue.add(
        "match-after-oauth",
        { userId: input.userId },
        { jobId: `match-oauth-${input.userId}-${Date.now()}` },
      ),
    )
    .catch((err) =>
      console.error(
        "[fb-connect] Initial post sync or match trigger failed:",
        err instanceof Error ? err.message : String(err),
      ),
    );

  // Fire-and-forget: propagate to brand memberships
  prisma.brandMembership
    .findMany({
      where: { creatorId: input.userId },
      select: { brandId: true },
    })
    .then((memberships) =>
      Promise.all(
        memberships.map((m) =>
          syncBrandInspirationForCreator(m.brandId, input.userId),
        ),
      ),
    )
    .catch((err) =>
      console.error(
        "[fb-connect] Brand inspiration sync failed:",
        err instanceof Error ? err.message : String(err),
      ),
    );

  return {
    id: account.id,
    username,
    igBusinessAccountId: input.igBusinessAccountId,
    pageId: input.pageId,
    pageName: input.pageName,
  };
}
