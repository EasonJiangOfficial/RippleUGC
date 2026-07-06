import { NextRequest, NextResponse } from "next/server";
import { requireOrgManager } from "@/lib/community/auth";
import { getOrgVaDetail } from "@/lib/va/leader-overview";
import { parseWorkspacePeriod } from "@/lib/workspace/period";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ vaId: string }> },
) {
  const { orgId, error } = await requireOrgManager();
  if (error) return error;

  const { vaId } = await params;
  const { since, period } = parseWorkspacePeriod(
    req.nextUrl.searchParams.get("period"),
  );

  const detail = await getOrgVaDetail(orgId!, vaId, { since });
  if (!detail) {
    return NextResponse.json({ error: "VA not found" }, { status: 404 });
  }

  return NextResponse.json({ period, ...detail });
}
