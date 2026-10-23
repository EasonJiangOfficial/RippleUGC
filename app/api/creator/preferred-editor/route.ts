/**
 * PUT /api/creator/preferred-editor — disabled.
 * Creators no longer choose editors; leaders assign via editor-assignments.
 */
import { NextResponse } from "next/server";
import { routeHandler } from "@/lib/api/json-boundary";

async function putHandler() {
  return NextResponse.json(
    { error: "Creator editor preferences are no longer supported" },
    { status: 410 },
  );
}

export const PUT = routeHandler("creator/preferred-editor PUT", putHandler);
