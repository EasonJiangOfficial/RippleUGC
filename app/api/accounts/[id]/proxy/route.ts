/**
 * PATCH  /api/accounts/[id]/proxy — set or clear the per-account warmup proxy
 * DELETE /api/accounts/[id]/proxy — clear the proxy
 *
 * Proxy URL is validated, encrypted via AES-256-GCM (lib/encrypt.ts), and
 * stored on ConnectedAccount.proxyUrl. The plaintext is NEVER returned to
 * the client — only boolean hasProxy / server field. See GET /api/accounts.
 *
 * Expected format: http://user:pass@host:port  OR  http://host:port
 * Also accepts socks5:// and https://. Host must be non-empty.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import { z } from "zod";

const ALLOWED_PROTOCOLS = new Set(["http:", "https:", "socks5:", "socks4:"]);

// ── Validation ───────────────────────────────────────────────────────────────

const schema = z.object({
  proxyUrl: z
    .string()
    .trim()
    .min(1, "proxyUrl is required")
    .max(500, "proxyUrl too long")
    .refine(
      (val) => {
        try {
          const u = new URL(val);
          return (
            ALLOWED_PROTOCOLS.has(u.protocol) &&
            u.hostname.length > 0
          );
        } catch {
          return false;
        }
      },
      {
        message:
          "Must be a valid URL like http://user:pass@host:port or socks5://host:port",
      }
    ),
});

// ── PATCH ────────────────────────────────────────────────────────────────────

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { userId, error } = await requireSession();
    if (error) return error;

    const { id } = await params;
    const body = await req.json().catch(() => null);
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid request" },
        { status: 400 }
      );
    }

    const account = await prisma.connectedAccount.findFirst({
      where: { id, userId: userId! },
      select: { id: true },
    });
    if (!account) {
      return NextResponse.json({ error: "Account not found" }, { status: 404 });
    }

    const encrypted = encrypt(parsed.data.proxyUrl);
    await prisma.connectedAccount.update({
      where: { id },
      data: { proxyUrl: encrypted },
    });

    return NextResponse.json({ success: true, hasProxy: true });
  } catch (err) {
    console.error("[account-proxy] PATCH error:", err);
    return NextResponse.json({ error: "Failed to update proxy" }, { status: 500 });
  }
}

// ── DELETE ───────────────────────────────────────────────────────────────────

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { userId, error } = await requireSession();
    if (error) return error;

    const { id } = await params;
    const account = await prisma.connectedAccount.findFirst({
      where: { id, userId: userId! },
      select: { id: true },
    });
    if (!account) {
      return NextResponse.json({ error: "Account not found" }, { status: 404 });
    }

    await prisma.connectedAccount.update({
      where: { id },
      data: { proxyUrl: null },
    });

    return NextResponse.json({ success: true, hasProxy: false });
  } catch (err) {
    console.error("[account-proxy] DELETE error:", err);
    return NextResponse.json({ error: "Failed to clear proxy" }, { status: 500 });
  }
}
