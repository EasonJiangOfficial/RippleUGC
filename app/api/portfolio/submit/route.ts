/**
 * POST /api/portfolio/submit
 *
 * Public, no-auth. Validates the full portfolio brief, allocates a unique
 * subdomain slug, persists the `Portfolio` + its `PortfolioAsset` rows + an
 * INITIAL `PortfolioJob`, emails a magic link, and enqueues generation.
 *
 * Rate-limited per IP and per email. Returns `{ portfolioId }` only — the
 * creator manages the portfolio via the emailed magic link, never an id.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getClientIp } from "@/lib/rate-limit";
import {
  PortfolioFormSchema,
  collectAssetRefs,
} from "@/lib/portfolio/schema";
import { allocateSlug } from "@/lib/portfolio/slug";
import { createMagicLink, buildStatusUrl } from "@/lib/portfolio/magic-link";
import { sendMagicLinkEmail } from "@/lib/portfolio/email";
import { enqueuePortfolioJob } from "@/lib/portfolio/queue";
import {
  limitSubmitByIp,
  limitSubmitByEmail,
} from "@/lib/portfolio/rate-limit";
import { subdomainFor } from "@/lib/portfolio/vercel";

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);

  const ipLimit = await limitSubmitByIp(ip);
  if (!ipLimit.allowed) {
    return NextResponse.json(
      { error: "Too many submissions from this network. Try again later." },
      { status: 429 },
    );
  }

  const body = await req.json().catch(() => null);
  const parsed = PortfolioFormSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Some details need fixing",
        fieldErrors: parsed.error.flatten().fieldErrors,
      },
      { status: 400 },
    );
  }
  const form = parsed.data;

  const emailLimit = await limitSubmitByEmail(form.email);
  if (!emailLimit.allowed) {
    return NextResponse.json(
      { error: "You've created several portfolios recently. Try again later." },
      { status: 429 },
    );
  }

  try {
    const slug = await allocateSlug(form.preferredSlug);
    const assetRefs = collectAssetRefs(form);

    // Persist Portfolio + assets + INITIAL job atomically.
    const { portfolio, jobId } = await prisma.$transaction(async (tx) => {
      const created = await tx.portfolio.create({
        data: {
          slug,
          email: form.email.toLowerCase(),
          status: "PENDING",
          formData: form,
          subdomain: subdomainFor(slug),
          assets: {
            create: assetRefs.map(({ kind, ref }, idx) => ({
              kind,
              storagePath: ref.storagePath,
              mimeType: ref.mimeType,
              sizeBytes: ref.sizeBytes,
              caption: ref.caption ?? null,
              sortOrder: idx,
            })),
          },
        },
      });

      const job = await tx.portfolioJob.create({
        data: {
          portfolioId: created.id,
          type: "INITIAL",
          status: "QUEUED",
        },
      });

      return { portfolio: created, jobId: job.id };
    });

    // Magic link (best-effort email).
    const link = await createMagicLink({
      portfolioId: portfolio.id,
      email: form.email,
      purpose: "MANAGE",
    });
    await sendMagicLinkEmail({
      to: form.email,
      displayName: form.displayName,
      statusUrl: buildStatusUrl(link.rawToken),
    });

    // Enqueue generation and record the BullMQ job id for the stale-job guard.
    try {
      const bullJobId = await enqueuePortfolioJob({
        portfolioId: portfolio.id,
        jobId,
        type: "INITIAL",
      });
      await prisma.portfolioJob.update({
        where: { id: jobId },
        data: { bullJobId },
      });
    } catch (err) {
      // Redis down — keep the row PENDING so an admin can re-enqueue.
      console.error("[portfolio/submit] enqueue failed:", err);
    }

    return NextResponse.json({ portfolioId: portfolio.id, slug });
  } catch (err) {
    console.error("[portfolio/submit] failed:", err);
    return NextResponse.json(
      { error: "Could not create your portfolio. Please try again." },
      { status: 500 },
    );
  }
}
