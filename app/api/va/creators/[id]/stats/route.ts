import { NextResponse } from "next/server";
import { requireVa } from "@/lib/va/auth";
import { getVaCreatorStats } from "@/lib/va/creator-stats";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const { vaUserId, creatorIds, error } = await requireVa();
  if (error) return error;

  if (!creatorIds.includes(id)) {
    return NextResponse.json({ error: "Creator not found" }, { status: 404 });
  }

  const stats = await getVaCreatorStats(vaUserId, id);

  return NextResponse.json({ stats });
}
