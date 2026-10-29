import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyLegacyEligibility } from "@/lib/auth/legacy-resubscribe-request";
import { legacyResubscribeDirectEligibility } from "@/lib/email/legacy-paid-migration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };
const schema = z.object({
  messageKey: z.string().max(512).regex(/^legacy-resubscribe:[A-Za-z0-9_-]+:sub_[A-Za-z0-9_]+:\d{1,12}$/),
  to: z.string().email().max(254),
}).strict();
async function boundedBody(req: NextRequest) {
  if (!req.body) return "";
  const reader = req.body.getReader(); const decoder = new TextDecoder();
  let size = 0; let body = "";
  try {
    for (;;) {
      const chunk = await reader.read(); if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 2048) { await reader.cancel(); throw new Error("body-too-large"); }
      body += decoder.decode(chunk.value, { stream: true });
    }
    return body + decoder.decode();
  } finally { reader.releaseLock(); }
}
/** No account writes, cookie auth, content logging or per-user response fields. */
export async function POST(req: NextRequest) {
  const timestamp = req.headers.get("x-ripple-timestamp"); const signature = req.headers.get("x-ripple-signature");
  if (!process.env.NEXTAUTH_SECRET || !timestamp || !signature) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers });
  let body: string;
  try { body = await boundedBody(req); } catch { return NextResponse.json({ error: "Invalid request" }, { status: 400, headers }); }
  if (!verifyLegacyEligibility(body, timestamp, signature)) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers });
  let input: z.infer<typeof schema>;
  try { input = schema.parse(JSON.parse(body)); } catch { return NextResponse.json({ error: "Invalid request" }, { status: 400, headers }); }
  try {
    const eligible = await legacyResubscribeDirectEligibility(input.messageKey, input.to);
    return NextResponse.json({ eligible }, { headers });
  } catch { return NextResponse.json({ error: "Unavailable" }, { status: 503, headers }); }
}
