/**
 * GET    /api/community/opportunities/[id]/image — serve the poster-attached image.
 * POST   /api/community/opportunities/[id]/image — upload one (community LEADER).
 * DELETE /api/community/opportunities/[id]/image — remove it (community LEADER).
 *
 * REUSED MACHINERY, not a new one. This is POST /api/brand/logo's shape, the
 * same one the parallel campaign-image work reuses: the browser posts a
 * multipart FormData to OUR route, the route uploads the buffer with
 * `uploadBuffer`, and the row stores a STORAGE PATH. There is deliberately no
 * presigned-PUT lane here — that path puts the bucket's CORS policy between the
 * browser and the object, and the wire response would still have to be a route
 * URL because a signed link expires while the page is open.
 *
 * AUTHORIZATION is split by verb, because the audiences differ:
 *   • GET — the leader OR any member of the opportunity's community. A member
 *     browsing the board must be able to see the image on a row they can see,
 *     and members never reach the leader guard. Both checks are made against
 *     the ROW'S OWN communityId (never a client value) — see `authorizeRead`
 *     for why leader-first is wrong.
 *   • POST / DELETE — leader only, matching PATCH on the sibling route. The
 *     member referral form intentionally has no image control (see
 *     OpportunityFormModal): opening a write lane for it would need a second
 *     guard for a submission a leader has not approved yet.
 *
 * IDOR: every lookup is scoped by (id, communityId) from the GUARD, so a
 * foreign leader's id misses and 404s.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireCommunityLeader } from "@/lib/community/auth";
import { requireCommunityMemberForOpportunities } from "@/lib/community/opportunities/guard";
import {
  uploadBuffer,
  createSignedDownloadUrl,
  deleteStorageObject,
} from "@/lib/storage";

type Ctx = { params: Promise<{ id: string }> };

/** Mirrors POST /api/brand/logo and the campaign image: three formats, 5 MB. */
const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_SIZE = 5 * 1024 * 1024; // 5 MB

function normalizeContentType(raw: string): string {
  const lower = (raw || "").toLowerCase();
  if (!lower || lower === "image/jpg" || lower === "application/octet-stream") {
    return "image/jpeg";
  }
  if (lower.includes("heic") || lower.includes("heif")) return "image/jpeg";
  return lower;
}

const notFound = () => NextResponse.json({ error: "Not found" }, { status: 404 });

/**
 * The community whose opportunity `id` belongs to, IF the caller may READ it.
 *
 * The ROW'S OWN communityId is resolved FIRST and every check is made against
 * it. Trying the leader guard first and trusting the community it returns looks
 * equivalent and is not: one person is routinely the LEADER of org A and a
 * MEMBER of org B, and that shortcut would authorize them as A's leader and
 * then miss B's row — so a member could not load an image on a board they are
 * looking at. The client never supplies a community either way.
 */
async function authorizeRead(id: string) {
  const row = await prisma.communityOpportunity.findUnique({
    where: { id },
    select: { communityId: true },
  });
  if (!row) return { communityId: null, error: notFound() };

  const leader = await requireCommunityLeader();
  if (!leader.error && leader.communityId === row.communityId) {
    if (!leader.opportunitiesEnabled) return { communityId: null, error: notFound() };
    return { communityId: row.communityId, error: null };
  }

  const member = await requireCommunityMemberForOpportunities(row.communityId);
  if (member.error) return { communityId: null, error: member.error };
  return { communityId: member.communityId, error: null };
}

/** The leader gate for the two WRITE verbs. */
async function authorizeWrite() {
  const leader = await requireCommunityLeader();
  if (leader.error) return { communityId: null, error: leader.error };
  if (!leader.opportunitiesEnabled) {
    return { communityId: null, error: notFound() };
  }
  return { communityId: leader.communityId, error: null };
}

export async function GET(_req: NextRequest, ctx: Ctx) {
  const { id } = await ctx.params;
  const { communityId, error } = await authorizeRead(id);
  if (error) return error;

  const row = await prisma.communityOpportunity.findFirst({
    where: { id, communityId: communityId! },
    select: { imageUrl: true },
  });
  if (!row?.imageUrl) return notFound();

  // A historical absolute URL is redirected verbatim; a storage path is signed.
  if (row.imageUrl.startsWith("http://") || row.imageUrl.startsWith("https://")) {
    return NextResponse.redirect(row.imageUrl);
  }
  try {
    return NextResponse.redirect(await createSignedDownloadUrl(row.imageUrl));
  } catch (err) {
    console.error("[OpportunityImage] sign failed:", err);
    return NextResponse.json({ error: "Could not load image" }, { status: 500 });
  }
}

export async function POST(req: NextRequest, ctx: Ctx) {
  const { id } = await ctx.params;
  const { communityId, error } = await authorizeWrite();
  if (error) return error;

  const row = await prisma.communityOpportunity.findFirst({
    where: { id, communityId: communityId! },
    select: { id: true },
  });
  if (!row) return notFound();

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch (err) {
    console.error("[OpportunityImage] FormData parse failed:", err);
    return NextResponse.json(
      { error: "Could not read upload. The image may be too large (max 5 MB)." },
      { status: 400 },
    );
  }

  const file = formData.get("file");
  if (!file || typeof file === "string") {
    return NextResponse.json({ error: "No file provided" }, { status: 400 });
  }
  const blob = file as Blob;
  if (blob.size > MAX_SIZE) {
    return NextResponse.json({ error: "Image must be under 5 MB" }, { status: 413 });
  }
  const contentType = normalizeContentType((file as File).type ?? "");
  if (!ALLOWED_TYPES.includes(contentType)) {
    return NextResponse.json(
      { error: "Only JPEG, PNG, and WebP images are allowed" },
      { status: 415 },
    );
  }

  // One fixed path per opportunity, like brand-logos/ and campaign-logos/: a
  // re-upload REPLACES the object instead of orphaning the previous one.
  const storagePath = `opportunity-images/${row.id}/image.jpg`;
  try {
    await uploadBuffer(storagePath, Buffer.from(await blob.arrayBuffer()), contentType);
  } catch (err) {
    console.error("[OpportunityImage] storage upload failed:", err);
    return NextResponse.json(
      { error: "Storage upload failed. Please try again." },
      { status: 500 },
    );
  }

  await prisma.communityOpportunity.update({
    where: { id: row.id },
    data: { imageUrl: storagePath },
  });

  // Cache-busted ROUTE url — GET re-signs on demand.
  return NextResponse.json({
    imageUrl: `/api/community/opportunities/${row.id}/image?v=${Date.now()}`,
  });
}

export async function DELETE(_req: NextRequest, ctx: Ctx) {
  const { id } = await ctx.params;
  const { communityId, error } = await authorizeWrite();
  if (error) return error;

  const row = await prisma.communityOpportunity.findFirst({
    where: { id, communityId: communityId! },
    select: { id: true, imageUrl: true },
  });
  if (!row) return notFound();

  // Clear the row FIRST: the image must go away even if the bucket delete
  // fails. A stranded object is cheaper than an image that will not leave.
  await prisma.communityOpportunity.update({
    where: { id: row.id },
    data: { imageUrl: null },
  });
  if (row.imageUrl && !row.imageUrl.startsWith("http")) {
    try {
      await deleteStorageObject(row.imageUrl);
    } catch (err) {
      console.error("[OpportunityImage] storage delete failed (row cleared):", err);
    }
  }
  return NextResponse.json({ ok: true });
}
