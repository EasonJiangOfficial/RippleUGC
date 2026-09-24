import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { routeHandler } from "@/lib/api/json-boundary";
import { readCreatorPersonReport, readEditorPersonReport } from "@/lib/admin/person-reports";

export const dynamic = "force-dynamic";

function parsePage(value: string | null): number | null {
  if (value === null) return 1;
  if (!/^[1-9]\d{0,5}$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

async function getHandler(req: NextRequest, { params }: { params: Promise<{ userId: string }> }) {
  const url = new URL(req.url);
  const view = url.searchParams.get("view");
  if (view !== "creator" && view !== "editor") {
    return NextResponse.json({ error: "view must be creator or editor" }, { status: 400 });
  }
  const { error } = view === "creator"
    ? await requireAdmin("manage.credits")
    : await requireAdmin("page:editors");
  if (error) return error;
  const { userId } = await params;
  if (!userId) return NextResponse.json({ error: "User ID required" }, { status: 400 });
  const jobsPage = parsePage(url.searchParams.get("jobsPage"));
  const requestsPage = parsePage(url.searchParams.get("requestsPage"));
  const ledgerPage = parsePage(url.searchParams.get("ledgerPage"));
  const dealsPage = parsePage(url.searchParams.get("dealsPage"));
  if (!jobsPage || !requestsPage || !ledgerPage || !dealsPage) {
    return NextResponse.json({ error: "Pages must be positive integers" }, { status: 400 });
  }
  const report = view === "creator"
    ? await readCreatorPersonReport(userId, ledgerPage, dealsPage)
    : await readEditorPersonReport(userId, jobsPage, requestsPage);
  if (!report) return NextResponse.json({ error: "User not found" }, { status: 404 });
  return NextResponse.json(report, { headers: { "Cache-Control": "private, no-store" } });
}

export const GET = routeHandler("admin/people/[userId] GET", getHandler);
