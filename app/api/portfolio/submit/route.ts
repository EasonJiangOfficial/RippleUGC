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
import { randomBytes } from "crypto";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { headObject } from "@/lib/storage";
import { getClientIp } from "@/lib/rate-limit";
import {
  PortfolioFormSchema,
  collectAssetRefs,
  EXAMPLE_VIDEO_MAX_BYTES,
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
import { ingestSubmittedBrands } from "@/lib/portfolio/brand-ingest";
import { getPortfolioSettings } from "@/lib/portfolio/settings";

/** Aggregate cap on declared upload bytes for a single submission (250 MB). */
const MAX_TOTAL_UPLOAD_BYTES = 250 * 1024 * 1024;

/**
 * True iff a P2002 unique-constraint violation was on `Portfolio.slug` (or
 * its derived `subdomain` — `subdomainFor(slug)` is a pure function of slug,
 * so the two always collide together) rather than some OTHER unique column.
 *
 * This is the ONLY collision the retry loop below can fix by looping again
 * (`allocateSlug` picks a fresh candidate each attempt) — most importantly it
 * must NOT match `PortfolioAsset.storagePath`, which is deterministic (the
 * same asset re-submitted) and would otherwise burn the whole 5-attempt
 * budget retrying a collision that re-allocating the slug can never resolve.
 *
 * Prisma's `meta.target` shape varies by connector/version — matched as
 * either the column-name array (`["slug"]`) or the index-name string
 * (`"Portfolio_slug_key"` / `"Portfolio_subdomain_key"`). An absent/unknown
 * target fails closed (returns false), so an unrecognized P2002 never burns a
 * retry it can't fix either.
 */
function isSlugUniqueViolation(err: unknown): boolean {
  const target = (err as { meta?: { target?: unknown } } | null)?.meta
    ?.target;
  if (Array.isArray(target)) {
    return target.includes("slug") || target.includes("subdomain");
  }
  if (typeof target === "string") {
    return target.includes("slug") || target.includes("subdomain");
  }
  return false;
}

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);

  const ipLimit = await limitSubmitByIp(ip);
  if (!ipLimit.allowed) {
    return NextResponse.json(
      { error: "Too many submissions from this network. Try again later." },
      { status: 429 },
    );
  }

  // Admin master switch — when generation is disabled, refuse new portfolios.
  const settings = await getPortfolioSettings();
  if (!settings.generationEnabled) {
    return NextResponse.json(
      {
        error:
          "Portfolio generation is temporarily paused. Please check back soon.",
      },
      { status: 503 },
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

  const assetRefs = collectAssetRefs(form);

  // Task #131: `ref.sizeBytes`/`ref.mimeType` above are the CLIENT'S claims
  // from the upload-url step, re-typed into this submit payload. The
  // presigned PUT now binds the declared size into the S3 signature (see
  // `createSignedUploadUrl` / `app/api/portfolio/upload-url`), so an HONEST
  // upload's real bytes match what was declared THEN — but nothing ties that
  // to what gets declared HERE. A client could upload a 100 MB video against
  // an honestly-sized presigned URL and then submit with a fabricated small
  // `sizeBytes`, sailing past the aggregate cap below while the bucket still
  // holds (and this repo still bills for) the real bytes. Re-derive the
  // truth per storagePath with `headObject` and use THAT for every size
  // decision and for the persisted row — never the resubmitted claim. Also
  // doubles as an existence check: an asset the client never actually
  // uploaded (or that already got swept) fails here instead of silently
  // producing a row with absent bytes.
  const uniquePaths = [...new Set(assetRefs.map(({ ref }) => ref.storagePath))];
  const headByPath = new Map<
    string,
    { contentLength: number | null; contentType: string | null }
  >();
  for (const path of uniquePaths) {
    const head = await headObject(path);
    if (!head || (head.contentLength ?? 0) <= 0) {
      return NextResponse.json(
        {
          error:
            "One of your uploaded files could not be found. Please re-upload it and try again.",
        },
        { status: 400 },
      );
    }
    headByPath.set(path, head);
  }

  /** Per-kind cap, checked against the REAL (headObject) byte count. */
  const MAX_BYTES_BY_KIND: Partial<Record<(typeof assetRefs)[number]["kind"], number>> = {
    EXAMPLE_VIDEO: EXAMPLE_VIDEO_MAX_BYTES,
  };
  const DEFAULT_ASSET_MAX_BYTES = 25 * 1024 * 1024; // matches assetRefSchema's image cap

  let totalBytes = 0;
  for (const { kind, ref } of assetRefs) {
    const realBytes = headByPath.get(ref.storagePath)?.contentLength ?? 0;
    const cap = MAX_BYTES_BY_KIND[kind] ?? DEFAULT_ASSET_MAX_BYTES;
    if (realBytes > cap) {
      return NextResponse.json(
        {
          error:
            "One of your uploaded files exceeds the allowed size. Please re-upload a smaller file.",
        },
        { status: 413 },
      );
    }
    totalBytes += realBytes;
  }
  // Bound the aggregate so a single submission can't reference gigabytes of
  // S3 objects even when every individual asset is within its own cap.
  if (totalBytes > MAX_TOTAL_UPLOAD_BYTES) {
    return NextResponse.json(
      { error: "Your uploads are too large in total. Please remove some." },
      { status: 413 },
    );
  }

  const emailLimit = await limitSubmitByEmail(form.email);
  if (!emailLimit.allowed) {
    return NextResponse.json(
      { error: "You've created several portfolios recently. Try again later." },
      { status: 429 },
    );
  }

  // ── Live example selection (connected Instagram/TikTok accounts) ──────────
  //
  // Requires a signed-in Ripple session: connected accounts belong to a User,
  // and the saved selection is re-read under that user's id on every brief
  // build + live-endpoint request. The selection persists on dedicated
  // Portfolio columns (account ids + live flag + owning user) — NOT inside
  // formData — so there is exactly one source of truth and the stored form
  // JSON stays byte-compatible with manual portfolios.
  const { liveExamples, ...formForStorageBase } = form;
  // The live SELECTION (accountIds) lives on dedicated Portfolio columns, NOT
  // in formData. But the per-video CATEGORY overrides DO ride in formData
  // (keyed by postId) — the worker re-parses formData and applies them to the
  // freshly-picked live videos at build time. Keep ONLY non-default (non-
  // NORMAL) category entries, and only re-attach the key when something
  // remains, so a portfolio that never categorized a linked video stores the
  // byte-identical (no `liveExamples` key) shape it did before.
  const liveCategoryEntries = Object.entries(
    liveExamples?.categories ?? {},
  ).filter(([, cat]) => cat !== "NORMAL");
  const formForStorage =
    liveCategoryEntries.length > 0
      ? {
          ...formForStorageBase,
          liveExamples: { categories: Object.fromEntries(liveCategoryEntries) },
        }
      : formForStorageBase;
  let liveSelection: { userId: string; accountIds: string[] } | null = null;
  if (liveExamples && (liveExamples.accountIds?.length ?? 0) > 0) {
    const session = await getServerSession(authOptions);
    const sessionUserId = (session?.user as { id?: string } | undefined)?.id;
    if (!sessionUserId) {
      return NextResponse.json(
        {
          error:
            "Sign in to your RippleUGC account to use connected-account example videos, or remove the selection.",
        },
        { status: 401 },
      );
    }
    const requestedIds = [...new Set(liveExamples.accountIds ?? [])];
    const owned = await prisma.connectedAccount.findMany({
      where: {
        id: { in: requestedIds },
        userId: sessionUserId,
        disconnectedAt: null,
        platform: { in: ["INSTAGRAM", "TIKTOK"] },
      },
      select: { id: true },
    });
    if (owned.length !== requestedIds.length) {
      return NextResponse.json(
        {
          error:
            "Some selected accounts are not Instagram/TikTok accounts connected to your RippleUGC login. Re-select and try again.",
        },
        { status: 400 },
      );
    }
    liveSelection = {
      userId: sessionUserId,
      accountIds: owned.map((o) => o.id),
    };
  }

  try {

    // Persist Portfolio + assets + INITIAL job atomically. `allocateSlug` is
    // check-then-insert, so two concurrent submits with the same preferred
    // slug can both pass the existence check and then collide on the unique
    // `slug`/`subdomain` index. Retry on that collision (Prisma P2002) — each
    // retry re-allocates, picking the next free suffix.
    let portfolio: Awaited<ReturnType<typeof prisma.portfolio.create>> | null =
      null;
    let jobId = "";
    let slug = "";
    for (let attempt = 0; attempt < 5; attempt += 1) {
      slug = await allocateSlug(form.preferredSlug);
      try {
        const result = await prisma.$transaction(async (tx) => {
          const created = await tx.portfolio.create({
            data: {
              slug,
              email: form.email.toLowerCase(),
              status: "PENDING",
              // The live-example selection is stripped from the stored form
              // (see above) — it lives on the dedicated columns below.
              formData: formForStorage,
              subdomain: subdomainFor(slug),
              // Apply the admin-configured self-serve regeneration cap.
              regenLimit: settings.defaultRegenLimit,
              // Live example selection (account ids + live flag + owner) and
              // the unguessable public token the deployed site's hydration
              // endpoint is keyed by. Manual portfolios keep the defaults
              // (disabled, empty, null publicId).
              ...(liveSelection
                ? {
                    liveExamplesEnabled: true,
                    liveExampleAccountIds: liveSelection.accountIds,
                    liveExampleUserId: liveSelection.userId,
                    publicId: randomBytes(16).toString("hex"),
                  }
                : {}),
              assets: {
                create: assetRefs.map(({ kind, ref }, idx) => ({
                  kind,
                  storagePath: ref.storagePath,
                  // From `headObject` — S3's ACTUAL metadata, not the
                  // resubmitted claim (task #131).
                  mimeType: headByPath.get(ref.storagePath)?.contentType ?? ref.mimeType,
                  sizeBytes: headByPath.get(ref.storagePath)?.contentLength ?? ref.sizeBytes,
                  caption: ref.caption ?? null,
                  // brand/viewCount are only meaningful for the "best work"
                  // showcase kinds (VIRAL_SCREENSHOT + EXAMPLE_VIDEO) — strip
                  // them on every other kind so a misbehaving client can't
                  // leak them onto, say, a profile photo. The form UI only
                  // surfaces them on the best-work step; this is defence in
                  // depth at the persistence boundary.
                  brand:
                    kind === "VIRAL_SCREENSHOT" || kind === "EXAMPLE_VIDEO"
                      ? ref.brand ?? null
                      : null,
                  viewCount:
                    kind === "VIRAL_SCREENSHOT" || kind === "EXAMPLE_VIDEO"
                      ? ref.viewCount ?? null
                      : null,
                  // Showcase CATEGORY — same showcase-only gating as
                  // brand/viewCount. Omitted ⇒ stored as null (= NORMAL); never
                  // surfaced on non-showcase kinds.
                  category:
                    kind === "VIRAL_SCREENSHOT" || kind === "EXAMPLE_VIDEO"
                      ? ref.category ?? null
                      : null,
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
        portfolio = result.portfolio;
        jobId = result.jobId;
        break;
      } catch (err) {
        const code = (err as { code?: string } | null)?.code;
        if (code === "P2002") {
          if (isSlugUniqueViolation(err)) {
            if (attempt < 4) continue; // slug race — retry with a fresh slug
          } else {
            // A different unique column collided (most importantly
            // PortfolioAsset.storagePath). Retrying can never fix this — the
            // same asset would collide again on every attempt — so burning
            // the slug-retry budget on it only delays a deterministic
            // failure. Short-circuit immediately with an actionable 409.
            return NextResponse.json(
              {
                error:
                  "One of your uploaded assets was already submitted elsewhere. Please re-upload it and try again.",
              },
              { status: 409 },
            );
          }
        }
        throw err;
      }
    }
    if (!portfolio) {
      throw new Error("Could not allocate a unique slug after retries");
    }

    // Auto-ingest creator-submitted brands into the library (best-effort —
    // a failure here must never block submission). Custom-logo brands not in
    // the admin library become USER_SUBMITTED rows for admin review.
    await ingestSubmittedBrands({
      brands: form.brands,
      portfolioId: portfolio.id,
    }).catch((err) =>
      console.error("[portfolio/submit] brand ingest failed:", err),
    );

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
