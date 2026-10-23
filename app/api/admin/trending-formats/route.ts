/**
 * Admin Trending Formats CRUD.
 *
 * GET    /api/admin/trending-formats — list all formats (incl. unpublished)
 * POST   /api/admin/trending-formats — create a format
 * PATCH  /api/admin/trending-formats — update a format
 * DELETE /api/admin/trending-formats — delete a format
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import {
  listTrendingFormatsForAdmin,
  createTrendingFormat,
  updateTrendingFormat,
  deleteTrendingFormat,
  createTrendingFormatSchema,
  updateTrendingFormatSchema,
  deleteTrendingFormatSchema,
  InvalidNicheIdsError,
} from "@/lib/inspiration/trending-formats";

export async function GET() {
  const { error } = await requireAdmin("page:inspiration-content");
  if (error) return error;

  const formats = await listTrendingFormatsForAdmin();
  return NextResponse.json({ formats });
}

export async function POST(req: NextRequest) {
  const { error } = await requireAdmin("page:inspiration-content");
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = createTrendingFormatSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  try {
    const result = await createTrendingFormat(parsed.data);
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof InvalidNicheIdsError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    const message =
      err instanceof Error ? err.message : "Failed to create trending format";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  const { error } = await requireAdmin("page:inspiration-content");
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = updateTrendingFormatSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  try {
    const result = await updateTrendingFormat(parsed.data);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof InvalidNicheIdsError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    const message =
      err instanceof Error ? err.message : "Failed to update trending format";
    if (message === "Trending format not found") {
      return NextResponse.json({ error: message }, { status: 404 });
    }
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const { error } = await requireAdmin("page:inspiration-content");
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = deleteTrendingFormatSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  try {
    await deleteTrendingFormat(parsed.data.id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to delete trending format";
    if (message.includes("Record to delete does not exist")) {
      return NextResponse.json(
        { error: "Trending format not found" },
        { status: 404 },
      );
    }
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
