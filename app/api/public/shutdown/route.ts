/**
 * GET /api/public/shutdown — whether Ripple is shut down (lib/shutdown.ts).
 *
 * Read by middleware (lib/shutdown-edge.ts), which cannot reach Prisma. Public:
 * the answer is a single boolean the shutdown page already tells everyone.
 */
import { NextResponse } from "next/server";
import { isShutDown } from "@/lib/shutdown";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(
    { shutDown: await isShutDown() },
    { headers: { "Cache-Control": "no-store" } },
  );
}
