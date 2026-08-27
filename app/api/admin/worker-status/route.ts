/**
 * GET /api/admin/worker-status — returns heartbeat status for all worker services
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { readAllHeartbeats } from "@/lib/worker-heartbeat";

export async function GET(_req: NextRequest) {
  const { error } = await requireAdmin("page:stats");
  if (error) return error;

  const heartbeats = await readAllHeartbeats();
  return NextResponse.json(heartbeats);
}
