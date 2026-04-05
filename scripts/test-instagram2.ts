/**
 * Diagnostic: check video info + try publishing with detailed error fields.
 * Usage: npx dotenv -e .env.local -- npx tsx scripts/test-instagram2.ts
 */
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";
import axios from "axios";
import { execSync } from "child_process";

const GRAPH = "https://graph.instagram.com/v21.0";
const VIDEO_URL =
  "https://tsvfsdtcvxfwqqogjtab.supabase.co/storage/v1/object/public/videos/cmn3jgrxd0000wfow0hkv8m7e/1775322725706-phrasly-eason10-transcoded.mp4";

async function main() {
  // Check video with ffprobe
  console.log("--- Video info (ffprobe) ---");
  try {
    const probe = execSync(
      `ffprobe -v quiet -print_format json -show_format -show_streams "${VIDEO_URL}" 2>&1`,
      { timeout: 30000 }
    ).toString();
    const info = JSON.parse(probe);
    for (const s of info.streams || []) {
      console.log(`Stream: ${s.codec_type} | codec: ${s.codec_name} | ${s.width}x${s.height} | ${s.duration}s | pix_fmt: ${s.pix_fmt}`);
    }
    console.log(`Format: ${info.format?.format_name} | duration: ${info.format?.duration}s | size: ${(info.format?.size / 1024 / 1024).toFixed(1)}MB`);
  } catch (err: any) {
    console.log("ffprobe not available locally, skipping video check");
  }

  // Get account
  const account = await prisma.connectedAccount.findFirst({
    where: { platform: "INSTAGRAM" },
    orderBy: { updatedAt: "desc" },
  });
  if (!account) { console.error("No account"); process.exit(1); }

  const token = decrypt(account.accessToken);
  const userId = account.platformUserId;
  console.log("\nAccount:", account.username, "| userId:", userId);

  // Check what fields are available on the user
  console.log("\n--- User info ---");
  try {
    const res = await axios.get(`${GRAPH}/${userId}`, {
      params: { fields: "id,username,biography,media_count,profile_picture_url", access_token: token },
    });
    console.log(JSON.stringify(res.data, null, 2));
  } catch (err: any) {
    console.log("User info error:", err.response?.status, JSON.stringify(err.response?.data));
  }

  // Try with the user's Login API id instead of user_id
  const loginApiId = "26552112414423319";
  console.log("\n--- Test: Create container with Login API ID:", loginApiId, "---");
  try {
    const res = await axios.post(`${GRAPH}/${loginApiId}/media`, null, {
      params: {
        media_type: "REELS",
        video_url: VIDEO_URL,
        caption: "Test #diagnostic",
        access_token: token,
      },
    });
    console.log("Container with loginApiId:", res.data);

    // Poll this one too
    const cid = res.data.id;
    for (let i = 0; i < 12; i++) {
      await new Promise(r => setTimeout(r, 5000));
      const s = await axios.get(`${GRAPH}/${cid}`, {
        params: { fields: "status_code,status,id", access_token: token },
      });
      console.log(`  Poll #${i+1}:`, JSON.stringify(s.data));
      if (s.data.status_code === "FINISHED" || s.data.status_code === "ERROR") break;
    }
  } catch (err: any) {
    console.log("Login API ID error:", err.response?.status, JSON.stringify(err.response?.data));
  }

  // Also try with graph.facebook.com instead of graph.instagram.com
  console.log("\n--- Test: graph.facebook.com endpoint ---");
  try {
    const res = await axios.post(`https://graph.facebook.com/v21.0/${userId}/media`, null, {
      params: {
        media_type: "REELS",
        video_url: VIDEO_URL,
        caption: "Test #diagnostic2",
        access_token: token,
      },
    });
    console.log("graph.facebook.com container:", res.data);

    const cid = res.data.id;
    for (let i = 0; i < 12; i++) {
      await new Promise(r => setTimeout(r, 5000));
      const s = await axios.get(`https://graph.facebook.com/v21.0/${cid}`, {
        params: { fields: "status_code,status,id", access_token: token },
      });
      console.log(`  Poll #${i+1}:`, JSON.stringify(s.data));
      if (s.data.status_code === "FINISHED" || s.data.status_code === "ERROR") break;
    }
  } catch (err: any) {
    console.log("graph.facebook.com error:", err.response?.status, JSON.stringify(err.response?.data));
  }

  await prisma.$disconnect();
}

main().catch(console.error);
