/**
 * Diagnostic script: test Instagram publishing end-to-end.
 * Usage: npx dotenv -e .env.local -- npx tsx scripts/test-instagram.ts
 */
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";
import axios from "axios";

const GRAPH = "https://graph.instagram.com/v21.0";

// A known-good public test video (Instagram's own test video)
const TEST_VIDEO_URL =
  "https://sample-videos.com/video321/mp4/720/big_buck_bunny_720p_1mb.mp4";

async function main() {
  // Find the Instagram account
  const account = await prisma.connectedAccount.findFirst({
    where: { platform: "INSTAGRAM" },
    orderBy: { updatedAt: "desc" },
  });

  if (!account) {
    console.error("No Instagram account found in database");
    process.exit(1);
  }

  const token = decrypt(account.accessToken);
  const userId = account.platformUserId;
  console.log("Account:", account.username, "| platformUserId:", userId);
  console.log("Token starts with:", token.substring(0, 20) + "...");
  console.log("Token expires:", account.tokenExpiresAt);

  // Step 0: Verify token is valid by fetching user info
  console.log("\n--- Step 0: Verify token ---");
  try {
    const meRes = await axios.get(`${GRAPH}/me`, {
      params: { fields: "id,username,user_id,account_type", access_token: token },
    });
    console.log("GET /me response:", JSON.stringify(meRes.data, null, 2));
    console.log("  id (Login API):", meRes.data.id);
    console.log("  user_id (Graph API):", meRes.data.user_id);
    console.log("  username:", meRes.data.username);
    console.log("  account_type:", meRes.data.account_type);

    if (meRes.data.user_id && meRes.data.user_id !== userId) {
      console.warn("⚠️  MISMATCH: stored platformUserId =", userId, "but /me user_id =", meRes.data.user_id);
    }
  } catch (err: any) {
    console.error("GET /me FAILED:", err.response?.status, JSON.stringify(err.response?.data));
    process.exit(1);
  }

  // Step 1: Check permissions
  console.log("\n--- Step 1: Check permissions ---");
  try {
    const permRes = await axios.get(`${GRAPH}/me/permissions`, {
      params: { access_token: token },
    });
    console.log("Permissions:", JSON.stringify(permRes.data, null, 2));
  } catch (err: any) {
    console.error("Permissions check failed:", err.response?.status, JSON.stringify(err.response?.data));
  }

  // Step 2: Try creating a container with YOUR Supabase video URL
  const supabaseVideoUrl =
    "https://tsvfsdtcvxfwqqogjtab.supabase.co/storage/v1/object/public/videos/cmn3jgrxd0000wfow0hkv8m7e/1775322725706-phrasly-eason10-transcoded.mp4";

  // Test with BOTH videos
  const videos = [
    { label: "Supabase video", url: supabaseVideoUrl },
    { label: "Test video (known-good)", url: TEST_VIDEO_URL },
  ];

  for (const video of videos) {
    console.log(`\n--- Step 2: Create container (${video.label}) ---`);
    console.log("Video URL:", video.url);
    let containerId: string | null = null;
    try {
      const containerRes = await axios.post(`${GRAPH}/${userId}/media`, null, {
        params: {
          media_type: "REELS",
          video_url: video.url,
          caption: "Test post #diagnostic",
          access_token: token,
        },
      });
      containerId = containerRes.data.id;
      console.log("Container created:", containerRes.data);
    } catch (err: any) {
      console.error("Container creation FAILED:", err.response?.status, JSON.stringify(err.response?.data));
      continue;
    }

    if (!containerId) continue;

    // Poll container status
    console.log(`--- Polling (${video.label}) ---`);
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => setTimeout(r, 5000));
      try {
        const statusRes = await axios.get(`${GRAPH}/${containerId}`, {
          params: {
            fields: "status_code,status,id",
            access_token: token,
          },
        });
        console.log(`Poll #${i + 1}:`, JSON.stringify(statusRes.data));

        if (statusRes.data.status_code === "FINISHED") {
          console.log(`\n✅ ${video.label}: Container FINISHED — ready to publish`);
          console.log("(Not actually publishing to avoid creating a real post)");
          break;
        }
        if (statusRes.data.status_code === "ERROR") {
          console.error(`\n❌ ${video.label}: Container ERROR:`, JSON.stringify(statusRes.data));
          break;
        }
      } catch (err: any) {
        console.error(`Poll #${i + 1} failed:`, err.response?.status, JSON.stringify(err.response?.data));
      }
    }
  } // end for each video

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error("Script failed:", err);
  process.exit(1);
});
