import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { routeHandler } from "@/lib/api/json-boundary";
import { logMcpAuth } from "@/lib/mcp/redact";

async function deleteHandler(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const { id } = await params;
  const now = new Date();
  const revoked = await prisma.$transaction(async tx => {
    const result = await tx.mcpGrant.updateMany({
      where: { id, userId, revokedAt: null },
      data: { revokedAt: now, revokedReason: "user" },
    });
    if (result.count === 0) return false;
    await tx.mcpToken.deleteMany({ where: { grantId: id } });
    return true;
  });
  if (!revoked) return NextResponse.json({ error: "Not found" }, { status: 404 });
  logMcpAuth("revoke", { userId, grantId: id });
  return NextResponse.json({ ok: true });
}

export const DELETE = routeHandler("user/mcp-connections/[id] DELETE", deleteHandler);
