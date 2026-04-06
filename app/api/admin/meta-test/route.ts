/**
 * POST /api/admin/meta-test — Run all required Meta API test calls
 * Temporary route to register test calls for App Review.
 * Delete after App Review is approved.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";
import axios from "axios";

export async function POST(_req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  // Find a Business account (insights only work on Business, not Creator)
  const accounts = await prisma.connectedAccount.findMany({
    where: { platform: "INSTAGRAM" },
    orderBy: { updatedAt: "desc" },
  });

  const results: Record<string, string> = {};

  for (const account of accounts) {
    let token: string;
    try {
      token = decrypt(account.accessToken);
    } catch {
      continue;
    }
    const userId = account.platformUserId;
    const tag = `@${account.username}`;

    // instagram_business_basic + public_profile
    try {
      const res = await axios.get(`https://graph.instagram.com/v25.0/me`, {
        params: { fields: "id,username,account_type,media_count,profile_picture_url", access_token: token },
      });
      results[`${tag} basic/public_profile`] = `OK — ${res.data.username} (${res.data.account_type})`;

      // instagram_business_manage_insights (needs BUSINESS account)
      if (res.data.account_type === "BUSINESS") {
        try {
          const insightsRes = await axios.get(`https://graph.instagram.com/v25.0/${userId}/insights`, {
            params: { metric: "reach", period: "day", access_token: token },
          });
          results[`${tag} insights`] = `OK — ${insightsRes.data.data?.[0]?.name}`;
        } catch (e: any) {
          results[`${tag} insights`] = `FAIL — ${e.response?.data?.error?.message ?? e.message}`;
        }
      }
    } catch (e: any) {
      results[`${tag} basic`] = `FAIL — ${e.response?.data?.error?.message ?? e.message}`;
      continue;
    }

    // instagram_business_manage_comments
    try {
      const mediaRes = await axios.get(`https://graph.instagram.com/v25.0/${userId}/media`, {
        params: { limit: 1, access_token: token },
      });
      const mediaId = mediaRes.data?.data?.[0]?.id;
      if (mediaId) {
        const commentsRes = await axios.get(`https://graph.instagram.com/v25.0/${mediaId}/comments`, {
          params: { access_token: token },
        });
        results[`${tag} comments`] = `OK — ${commentsRes.data.data?.length ?? 0} comments`;
      }
    } catch (e: any) {
      results[`${tag} comments`] = `FAIL — ${e.response?.data?.error?.message ?? e.message}`;
    }

    // instagram_business_manage_messages
    try {
      const msgRes = await axios.get(`https://graph.instagram.com/v25.0/me/conversations`, {
        params: { platform: "instagram", access_token: token },
      });
      results[`${tag} messages`] = `OK — ${msgRes.data.data?.length ?? 0} conversations`;
    } catch (e: any) {
      results[`${tag} messages`] = `FAIL — ${e.response?.data?.error?.message ?? e.message}`;
    }
  }

  return NextResponse.json({ results });
}
