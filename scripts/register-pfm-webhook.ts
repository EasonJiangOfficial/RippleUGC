/**
 * Register (or show) the RippleUGC webhook with Post for Me.
 *
 * PFM will POST `social.account.created` / `social.account.updated` events
 * to our /api/webhooks/post-for-me route so freshly-connected accounts
 * bind instantly instead of waiting for the next /accounts poll.
 *
 * Run:
 *   POST_FOR_ME_API_KEY=pfm_live_xxx npx tsx scripts/register-pfm-webhook.ts
 *
 * Optional override of the receiver URL:
 *   PFM_WEBHOOK_URL=https://staging.example.com/api/webhooks/post-for-me
 *
 * The script prints the webhook `secret` — set it as
 * POST_FOR_ME_WEBHOOK_SECRET in Vercel (all environments) and redeploy.
 */
import axios from "axios";

const BASE = process.env.POST_FOR_ME_API_BASE ?? "https://api.postforme.dev";
const KEY = process.env.POST_FOR_ME_API_KEY;
const WEBHOOK_URL =
  process.env.PFM_WEBHOOK_URL ??
  "https://www.rippleugc.com/api/webhooks/post-for-me";

const EVENT_TYPES = ["social.account.created", "social.account.updated"];

if (!KEY) {
  console.error("POST_FOR_ME_API_KEY is required");
  process.exit(1);
}

interface PfmWebhook {
  id: string;
  url: string;
  secret: string;
  event_types: string[];
}

async function main(): Promise<void> {
  const headers = {
    Authorization: `Bearer ${KEY}`,
    "Content-Type": "application/json",
  };

  // Reuse an existing webhook on the same URL rather than duplicating.
  const list = await axios.get<{ data?: PfmWebhook[] }>(
    `${BASE}/v1/webhooks`,
    { headers, timeout: 20_000 },
  );
  const existing = (list.data?.data ?? []).find((w) => w.url === WEBHOOK_URL);

  if (existing) {
    console.log("Webhook already registered:");
    console.log(`  id          : ${existing.id}`);
    console.log(`  url         : ${existing.url}`);
    console.log(`  event_types : ${existing.event_types.join(", ")}`);
    console.log(`  secret      : ${existing.secret}`);
    console.log("");
    console.log(
      "→ Ensure POST_FOR_ME_WEBHOOK_SECRET in Vercel matches the secret above.",
    );
    return;
  }

  const res = await axios.post<PfmWebhook>(
    `${BASE}/v1/webhooks`,
    { url: WEBHOOK_URL, event_types: EVENT_TYPES },
    { headers, timeout: 20_000 },
  );

  console.log("Webhook created:");
  console.log(`  id          : ${res.data.id}`);
  console.log(`  url         : ${res.data.url}`);
  console.log(`  event_types : ${res.data.event_types.join(", ")}`);
  console.log(`  secret      : ${res.data.secret}`);
  console.log("");
  console.log(
    "→ Set POST_FOR_ME_WEBHOOK_SECRET to the secret above in Vercel " +
      "(all environments), then redeploy.",
  );
}

main().catch((err) => {
  const detail =
    err && typeof err === "object" && "response" in err
      ? JSON.stringify(
          (err as { response?: { data?: unknown } }).response?.data ?? {},
        )
      : err instanceof Error
        ? err.message
        : String(err);
  console.error("Failed:", detail);
  process.exit(1);
});
