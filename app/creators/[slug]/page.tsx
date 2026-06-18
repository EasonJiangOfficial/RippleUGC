/**
 * GET /creators/[slug] — PUBLIC creator profile page.
 *
 * Server-rendered + ISR (revalidate). No auth (not under any guarded
 * middleware prefix). Built from the public-safe CreatorPublicProfile
 * (getPublicCreatorProfile); 404s when the slug isn't a listed + claimed +
 * non-deleted portfolio. SEO: per-creator title/description + OG, canonical to
 * this page (the bespoke generated site, when live, is the secondary link).
 */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getPublicCreatorProfile } from "@/lib/marketplace/profile";
import { CreatorProfileView } from "@/components/marketplace/CreatorProfileView";

/** Re-fetch live stats at most every 5 minutes (ISR). */
export const revalidate = 300;

type Params = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  const profile = await getPublicCreatorProfile(slug);
  if (!profile) return { title: "Creator not found — RippleUGC" };

  const title = `${profile.displayName} — UGC creator on RippleUGC`;
  const description =
    profile.headline ??
    (profile.bio ? profile.bio.slice(0, 155) : `See ${profile.displayName}'s work, reach, and brand partnerships.`);
  const canonical = `/creators/${profile.slug}`;
  return {
    title,
    description,
    alternates: { canonical },
    openGraph: {
      title,
      description,
      type: "profile",
      url: canonical,
      ...(profile.avatarUrl ? { images: [{ url: profile.avatarUrl }] } : {}),
    },
    twitter: {
      card: "summary",
      title,
      description,
    },
  };
}

export default async function CreatorProfilePage({ params }: Params) {
  const { slug } = await params;
  const profile = await getPublicCreatorProfile(slug);
  if (!profile) notFound();

  return (
    <main className="min-h-screen bg-[#06070d] text-zinc-200">
      <nav className="border-b border-zinc-900">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-5 py-4">
          <Link href="/" className="font-display text-lg text-white">
            RippleUGC
          </Link>
          <Link
            href="/marketplace"
            className="text-sm text-zinc-400 transition hover:text-white"
          >
            Browse creators
          </Link>
        </div>
      </nav>
      <CreatorProfileView profile={profile} />
    </main>
  );
}
