/**
 * PUT /api/creator/preferred-editor — disabled.
 * Creators no longer choose editors; leaders assign via editor-assignments.
 */
import { NextResponse } from "next/server";

export async function PUT() {
  return NextResponse.json(
    { error: "Creator editor preferences are no longer supported" },
    { status: 410 },
  );
}
