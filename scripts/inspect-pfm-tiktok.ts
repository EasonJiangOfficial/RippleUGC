/**
 * Diagnostic: print every Post for Me social account for this user with
 * the FULL response payload, so we can see what fields are populated for
 * TikTok accounts (especially `metadata` — the OpenAPI schema documents
 * it as an opaque object, but PFM may stash the @handle in there).
 *
 * Run:
 *   POST_FOR_ME_API_KEY=pfm_live_xxx npx tsx scripts/inspect-pfm-tiktok.ts
 */
import axios from "axios";

const BASE = process.env.POST_FOR_ME_API_BASE ?? "https://api.postforme.dev";
const KEY = process.env.POST_FOR_ME_API_KEY;

if (!KEY) {
  console.error("POST_FOR_ME_API_KEY is required");
  process.exit(1);
}

async function main(): Promise<void> {
  const res = await axios.get(`${BASE}/v1/social-accounts`, {
    headers: {
      Authorization: `Bearer ${KEY}`,
      "Content-Type": "application/json",
    },
    params: { limit: 50 },
    timeout: 20_000,
  });

  const items = res.data?.data ?? [];
  console.log(`Found ${items.length} PFM social accounts\n`);

  for (const a of items) {
    console.log("─".repeat(60));
    console.log(
      `[${a.platform}] id=${a.id}  status=${a.status}  external_id=${a.external_id ?? "(none)"}`,
    );
    console.log(`  username       : ${JSON.stringify(a.username)}`);
    console.log(`  user_id        : ${JSON.stringify(a.user_id)}`);
    console.log(`  profile_photo  : ${a.profile_photo_url ? "set" : "(null)"}`);
    if (a.metadata && Object.keys(a.metadata).length > 0) {
      console.log(`  metadata       : ${JSON.stringify(a.metadata, null, 2)}`);
    } else {
      console.log(`  metadata       : (empty)`);
    }
    // Also fetch the single-account endpoint — it sometimes carries
    // extra fields the list endpoint omits.
    try {
      const single = await axios.get(
        `${BASE}/v1/social-accounts/${encodeURIComponent(a.id)}`,
        {
          headers: {
            Authorization: `Bearer ${KEY}`,
            "Content-Type": "application/json",
          },
          timeout: 20_000,
        },
      );
      const known = new Set([
        "id",
        "platform",
        "username",
        "user_id",
        "profile_photo_url",
        "access_token",
        "refresh_token",
        "access_token_expires_at",
        "refresh_token_expires_at",
        "status",
        "external_id",
        "metadata",
      ]);
      const extras: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(single.data ?? {})) {
        if (!known.has(k)) extras[k] = v;
      }
      if (Object.keys(extras).length > 0) {
        console.log(`  GET /{id} extra keys → ${JSON.stringify(extras)}`);
      }
      if (single.data?.metadata) {
        const md = single.data.metadata;
        if (md && typeof md === "object" && Object.keys(md).length > 0) {
          console.log(
            `  GET /{id} metadata → ${JSON.stringify(md, null, 2)}`,
          );
        }
      }
    } catch (err) {
      console.log(
        `  GET /{id} failed: ${err instanceof Error ? err.message : err}`,
      );
    }
  }
  console.log("─".repeat(60));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack : err);
  process.exit(1);
});
