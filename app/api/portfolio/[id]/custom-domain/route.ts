/**
 * Custom-domain management for a portfolio. PAID-only.
 *
 *  POST   /api/portfolio/[id]/custom-domain?token=<raw>  — attach a domain,
 *         returns the DNS records the creator must add.
 *  GET    /api/portfolio/[id]/custom-domain?token=<raw>  — re-check verification.
 *  DELETE /api/portfolio/[id]/custom-domain?token=<raw>  — detach the domain.
 *
 * Authorized by a MANAGE magic-link token. Gated on Vercel being configured.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getClientIp, checkRateLimit } from "@/lib/rate-limit";
import { verifyManageLink } from "@/lib/portfolio/magic-link";
import {
  addCustomDomain,
  removeProjectDomain,
  getDomainVerification,
  isVercelConfigured,
  getBaseDomain,
} from "@/lib/portfolio/vercel";

const domainSchema = z.object({
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .min(4)
    .max(253)
    .regex(
      /^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/,
      "Enter a valid domain (e.g. yourname.com)",
    )
    .refine((d) => {
      // Never let a creator attach the RippleUGC base domain or any of its
      // subdomains as a "custom" domain — that would let a paid portfolio
      // hijack the platform host (or another creator's subdomain).
      const base = getBaseDomain().toLowerCase();
      return d !== base && !d.endsWith(`.${base}`);
    }, "That domain cannot be used"),
});

/** Shared guard: rate-limit, verify token, load a PAID portfolio with a project. */
async function authorize(
  req: NextRequest,
  id: string,
): Promise<
  | { ok: true; portfolioId: string; vercelProjectId: string }
  | { ok: false; response: NextResponse }
> {
  const rl = await checkRateLimit(`pf:domain:${getClientIp(req)}`, {
    maxRequests: 20,
    windowSec: 600,
  });
  if (!rl.allowed) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Too many requests" }, { status: 429 }),
    };
  }

  if (!isVercelConfigured()) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Custom domains are temporarily unavailable" },
        { status: 503 },
      ),
    };
  }

  const token = req.nextUrl.searchParams.get("token");
  if (!token) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Missing token" }, { status: 401 }),
    };
  }
  const verified = await verifyManageLink(token);
  if (!verified || verified.portfolioId !== id) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Invalid or expired link" },
        { status: 401 },
      ),
    };
  }

  const portfolio = await prisma.portfolio.findUnique({ where: { id } });
  if (!portfolio || portfolio.status === "DELETED") {
    return {
      ok: false,
      response: NextResponse.json({ error: "Not found" }, { status: 404 }),
    };
  }
  if (portfolio.status !== "PAID") {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Custom domains require a paid portfolio" },
        { status: 403 },
      ),
    };
  }
  if (!portfolio.vercelProjectId) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "This portfolio is not deployed yet" },
        { status: 409 },
      ),
    };
  }

  return {
    ok: true,
    portfolioId: portfolio.id,
    vercelProjectId: portfolio.vercelProjectId,
  };
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const auth = await authorize(req, id);
  if (!auth.ok) return auth.response;

  const body = await req.json().catch(() => null);
  const parsed = domainSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.errors[0]?.message ?? "Invalid domain" },
      { status: 400 },
    );
  }
  const domain = parsed.data.domain;

  // Reject if another portfolio already claimed it.
  const taken = await prisma.portfolio.findUnique({
    where: { customDomain: domain },
    select: { id: true },
  });
  if (taken && taken.id !== id) {
    return NextResponse.json(
      { error: "That domain is already in use" },
      { status: 409 },
    );
  }

  try {
    const result = await addCustomDomain(auth.vercelProjectId, domain);
    await prisma.portfolio.update({
      where: { id },
      data: { customDomain: domain, customDomainVerified: result.verified },
    });
    return NextResponse.json({
      domain: result.domain,
      verified: result.verified,
      dnsRecords: result.verification,
    });
  } catch (err) {
    console.error("[portfolio/custom-domain] add failed:", err);
    return NextResponse.json(
      { error: "Could not add the domain. Please try again." },
      { status: 500 },
    );
  }
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const auth = await authorize(req, id);
  if (!auth.ok) return auth.response;

  const portfolio = await prisma.portfolio.findUnique({
    where: { id },
    select: { customDomain: true },
  });
  if (!portfolio?.customDomain) {
    return NextResponse.json({ domain: null, verified: false, dnsRecords: [] });
  }

  try {
    const result = await getDomainVerification(
      auth.vercelProjectId,
      portfolio.customDomain,
    );
    if (result.verified) {
      await prisma.portfolio.update({
        where: { id },
        data: { customDomainVerified: true },
      });
    }
    return NextResponse.json({
      domain: result.domain,
      verified: result.verified,
      dnsRecords: result.verification,
    });
  } catch (err) {
    console.error("[portfolio/custom-domain] check failed:", err);
    return NextResponse.json(
      { error: "Could not check the domain. Please try again." },
      { status: 500 },
    );
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const auth = await authorize(req, id);
  if (!auth.ok) return auth.response;

  const portfolio = await prisma.portfolio.findUnique({
    where: { id },
    select: { customDomain: true },
  });
  if (!portfolio?.customDomain) {
    return NextResponse.json({ removed: true });
  }

  try {
    await removeProjectDomain(auth.vercelProjectId, portfolio.customDomain);
  } catch (err) {
    // Domain may already be gone on Vercel — still clear our row.
    console.error("[portfolio/custom-domain] remove failed:", err);
  }
  await prisma.portfolio.update({
    where: { id },
    data: { customDomain: null, customDomainVerified: false },
  });
  return NextResponse.json({ removed: true });
}
