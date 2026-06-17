/**
 * POST /api/webhooks/sapient — Sapient scan-completion callback.
 *
 * We DON'T trust the webhook body: we take only the scan_id from it and
 * re-fetch the authoritative scan from the API (settleScanById). So a spoofed
 * body can at worst trigger a re-fetch of one of our own scans — no data is
 * accepted from the request. Always 200s on settle failure so Sapient doesn't
 * hammer-retry; the worker poll-sweep is the backstop.
 */
import { NextRequest, NextResponse } from "next/server";
import { settleScanById } from "@/lib/sapient/settle";

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as
    | { scan_id?: string; scanId?: string; id?: string }
    | null;
  const scanId = body?.scan_id ?? body?.scanId ?? body?.id;
  if (typeof scanId !== "string" || !scanId) {
    return NextResponse.json({ error: "missing scan_id" }, { status: 400 });
  }

  try {
    await settleScanById(scanId);
  } catch (err) {
    // Swallow → 200 so Sapient doesn't retry-storm; the worker sweep retries.
    console.error("[sapient webhook] settle failed:", err);
  }
  return NextResponse.json({ ok: true });
}
