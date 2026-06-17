/**
 * GET /api/sapient/scans/[id] — full scan detail for the feedback page
 * (timeline + moments + insights). Lazily settles a still-pending scan on view
 * so the page advances by polling, independent of the worker sweep.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSapientAccess } from "@/lib/sapient/access";
import { settleScanById } from "@/lib/sapient/settle";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const access = await requireSapientAccess();
  if (access.error) return access.error;

  const { id } = await params;
  let scan = await prisma.sapientScan.findFirst({
    where: { id, userId: access.userId },
  });
  if (!scan) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Best-effort lazy settle while pending (needs the API key; never fatal).
  if ((scan.status === "QUEUED" || scan.status === "RUNNING") && scan.scanId) {
    try {
      await settleScanById(scan.scanId);
      scan = (await prisma.sapientScan.findUnique({ where: { id } })) ?? scan;
    } catch (err) {
      console.error("[sapient] lazy settle failed:", err);
    }
  }

  return NextResponse.json(scan);
}
